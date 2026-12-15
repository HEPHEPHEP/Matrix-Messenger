/**
 * Schlüsselverwaltung des Demo-Servers – das, was Synapse für die Ende-zu-Ende-Verschlüsselung bereitstellt:
 * Geräte- und Einmalschlüssel, Fallback-Schlüssel, To-Device-Nachrichten, geänderte Gerätelisten und die
 * Schlüsselsicherung. Der Server sieht dabei (wie in echt) nur öffentliche Schlüssel und Geheimtexte.
 */
import type { Json, ToDeviceEvent } from '../lib/types';

export interface DeviceRec {
  user_id: string;
  device_id: string;
  /** Signierte Geräteschlüssel (device_keys) */
  keys?: Json;
  /** Einmalschlüssel: "signed_curve25519:AAAAAQ" → Schlüsselobjekt */
  otks: Record<string, Json>;
  fallback?: { id: string; key: Json; used: boolean };
  name?: string;
}

interface ToDeviceMsg extends ToDeviceEvent {
  pos: number;
}

export interface BackupRec {
  version: string;
  algorithm: string;
  auth_data: Json;
  /** Raum → Megolm-Sitzung → KeyBackupData */
  rooms: Record<string, Record<string, Json>>;
  etag: number;
}

export interface KeyData {
  devices: Record<string, Record<string, DeviceRec>>;
  /** Person → Position, an der sich ihre Geräteliste zuletzt geändert hat */
  changed: Record<string, number>;
  /** Wartende To-Device-Nachrichten je Gerät ("userId|deviceId") */
  inbox: Record<string, ToDeviceMsg[]>;
  backup: BackupRec | null;
  backupVersions: number;
  /** Räume, deren Beispielverlauf noch verschlüsselt werden muss */
  pendingRooms: string[];
}

export const emptyKeyData = (): KeyData => ({
  devices: {},
  changed: {},
  inbox: {},
  backup: null,
  backupVersions: 0,
  pendingRooms: [],
});

