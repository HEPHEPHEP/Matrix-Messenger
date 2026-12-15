/**
 * Ende-zu-Ende-Verschlüsselung nach dem Matrix-Standard: Olm zwischen Geräten, Megolm für Räume.
 *
 * Die Kryptografie übernimmt matrix-sdk-crypto (Rust, als WebAssembly) – dieselbe Bibliothek, die auch Element
 * nutzt. Dieses Modul verbindet sie mit dem Messenger: Es reicht To-Device-Nachrichten, Gerätelisten und
 * Schlüsselzähler aus /sync an sie weiter, schickt ihre Anfragen (Schlüssel hochladen, abfragen, verteilen) an den
 * Server, entschlüsselt Raum-Events und verschlüsselt ausgehende Nachrichten. Die Schlüssel eines Geräts liegen
 * in IndexedDB und verlassen das Gerät nur verschlüsselt (an andere Geräte oder in die Schlüsselsicherung).
 */
import type * as Sdk from '@matrix-org/matrix-sdk-crypto-wasm';
import { type CryptoState, getState, setState } from '../store';
import { ApiError, mx, newTxnId } from './http';
import { base64ToBytes, bytesToBase64, decodeRecoveryKey, encodeRecoveryKey } from './recoverykey';
import { type RoomData, stateContent } from './room';
import type { E2EInfo, Json, MatrixEvent, SyncResponse, ToDeviceEvent } from './types';

type SdkModule = typeof Sdk;
type OutgoingRequest =
  | Sdk.KeysUploadRequest
  | Sdk.KeysQueryRequest
  | Sdk.KeysClaimRequest
  | Sdk.ToDeviceRequest
  | Sdk.SignatureUploadRequest
  | Sdk.RoomMessageRequest
  | Sdk.KeysBackupRequest;

export const MEGOLM_ALGORITHM = 'm.megolm.v1.aes-sha2';
const BACKUP_ALGORITHM = 'm.megolm_backup.v1.curve25519-aes-sha2';
/** Ed25519-Schlüssel dieses Geräts: Passt er nicht mehr zum Speicher, ist der Schlüsselspeicher verloren gegangen */
const KEY_RECORD = 'mm.deviceKey';

let sdk: SdkModule | null = null;
let machine: Sdk.OlmMachine | null = null;
let generation = 0;
let initPromise: Promise<CryptoInitResult> | null = null;
let storeName: string | null = null;
let recordKey: string | null = null;

const enc = encodeURIComponent;

/* ── Hilfen ─────────────────────────────────────────────────────────────── */

function setCrypto(patch: Partial<CryptoState>) {
  setState((s) => ({ crypto: { ...s.crypto, ...patch } }));
}

function storageGet(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* kein Speicher (Tests, privater Modus) */
  }
}

/** Nacheinander ausführen: je Schlüssel immer nur ein Durchlauf gleichzeitig. */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(name) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const settled = next.catch(() => undefined);
  locks.set(name, settled);
  void settled.then(() => locks.get(name) === settled && locks.delete(name));
  return next;
}

/** Fingerabdruck in Vierergruppen, wie ihn auch andere Matrix-Clients anzeigen. */
export const formatFingerprint = (b64: string) => b64.match(/.{1,4}/g)?.join(' ') ?? b64;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Json;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export class CryptoUnavailableError extends Error {
  constructor() {
    super('Die Verschlüsselung ist auf diesem Gerät nicht verfügbar');
  }
}

async function loadSdk(): Promise<SdkModule> {
  if (!sdk) {
    const mod = await import('@matrix-org/matrix-sdk-crypto-wasm');
    await mod.initAsync();
    sdk = mod;
  }
  return sdk;
}

/** Für die Demo: dieselbe Bibliothek für die simulierten Personen nutzen. */
export const loadCryptoLibrary = loadSdk;

/* ── Start und Ende ─────────────────────────────────────────────────────── */

export type CryptoInitResult = 'ready' | 'failed' | 'store-lost';

export const cryptoStoreName = (userId: string, deviceId: string) => `mm-crypto::${userId}::${deviceId}`;

/**
 * Verschlüsselung für dieses Gerät starten. Ohne IndexedDB (Tests) liegen die Schlüssel nur im Arbeitsspeicher.
 * „store-lost“: Der Schlüsselspeicher dieses Geräts fehlt, das Gerät muss sich neu anmelden.
 */
export function startCrypto(userId: string, deviceId: string, opts: { persistent?: boolean } = {}): Promise<CryptoInitResult> {
  const gen = ++generation;
  setCrypto({ status: 'loading', backup: 'unknown', backupVersion: undefined, fingerprint: undefined });
  initPromise = (async (): Promise<CryptoInitResult> => {
    try {
      const s = await loadSdk();
      if (gen !== generation) return 'failed';
      const persistent = opts.persistent ?? typeof indexedDB !== 'undefined';
      storeName = persistent ? cryptoStoreName(userId, deviceId) : null;
      const m = await s.OlmMachine.initialize(new s.UserId(userId), new s.DeviceId(deviceId), storeName ?? undefined);
      if (gen !== generation) {
        m.close();
        return 'failed';
      }
      const ed25519 = m.identityKeys.ed25519.toBase64();
      recordKey = persistent ? `${KEY_RECORD}:${userId}:${deviceId}` : null;
      const recorded = recordKey ? storageGet(recordKey) : null;
      if (recorded && recorded !== ed25519) {
        m.close();
        setCrypto({ status: 'failed' });
        return 'store-lost';
      }
      if (recordKey && !recorded) storageSet(recordKey, ed25519);
      machine = m;
      m.registerRoomKeyUpdatedCallback(async (infos) => onRoomKeys(infos));
      // Die Synchronisation beginnt bei jedem Start von vorn: Geräteänderungen in der Zwischenzeit kämen sonst nie an
      await m.markAllTrackedUsersAsDirty();
      setCrypto({ status: 'ready', fingerprint: formatFingerprint(ed25519) });
      void processOutgoing();
      void checkBackup();
      return 'ready';
    } catch (err) {
      console.warn('Verschlüsselung nicht verfügbar', err);
      if (gen === generation) setCrypto({ status: 'failed' });
      return 'failed';
    }
  })();
  return initPromise;
}

/** Beenden; mit wipe werden die Schlüssel dieses Geräts gelöscht (Abmelden). */
export async function stopCrypto(wipe: boolean) {
  generation += 1;
  const m = machine;
  const name = storeName;
  const record = recordKey;
  machine = null;
  initPromise = null;
  storeName = null;
  recordKey = null;
  tracked.clear();
  pending.clear();
  backupTried.clear();
  locks.clear();
  try {
    m?.close();
  } catch {
    /* schon geschlossen */
  }
  if (wipe && name) {
    await Promise.all([deleteDatabase(`${name}::matrix-sdk-crypto`), deleteDatabase(`${name}::matrix-sdk-crypto-meta`)]);
    if (record) storageSet(record, null);
  }
  setCrypto({ status: 'off', backup: 'unknown', backupVersion: undefined, fingerprint: undefined });
}

/** Alle Schlüsselspeicher dieses Browsers löschen (Demo: Zurücksetzen und neue Beispieldaten). */
export async function deleteAllCryptoStores() {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return;
  try {
    const all = await indexedDB.databases();
    await Promise.all(all.filter((d) => d.name?.startsWith('mm-crypto::')).map((d) => deleteDatabase(d.name!)));
  } catch {
    /* nicht unterstützt */
  }
  for (const key of Object.keys(localStorage)) if (key.startsWith('mm.deviceKey:')) localStorage.removeItem(key);
}

export function deleteDatabase(name: string) {
  return new Promise<void>((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve();
    const done = setTimeout(resolve, 3000);
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = req.onerror = () => {
        clearTimeout(done);
        resolve();
      };
    } catch {
      clearTimeout(done);
      resolve();
    }
  });
}

export const cryptoReady = () => !!machine;

async function ready(): Promise<{ m: Sdk.OlmMachine; s: SdkModule }> {
  if (initPromise) await initPromise;
  if (!machine || !sdk) throw new CryptoUnavailableError();
  return { m: machine, s: sdk };
}

/* ── Anfragen der Bibliothek an den Server ──────────────────────────────── */