export class KeyError extends Error {
  constructor(
    public status: number,
    public errcode: string,
    message: string,
  ) {
    super(message);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

export class KeyStore {
  /** Zustellung an simulierte Geräte: true, wenn die Nachricht dort angekommen ist */
  deliver: ((userId: string, deviceId: string, ev: ToDeviceEvent) => boolean) | null = null;
  /** Die Geräteliste einer Person hat sich geändert (simulierte Geräte fragen dann neu ab) */
  onDeviceListChange: ((userId: string) => void) | null = null;
  /** Ein Gerät hat Schlüssel hochgeladen */
  onUpload: ((userId: string, deviceId: string) => void) | null = null;

  constructor(
    public k: KeyData,
    /** Neue Stream-Position vergeben und wartende /sync-Anfragen wecken */
    private bump: () => number,
    /** Nur für dieses Gerät werden To-Device-Nachrichten aufbewahrt (die angemeldete Sitzung) */
    private isInboxDevice: (userId: string, deviceId: string) => boolean,
  ) {}

  deviceIds(userId: string) {
    return Object.keys(this.k.devices[userId] ?? {});
  }

  hasKeys(userId: string, deviceId: string) {
    return !!this.k.devices[userId]?.[deviceId]?.keys;
  }

  private markChanged(userId: string) {
    this.k.changed[userId] = this.bump();
    this.onDeviceListChange?.(userId);
  }

  setDeviceName(userId: string, deviceId: string, name: string) {
    const dev = this.k.devices[userId]?.[deviceId];
    if (dev) dev.name = name;
  }

  deleteDevice(userId: string, deviceId: string) {
    if (!this.k.devices[userId]?.[deviceId]) return;
    delete this.k.devices[userId][deviceId];
    delete this.k.inbox[`${userId}|${deviceId}`];
    this.markChanged(userId);
  }

  /** POST /keys/upload */
  upload(userId: string, deviceId: string, body: Json): Json {
    const devices = (this.k.devices[userId] ??= {});
    const dev = (devices[deviceId] ??= { user_id: userId, device_id: deviceId, otks: {} });
    let listChanged = false;
    if (body.device_keys) {
      const keys = obj(body.device_keys);
      if (keys.user_id !== userId || keys.device_id !== deviceId) {
        throw new KeyError(400, 'M_INVALID_PARAM', 'Die Geräteschlüssel gehören zu einem anderen Gerät');
      }
      if (!dev.keys || !same(dev.keys, keys)) {
        dev.keys = keys;
        listChanged = true;
      }
    }
    for (const [id, key] of Object.entries(obj(body.one_time_keys))) {
      if (dev.otks[id] && !same(dev.otks[id], key)) {
        throw new KeyError(400, 'M_INVALID_PARAM', `Einmalschlüssel ${id} existiert bereits`);
      }
      dev.otks[id] = obj(key);
    }
    for (const [id, key] of Object.entries(obj(body.fallback_keys))) dev.fallback = { id, key: obj(key), used: false };
    if (listChanged) this.markChanged(userId);
    this.onUpload?.(userId, deviceId);
    return { one_time_key_counts: this.counts(userId, deviceId) };
  }

  counts(userId: string, deviceId: string): Record<string, number> {
    const out: Record<string, number> = { signed_curve25519: 0 };
    for (const id of Object.keys(this.k.devices[userId]?.[deviceId]?.otks ?? {})) {
      const algorithm = id.split(':')[0];
      out[algorithm] = (out[algorithm] ?? 0) + 1;
    }
    return out;
  }

  unusedFallback(userId: string, deviceId: string): string[] {
    const fb = this.k.devices[userId]?.[deviceId]?.fallback;
    return fb && !fb.used ? [fb.id.split(':')[0]] : [];
  }

  /** POST /keys/query */
  query(body: Json): Json {
    const out: Record<string, Json> = {};
    for (const [userId, wanted] of Object.entries(obj(body.device_keys))) {
      const devices = this.k.devices[userId] ?? {};
      const ids = Array.isArray(wanted) && wanted.length ? (wanted as string[]) : Object.keys(devices);
      const found: Json = {};
      for (const id of ids) {
        const dev = devices[id];
        if (dev?.keys) found[id] = { ...dev.keys, unsigned: dev.name ? { device_display_name: dev.name } : {} };
      }
      out[userId] = found;
    }
    return { device_keys: out, failures: {}, master_keys: {}, self_signing_keys: {}, user_signing_keys: {} };
  }

  /** POST /keys/claim: je Gerät einen Einmalschlüssel, sonst den Fallback-Schlüssel */
  claim(body: Json): Json {
    const out: Record<string, Json> = {};
    for (const [userId, devices] of Object.entries(obj(body.one_time_keys))) {
      for (const [deviceId, algorithm] of Object.entries(obj(devices))) {
        const dev = this.k.devices[userId]?.[deviceId];
        if (!dev) continue;
        const id = Object.keys(dev.otks).find((k) => k.startsWith(`${String(algorithm)}:`));
        if (id) {
          (out[userId] ??= {})[deviceId] = { [id]: dev.otks[id] };
          delete dev.otks[id];
        } else if (dev.fallback && dev.fallback.id.startsWith(`${String(algorithm)}:`)) {
          (out[userId] ??= {})[deviceId] = { [dev.fallback.id]: dev.fallback.key };
          dev.fallback.used = true;
        }
      }
    }
    this.bump();
    return { one_time_keys: out, failures: {} };
  }

  /** PUT /sendToDevice: an simulierte Geräte sofort, an die eigene Sitzung über /sync */
  sendToDevice(sender: string, type: string, messages: Json) {
    for (const [userId, byDevice] of Object.entries(obj(messages))) {
      for (const [deviceId, content] of Object.entries(obj(byDevice))) {
        const targets = deviceId === '*' ? this.deviceIds(userId) : [deviceId];
        for (const target of targets) {
          const ev: ToDeviceEvent = { type, sender, content: obj(content) };
          if (this.deliver?.(userId, target, ev)) continue;
          if (!this.isInboxDevice(userId, target)) continue;
          (this.k.inbox[`${userId}|${target}`] ??= []).push({ ...ev, pos: this.bump() });
        }
      }
    }
  }

  /** Für /sync: Was bis „since“ zugestellt wurde, gilt als bestätigt; der Rest wird (erneut) geliefert. */
  inboxFor(userId: string, deviceId: string, since: number | null): ToDeviceEvent[] {
    const key = `${userId}|${deviceId}`;
    let list = this.k.inbox[key] ?? [];
    if (since !== null) list = list.filter((m) => m.pos > since);
    if (list.length) this.k.inbox[key] = list;
    else delete this.k.inbox[key];
    return list.map(({ type, sender, content }) => ({ type, sender, content }));
  }

  changedSince(since: number | null): string[] {
    if (since === null) return [];
    return Object.entries(this.k.changed)
      .filter(([, pos]) => pos > since)
      .map(([userId]) => userId);
  }

  /* ── Schlüsselsicherung ─────────────────────────────────────────────── */

  private backupOrThrow(version?: string | null) {
    const b = this.k.backup;
    if (!b || (version && version !== b.version)) throw new KeyError(404, 'M_NOT_FOUND', 'Keine Schlüsselsicherung vorhanden');
    return b;
  }

  private sessionCount(b: BackupRec) {
    return Object.values(b.rooms).reduce((n, r) => n + Object.keys(r).length, 0);
  }

  backupInfo(version?: string | null): Json {
    const b = this.backupOrThrow(version);
    return { version: b.version, algorithm: b.algorithm, auth_data: b.auth_data, count: this.sessionCount(b), etag: String(b.etag) };
  }

  createBackup(body: Json): Json {
    if (typeof body.algorithm !== 'string' || !body.auth_data) {
      throw new KeyError(400, 'M_BAD_JSON', 'Algorithmus und auth_data fehlen');
    }
    this.k.backupVersions += 1;
    const version = String(this.k.backupVersions);
    this.k.backup = { version, algorithm: body.algorithm, auth_data: obj(body.auth_data), rooms: {}, etag: 0 };
    this.bump();
    return { version };
  }

  deleteBackup(version: string) {
    this.backupOrThrow(version);
    this.k.backup = null;
    this.bump();
    return {};
  }

  private checkVersion(version: string | null) {
    const b = this.k.backup;
    if (!b) throw new KeyError(404, 'M_NOT_FOUND', 'Keine Schlüsselsicherung vorhanden');
    if (version !== b.version) throw new KeyError(403, 'M_WRONG_ROOM_KEYS_VERSION', 'Falsche Version der Schlüsselsicherung');
    return b;
  }

  /** PUT /room_keys/keys: bessere Fassung einer Sitzung behalten (früherer Startindex) */
  putKeys(version: string | null, body: Json, roomId?: string, sessionId?: string): Json {
    const b = this.checkVersion(version);
    const rooms: Json = roomId ? (sessionId ? { [roomId]: { sessions: { [sessionId]: body } } } : { [roomId]: body }) : obj(body.rooms);
    for (const [rid, r] of Object.entries(rooms)) {
      for (const [sid, data] of Object.entries(obj(obj(r).sessions))) {
        const next = obj(data);
        const cur = b.rooms[rid]?.[sid];
        const better =
          !cur ||
          Number(next.first_message_index ?? 0) < Number(cur.first_message_index ?? 0) ||
          (!!next.is_verified && !cur.is_verified);
        if (better) (b.rooms[rid] ??= {})[sid] = next;
      }
    }
    b.etag += 1;
    this.bump();
    return { count: this.sessionCount(b), etag: String(b.etag) };
  }

  getKeys(version: string | null, roomId?: string, sessionId?: string): Json {
    const b = this.checkVersion(version);
    if (roomId && sessionId) {
      const data = b.rooms[roomId]?.[sessionId];
      if (!data) throw new KeyError(404, 'M_NOT_FOUND', 'Schlüssel nicht in der Sicherung');
      return data;
    }
    if (roomId) return { sessions: b.rooms[roomId] ?? {} };
    const rooms: Json = {};
    for (const [rid, sessions] of Object.entries(b.rooms)) rooms[rid] = { sessions };
    return { rooms };
  }
}