async function sendRequest(req: OutgoingRequest) {
  const { m, s } = await ready();
  const body = () => JSON.parse(req.body) as Json;
  let res: unknown;
  switch (req.type) {
    case s.RequestType.KeysUpload:
      res = await mx.crypto('POST', '/keys/upload', body());
      break;
    case s.RequestType.KeysQuery:
      res = await mx.crypto('POST', '/keys/query', body());
      break;
    case s.RequestType.KeysClaim:
      res = await mx.crypto('POST', '/keys/claim', body());
      break;
    case s.RequestType.SignatureUpload:
      res = await mx.crypto('POST', '/keys/signatures/upload', body());
      break;
    case s.RequestType.ToDevice: {
      const r = req as Sdk.ToDeviceRequest;
      res = await mx.crypto('PUT', `/sendToDevice/${enc(r.event_type)}/${enc(r.txn_id)}`, body());
      break;
    }
    case s.RequestType.RoomMessage: {
      const r = req as Sdk.RoomMessageRequest;
      res = await mx.crypto('PUT', `/rooms/${enc(r.room_id)}/send/${enc(r.event_type)}/${enc(r.txn_id)}`, body());
      break;
    }
    case s.RequestType.KeysBackup: {
      const r = req as Sdk.KeysBackupRequest;
      res = await mx.crypto('PUT', '/room_keys/keys', body(), { version: r.version });
      break;
    }
    default:
      return;
  }
  if (req.id) await m.markRequestAsSent(req.id, req.type, JSON.stringify(res ?? {}));
}

let outgoingLoop: Promise<void> | null = null;
let outgoingDirty = false;

/**
 * Alle anstehenden Anfragen der Bibliothek abarbeiten (nacheinander). Wer währenddessen erneut aufruft, wartet
 * auf einen weiteren vollständigen Durchlauf – danach sind z. B. frisch angeforderte Geräteschlüssel da.
 */
export function processOutgoing(): Promise<void> {
  outgoingDirty = true;
  if (!outgoingLoop) {
    const gen = generation;
    outgoingLoop = (async () => {
      try {
        while (outgoingDirty && machine && gen === generation) {
          outgoingDirty = false;
          const requests = (await machine.outgoingRequests()) as OutgoingRequest[];
          for (const req of requests) {
            if (gen !== generation) return;
            try {
              await sendRequest(req);
            } catch (err) {
              console.warn('Anfrage der Verschlüsselung fehlgeschlagen', err);
            }
          }
        }
      } catch (err) {
        if (gen === generation) console.warn('Verschlüsselung: Anfragen nicht abrufbar', err);
      } finally {
        outgoingLoop = null;
      }
    })();
  }
  return outgoingLoop;
}

/** Olm-Sitzungen zu allen Geräten dieser Personen sicherstellen (immer nur eine Abfrage gleichzeitig). */
async function ensureOlmSessions(userIds: string[]) {
  const { m, s } = await ready();
  await m.updateTrackedUsers(userIds.map((u) => new s.UserId(u)));
  await processOutgoing();
  await withLock('claim', async () => {
    const claim = await m.getMissingSessions(userIds.map((u) => new s.UserId(u)));
    if (claim) await sendRequest(claim);
  });
}

/* ── Sync ───────────────────────────────────────────────────────────────── */

const tracked = new Set<string>();

/**
 * Vor dem Verarbeiten einer Sync-Antwort: To-Device-Nachrichten entschlüsseln (bringen u. a. Raumschlüssel),
 * Gerätelisten und Schlüsselzähler melden, danach die Raum-Events entschlüsseln. Die Antwort wird dabei angepasst:
 * Statt der verschlüsselten Events enthält sie die entschlüsselten.
 */
export async function prepareSync(res: SyncResponse) {
  if (initPromise) await initPromise;
  const m = machine;
  const s = sdk;
  if (!m || !s) return;
  try {
    const counts = new Map(Object.entries(res.device_one_time_keys_count ?? {}));
    const fallback = res.device_unused_fallback_key_types ? new Set(res.device_unused_fallback_key_types) : undefined;
    const lists = new s.DeviceLists(
      (res.device_lists?.changed ?? []).map((u) => new s.UserId(u)),
      (res.device_lists?.left ?? []).map((u) => new s.UserId(u)),
    );
    const processed = await m.receiveSyncChanges(JSON.stringify(res.to_device?.events ?? []), lists, counts, fallback);
    const events: ToDeviceEvent[] = [];
    for (const p of processed) {
      if (p.type === s.ProcessedToDeviceEventType.Decrypted) {
        const d = p as Sdk.DecryptedToDeviceEvent;
        const raw = JSON.parse(d.rawEvent) as { type?: string; content?: Json };
        events.push({
          type: String(raw.type ?? ''),
          sender: d.encryptionInfo.sender.toString(),
          content: raw.content ?? {},
          encrypted: true,
          senderDevice: d.encryptionInfo.senderDevice?.toString(),
        });
      } else if (p.type === s.ProcessedToDeviceEventType.PlainText) {
        const raw = JSON.parse(p.rawEvent) as ToDeviceEvent;
        events.push({ type: raw.type, sender: raw.sender, content: raw.content ?? {} });
      }
    }
    res.to_device = { events };
  } catch (err) {
    console.warn('Verschlüsselung: Sync-Daten nicht verarbeitet', err);
  }
  const jobs: Promise<void>[] = [];
  for (const [roomId, jr] of Object.entries(res.rooms?.join ?? {})) {
    const list = jr.timeline?.events;
    if (!list) continue;
    list.forEach((ev, i) => {
      if (ev.type === 'm.room.encrypted') jobs.push(decryptEvent(roomId, ev).then((d) => void (list[i] = d)));
    });
  }
  await Promise.all(jobs);
}

/** Nach dem Sync: Mitglieder verschlüsselter Räume verfolgen und anstehende Anfragen senden. */
export function afterSync(rooms: Record<string, RoomData>) {
  const m = machine;
  const s = sdk;
  if (!m || !s) return;
  const fresh: string[] = [];
  for (const room of Object.values(rooms)) {
    if (room.membership !== 'join' || !room.state['m.room.encryption']?.['']) continue;
    for (const [userId, ev] of Object.entries(room.state['m.room.member'] ?? {})) {
      const membership = ev.content.membership;
      if ((membership === 'join' || membership === 'invite') && !tracked.has(userId)) {
        tracked.add(userId);
        fresh.push(userId);
      }
    }
  }
  if (fresh.length) {
    m.updateTrackedUsers(fresh.map((u) => new s.UserId(u))).then(
      () => processOutgoing(),
      (err) => console.warn('Verschlüsselung: Mitglieder nicht übernommen', err),
    );
  } else void processOutgoing();
}

/* ── Entschlüsseln ──────────────────────────────────────────────────────── */

type DecryptedListener = (roomId: string, ev: MatrixEvent) => void;
const decryptedListeners = new Set<DecryptedListener>();
/** Benachrichtigt, sobald ein zuvor nicht lesbares Event entschlüsselt werden konnte (Schlüssel kam später). */
export function onLateDecryption(fn: DecryptedListener) {
  decryptedListeners.add(fn);
  return () => decryptedListeners.delete(fn);
}

/** Nicht entschlüsselbare Events je Megolm-Sitzung: Kommt der Schlüssel später, wird es erneut versucht. */
const pending = new Map<string, Map<string, { roomId: string; ev: MatrixEvent }>>();
const MAX_PENDING = 5000;
let pendingSize = 0;

function rememberPending(roomId: string, ev: MatrixEvent, sessionId: string) {
  let bucket = pending.get(sessionId);
  if (!bucket) pending.set(sessionId, (bucket = new Map()));
  if (!bucket.has(ev.event_id)) {
    if (pendingSize >= MAX_PENDING) return;
    pendingSize += 1;
  }
  bucket.set(ev.event_id, { roomId, ev });
}

function describeFailure(s: SdkModule, err: unknown): { missing: boolean; note: string } {
  const e = err as { code?: number; maybe_withheld?: string };
  if (e.code === s.DecryptionErrorCode.MissingRoomKey) {
    return {
      missing: true,
      note: e.maybe_withheld
        ? `Der Absender hat den Schlüssel nicht geteilt (${e.maybe_withheld})`
        : 'Der Schlüssel für diese Nachricht ist auf diesem Gerät noch nicht vorhanden',
    };
  }
  if (e.code === s.DecryptionErrorCode.UnknownMessageIndex) {
    return { missing: true, note: 'Diese Nachricht ist älter als der Schlüssel, den dieses Gerät erhalten hat' };
  }
  return { missing: false, note: 'Die Nachricht konnte nicht entschlüsselt werden' };
}

/** Ein Raum-Event entschlüsseln. Unverschlüsselte und gelöschte Events kommen unverändert zurück. */
export async function decryptEvent(roomId: string, ev: MatrixEvent): Promise<MatrixEvent> {
  if (ev.type !== 'm.room.encrypted' || ev.unsigned?.redacted_because) return ev;
  const sessionId = typeof ev.content.session_id === 'string' ? ev.content.session_id : undefined;
  const m = machine;
  const s = sdk;
  if (!m || !s) {
    return { ...ev, e2e: { status: 'error', sessionId, note: 'Die Verschlüsselung ist auf diesem Gerät nicht verfügbar' } };
  }
  const { e2e: _e2e, ...raw } = ev;
  try {
    const res = await m.decryptRoomEvent(
      JSON.stringify({ ...raw, room_id: roomId }),
      new s.RoomId(roomId),
      new s.DecryptionSettings(s.TrustRequirement.Untrusted),
    );
    const clear = JSON.parse(res.event) as { type?: string; content?: Json };
    const content: Json = { ...(clear.content ?? {}) };
    // Beziehungen (Antwort, Bearbeitung, Reaktion) stehen bei verschlüsselten Events im Klartext daneben
    const outer = ev.content['m.relates_to'];
    if (outer && !content['m.relates_to']) content['m.relates_to'] = outer;
    const e2e: E2EInfo = { status: 'ok', sessionId, device: res.senderDevice?.toString() };
    const out: MatrixEvent = { ...ev, type: String(clear.type ?? 'm.room.message'), content, e2e };
    const bundled = ev.unsigned?.['m.relations']?.['m.replace'];
    if (bundled && typeof bundled === 'object' && bundled.type === 'm.room.encrypted') {
      const edit = await decryptEvent(roomId, bundled);
      out.unsigned = { ...ev.unsigned, 'm.relations': { ...ev.unsigned!['m.relations'], 'm.replace': edit } };
    }
    if (sessionId) {
      const bucket = pending.get(sessionId);
      if (bucket?.delete(ev.event_id)) pendingSize -= 1;
    }
    return out;
  } catch (err) {
    const { missing, note } = describeFailure(s, err);
    if (sessionId) {
      rememberPending(roomId, ev, sessionId);
      if (missing) requestFromBackup(roomId, sessionId);
    }
    return { ...ev, e2e: { status: missing ? 'missing' : 'error', sessionId, note } };
  }
}

export function decryptEvents(roomId: string, events: MatrixEvent[]): Promise<MatrixEvent[]> {
  if (!events.some((e) => e.type === 'm.room.encrypted')) return Promise.resolve(events);
  return Promise.all(events.map((e) => decryptEvent(roomId, e)));
}

function onRoomKeys(infos: Sdk.RoomKeyInfo[]) {
  const sessions = infos.map((i) => i.sessionId);
  // Nicht im Rückruf selbst entschlüsseln: Die Bibliothek ist an dieser Stelle noch beschäftigt
  setTimeout(() => void retrySessions(sessions), 0);
  scheduleBackupUpload();
}

async function retrySessions(sessionIds: string[]) {
  for (const sessionId of sessionIds) {
    const bucket = pending.get(sessionId);
    if (!bucket) continue;
    pending.delete(sessionId);
    pendingSize -= bucket.size;
    for (const { roomId, ev } of bucket.values()) {
      const d = await decryptEvent(roomId, ev);
      if (d.e2e?.status === 'ok') decryptedListeners.forEach((fn) => fn(roomId, d));
    }
  }
}

/** Alle noch nicht lesbaren Events dieser Liste erneut versuchen (z. B. nach dem Wiederherstellen). */
export async function retryEvents(items: { roomId: string; ev: MatrixEvent }[]) {
  for (const { roomId, ev } of items) {
    const d = await decryptEvent(roomId, ev);
    if (d.e2e?.status === 'ok') decryptedListeners.forEach((fn) => fn(roomId, d));
  }
}

/* ── Verschlüsseln ──────────────────────────────────────────────────────── */

const HISTORY: Record<string, number> = { invited: 0, joined: 1, shared: 2, world_readable: 3 };

/** Empfänger der Raumschlüssel: Mitglieder, und Eingeladene, sofern sie den Verlauf ab Einladung sehen dürfen. */
export function encryptionTargets(room: RoomData): string[] {
  const visibility = String(stateContent(room, 'm.room.history_visibility')?.history_visibility ?? 'shared');
  const out: string[] = [];
  for (const [userId, ev] of Object.entries(room.state['m.room.member'] ?? {})) {
    const membership = ev.content.membership;
    if (membership === 'join' || (membership === 'invite' && visibility !== 'joined')) out.push(userId);
  }
  return out;
}

async function shareRoomKey(room: RoomData) {
  const { m, s } = await ready();
  const users = encryptionTargets(room);
  await ensureOlmSessions(users);
  const settings = new s.EncryptionSettings();
  settings.sharingStrategy = s.CollectStrategy.allDevices();
  const visibility = String(stateContent(room, 'm.room.history_visibility')?.history_visibility ?? 'shared');
  settings.historyVisibility = HISTORY[visibility] ?? HISTORY.shared;
  const config = stateContent(room, 'm.room.encryption') ?? {};
  if (typeof config.rotation_period_ms === 'number' && config.rotation_period_ms > 0) {
    settings.rotationPeriod = BigInt(Math.round(config.rotation_period_ms)) * 1000n;
  }
  if (typeof config.rotation_period_msgs === 'number' && config.rotation_period_msgs > 0) {
    settings.rotationPeriodMessages = BigInt(Math.round(config.rotation_period_msgs));
  }
  const requests = await m.shareRoomKey(new s.RoomId(room.id), users.map((u) => new s.UserId(u)), settings);
  for (const req of requests) await sendRequest(req);
}

/**
 * Inhalt eines Raum-Events verschlüsseln. Vorher bekommt jedes Gerät der Mitglieder den aktuellen Raumschlüssel
 * (bei Bedarf ein neuer, etwa wenn jemand den Raum verlassen hat). Je Raum läuft immer nur ein Vorgang.
 */
export function encryptEvent(roomId: string, type: string, content: Json): Promise<Json> {
  return withLock(`room:${roomId}`, async () => {
    const { m, s } = await ready();
    const room = getState().rooms[roomId];
    if (!room) throw new Error('Raum nicht gefunden');
    await shareRoomKey(room);
    const encrypted = await m.encryptRoomEvent(new s.RoomId(roomId), type, JSON.stringify(content));
    const out = JSON.parse(encrypted) as Json;
    if (content['m.relates_to'] && !out['m.relates_to']) out['m.relates_to'] = content['m.relates_to'];
    return out;
  });
}

/** Raumschlüssel vorab verteilen (z. B. beim Öffnen des Eingabefelds), damit das erste Senden schneller geht. */
export function prepareRoomKey(roomId: string) {
  if (!machine) return;
  void withLock(`room:${roomId}`, async () => {
    const room = getState().rooms[roomId];
    if (room) await shareRoomKey(room);
  }).catch(() => undefined);
}

/** Verschlüsselte To-Device-Nachricht an bestimmte Geräte (Signalisierung in verschlüsselten Sprachkanälen). */
export function sendEncryptedToDevice(targets: { userId: string; deviceId: string }[], type: string, content: Json) {
  return withLock('to-device', async () => {
    const { m, s } = await ready();
    const users = [...new Set(targets.map((t) => t.userId))];
    await ensureOlmSessions(users);
    const messages: Record<string, Record<string, Json>> = {};
    for (const t of targets) {
      const device = await m.getDevice(new s.UserId(t.userId), new s.DeviceId(t.deviceId));
      if (!device) throw new Error('Das Gerät des Gesprächspartners ist unbekannt');
      const payload = await device.encryptToDeviceEvent(type, content);
      (messages[t.userId] ??= {})[t.deviceId] = JSON.parse(payload) as Json;
    }
    await mx.sendToDevice('m.room.encrypted', newTxnId(), messages);
  });
}

/* ── Geräte ─────────────────────────────────────────────────────────────── */

export interface DeviceInfo {
  deviceId: string;
  name?: string;
  fingerprint?: string;
  current: boolean;
}

/** Geräte einer Person mit ihren Fingerabdrücken (fragt bei Bedarf den Server). */
export async function devicesOf(userId: string): Promise<DeviceInfo[]> {
  const { m, s } = await ready();
  await m.updateTrackedUsers([new s.UserId(userId)]);
  await processOutgoing();
  const own = m.deviceId.toString();
  const devices = await m.getUserDevices(new s.UserId(userId), 1);
  return devices
    .devices()
    .filter((d) => !d.isDeleted())
    .map((d) => {
      const ed = d.ed25519Key?.toBase64();
      return {
        deviceId: d.deviceId.toString(),
        name: d.displayName,
        fingerprint: ed ? formatFingerprint(ed) : undefined,
        current: userId === m.userId.toString() && d.deviceId.toString() === own,
      };
    });
}

/* ── Schlüsselsicherung ─────────────────────────────────────────────────── */

interface BackupVersion {
  version: string;
  algorithm: string;
  auth_data: { public_key?: string } & Json;
  count?: number;
}

interface KeyBackupData {
  session_data: { ephemeral: string; ciphertext: string; mac: string };
}

async function currentBackup(): Promise<BackupVersion | null> {
  try {
    const info = await mx.crypto<BackupVersion>('GET', '/room_keys/version');
    return info.algorithm === BACKUP_ALGORITHM ? info : null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Beim Start: Ist die Sicherung auf diesem Gerät entsperrt und passt sie noch zum Server? */
export async function checkBackup() {
  try {
    const { m } = await ready();
    const gen = generation;
    const info = await currentBackup();
    if (gen !== generation) return;
    const keys = await m.getBackupKeys();
    const key = keys.decryptionKey;
    if (!info) {
      if (await m.isBackupEnabled()) await m.disableBackup();
      setCrypto({ backup: 'none', backupVersion: undefined });
      return;
    }
    const pub = info.auth_data.public_key;
    if (key && pub && key.megolmV1PublicKey.publicKeyBase64 === pub) {
      if (keys.backupVersion !== info.version) await m.saveBackupDecryptionKey(key, info.version);
      await m.enableBackupV1(pub, info.version);
      setCrypto({ backup: 'active', backupVersion: info.version });
      scheduleBackupUpload();
      return;
    }
    if (await m.isBackupEnabled()) await m.disableBackup();
    setCrypto({ backup: 'locked', backupVersion: info.version });
  } catch (err) {
    if (!(err instanceof CryptoUnavailableError)) console.warn('Schlüsselsicherung nicht geprüft', err);
  }
}

let backupTimer: ReturnType<typeof setTimeout> | undefined;
let backupRunning = false;
function scheduleBackupUpload() {
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => void uploadBackup(), 1500);
}

/** Neue Raumschlüssel (verschlüsselt mit dem öffentlichen Sicherungsschlüssel) auf den Server laden. */
async function uploadBackup() {
  const m = machine;
  if (!m || backupRunning || getState().crypto.backup !== 'active') return;
  backupRunning = true;
  try {
    for (let i = 0; i < 50; i++) {
      const req = await m.backupRoomKeys();
      if (!req) break;
      await sendRequest(req);
    }
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.errcode === 'M_WRONG_ROOM_KEYS_VERSION')) void checkBackup();
    else console.warn('Schlüsselsicherung: Hochladen fehlgeschlagen', err);
  } finally {
    backupRunning = false;
  }
}

/** Neue Schlüsselsicherung anlegen. Gibt den Wiederherstellungsschlüssel zurück (nur dieses eine Mal sichtbar). */
export async function setupBackup(): Promise<string> {
  const { m, s } = await ready();
  const key = s.BackupDecryptionKey.createRandomKey();
  const pub = key.megolmV1PublicKey.publicKeyBase64;
  const recoveryKey = encodeRecoveryKey(base64ToBytes(key.toBase64()));
  const authData: Json = { public_key: pub };
  try {
    const signatures = await m.sign(canonicalJson(authData));
    authData.signatures = JSON.parse(signatures.asJSON()) as Json;
  } catch {
    /* Signatur ist optional */
  }
  const { version } = await mx.crypto<{ version: string }>('POST', '/room_keys/version', {
    algorithm: BACKUP_ALGORITHM,
    auth_data: authData,
  });
  await m.saveBackupDecryptionKey(key, version);
  await m.enableBackupV1(pub, version);
  setCrypto({ backup: 'active', backupVersion: version });
  void uploadBackup();
  return recoveryKey;
}

function toRoomIdMap(s: SdkModule, byRoom: Map<string, Map<string, Json>>) {
  return new Map([...byRoom].map(([roomId, sessions]) => [new s.RoomId(roomId), sessions] as const));
}

/**
 * Mit dem Wiederherstellungsschlüssel die Sicherung entsperren: alle gesicherten Raumschlüssel laden und künftige
 * Schlüssel dieses Geräts ebenfalls sichern. Wirft eine lesbare Fehlermeldung, wenn der Schlüssel nicht passt.
 */
export async function restoreBackup(recoveryKey: string, onProgress?: (done: number, total: number) => void) {
  const { m, s } = await ready();
  const bytes = decodeRecoveryKey(recoveryKey);
  const key = s.BackupDecryptionKey.fromBase64(bytesToBase64(bytes));
  const info = await currentBackup();
  if (!info) throw new Error('Auf dem Server gibt es keine Schlüsselsicherung');
  const pub = key.megolmV1PublicKey.publicKeyBase64;
  if (info.auth_data.public_key !== pub) throw new Error('Dieser Wiederherstellungsschlüssel passt nicht zur Sicherung');
  const all = await mx.crypto<{ rooms?: Record<string, { sessions?: Record<string, KeyBackupData> }> }>(
    'GET',
    '/room_keys/keys',
    undefined,
    { version: info.version },
  );
  const byRoom = new Map<string, Map<string, Json>>();
  let total = 0;
  for (const [roomId, r] of Object.entries(all.rooms ?? {})) {
    for (const [sessionId, data] of Object.entries(r.sessions ?? {})) {
      total += 1;
      try {
        const d = data.session_data;
        const plain = JSON.parse(key.decryptV1(d.ephemeral, d.mac, d.ciphertext)) as Json;
        let sessions = byRoom.get(roomId);
        if (!sessions) byRoom.set(roomId, (sessions = new Map()));
        sessions.set(sessionId, { ...plain, room_id: roomId, session_id: sessionId });
      } catch {
        /* einzelner beschädigter Eintrag */
      }
    }
  }
  let imported = 0;
  if (byRoom.size) {
    const result = await m.importBackedUpRoomKeys(
      toRoomIdMap(s, byRoom),
      (done, all) => onProgress?.(Number(done), Number(all)),
      info.version,
    );
    imported = result.importedCount;
  }
  await m.saveBackupDecryptionKey(key, info.version);
  await m.enableBackupV1(pub, info.version);
  setCrypto({ backup: 'active', backupVersion: info.version });
  backupTried.clear();
  void uploadBackup();
  return { imported, total };
}

/** Fehlt ein Schlüssel, ihn gezielt aus der Sicherung holen (sofern sie auf diesem Gerät entsperrt ist). */
const backupTried = new Set<string>();
let backupQueue: { roomId: string; sessionId: string }[] = [];
let fetchTimer: ReturnType<typeof setTimeout> | undefined;

function requestFromBackup(roomId: string, sessionId: string) {
  if (getState().crypto.backup !== 'active' || backupTried.has(sessionId)) return;
  backupTried.add(sessionId);
  backupQueue.push({ roomId, sessionId });
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(() => void fetchFromBackup(), 400);
}

async function fetchFromBackup() {
  const queue = backupQueue;
  backupQueue = [];
  try {
    const { m, s } = await ready();
    const keys = await m.getBackupKeys();
    const key = keys.decryptionKey;
    const version = keys.backupVersion;
    if (!key || !version) return;
    const byRoom = new Map<string, Map<string, Json>>();
    for (const { roomId, sessionId } of queue.slice(0, 100)) {
      try {
        const data = await mx.crypto<KeyBackupData>('GET', `/room_keys/keys/${enc(roomId)}/${enc(sessionId)}`, undefined, {
          version,
        });
        const d = data.session_data;
        const plain = JSON.parse(key.decryptV1(d.ephemeral, d.mac, d.ciphertext)) as Json;
        let sessions = byRoom.get(roomId);
        if (!sessions) byRoom.set(roomId, (sessions = new Map()));
        sessions.set(sessionId, { ...plain, room_id: roomId, session_id: sessionId });
      } catch {
        /* nicht in der Sicherung */
      }
    }
    if (byRoom.size) await m.importBackedUpRoomKeys(toRoomIdMap(s, byRoom), () => undefined, version);
  } catch (err) {
    if (!(err instanceof CryptoUnavailableError)) console.warn('Schlüssel aus der Sicherung nicht geladen', err);
  }
}

/** Raumschlüssel, die beim Abmelden verloren gingen (nicht gesichert). */
export async function unsavedKeyCount(): Promise<number> {
  const m = machine;
  if (!m) return 0;
  try {
    const counts = await m.roomKeyCounts();
    return getState().crypto.backup === 'active' ? Math.max(0, counts.total - counts.backedUp) : counts.total;
  } catch {
    return 0;
  }
}
