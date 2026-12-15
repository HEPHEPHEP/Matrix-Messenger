/**
 * Verschlüsselung der simulierten Personen. Jede bekommt ein eigenes Gerät mit echten Olm- und Megolm-Schlüsseln
 * (dieselbe Bibliothek wie der Messenger). Verschlüsselte Räume sind in der Demo damit wirklich verschlüsselt:
 * Der Demo-Server speichert nur Geheimtexte, und die Simulation versteht Max' Nachrichten nur, weil die Geräte
 * der Mitglieder die Raumschlüssel von Max' Gerät bekommen haben.
 *
 * Die Geräte leben nur im Arbeitsspeicher; bei jedem Laden entstehen neue (wie nach einer Neuanmeldung).
 */
import type * as Sdk from '@matrix-org/matrix-sdk-crypto-wasm';
import { loadCryptoLibrary } from '../lib/crypto';
import type { Json, ToDeviceEvent } from '../lib/types';
import { type DemoServer, ME, type RoomRec, type StoredEvent, randomId } from './server';

type OutgoingRequest =
  | Sdk.KeysUploadRequest
  | Sdk.KeysQueryRequest
  | Sdk.KeysClaimRequest
  | Sdk.ToDeviceRequest
  | Sdk.SignatureUploadRequest
  | Sdk.RoomMessageRequest
  | Sdk.KeysBackupRequest;

interface SimDevice {
  userId: string;
  deviceId: string;
  machine: Sdk.OlmMachine;
  /** Alle Vorgänge eines Geräts laufen nacheinander (wie in einem echten Client) */
  queue: Promise<unknown>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SimCrypto {
  private sdk!: typeof Sdk;
  private devices = new Map<string, SimDevice>();
  /** Gerät, mit dem eine Person schreibt */
  private primary = new Map<string, SimDevice>();
  private history: Promise<void> | null = null;
  private maxReady!: Promise<void>;
  private resolveMax!: () => void;
  /** Entschlüsselte To-Device-Nachrichten an simulierte Geräte (für Tests) */
  onToDevice?: (to: { userId: string; deviceId: string }, ev: ToDeviceEvent) => void;

  constructor(private s: DemoServer) {
    this.maxReady = new Promise((resolve) => (this.resolveMax = resolve));
  }

  /** Geräte für die simulierten Personen anlegen und ihre Schlüssel beim Demo-Server hinterlegen. */
  async start(userIds: string[]) {
    this.sdk = await loadCryptoLibrary();
    const keys = this.s.keys;
    const session = () => this.s.d.session?.deviceId;
    keys.deliver = (userId, deviceId, ev) => this.receive(userId, deviceId, ev);
    keys.onDeviceListChange = (userId) => this.deviceListChanged(userId);
    keys.onUpload = (userId, deviceId) => {
      if (userId === ME && deviceId === session()) this.resolveMax();
    };
    // Geräte vom letzten Besuch gibt es nicht mehr – außer der angemeldeten Sitzung
    for (const userId of Object.keys(keys.k.devices)) {
      for (const deviceId of keys.deviceIds(userId)) {
        if (!(userId === ME && deviceId === session())) keys.deleteDevice(userId, deviceId);
      }
    }
    const sid = session();
    if (sid && keys.hasKeys(ME, sid)) this.resolveMax();
    for (const userId of userIds) this.primary.set(userId, await this.createDevice(userId, 'Smartphone'));
  }

  private async createDevice(userId: string, name: string) {
    const s = this.sdk;
    const deviceId = `SIM${randomId(8).toUpperCase()}`;
    const machine = await s.OlmMachine.initialize(new s.UserId(userId), new s.DeviceId(deviceId));
    const dev: SimDevice = { userId, deviceId, machine, queue: Promise.resolve() };
    this.devices.set(`${userId}|${deviceId}`, dev);
    await this.run(dev, () => this.flush(dev));
    this.s.keys.setDeviceName(userId, deviceId, name);
    return dev;
  }

  has(userId: string) {
    return this.primary.has(userId);
  }

  private run<T>(dev: SimDevice, fn: () => Promise<T>): Promise<T> {
    const p = dev.queue.then(fn);
    dev.queue = p.catch(() => undefined);
    return p;
  }

  /** Anfragen eines Geräts direkt beim Demo-Server erledigen. */
  private async flush(dev: SimDevice) {
    for (let round = 0; round < 6; round++) {
      const requests = (await dev.machine.outgoingRequests()) as OutgoingRequest[];
      if (!requests.length) return;
      for (const req of requests) await this.send(dev, req);
    }
  }

  private async send(dev: SimDevice, req: OutgoingRequest) {
    const s = this.sdk;
    const keys = this.s.keys;
    const body = JSON.parse(req.body) as Json;
    let res: Json = {};
    switch (req.type) {
      case s.RequestType.KeysUpload:
        res = keys.upload(dev.userId, dev.deviceId, body);
        break;
      case s.RequestType.KeysQuery:
        res = keys.query(body);
        break;
      case s.RequestType.KeysClaim:
        res = keys.claim(body);
        break;
      case s.RequestType.ToDevice:
        keys.sendToDevice(dev.userId, (req as Sdk.ToDeviceRequest).event_type, (body.messages ?? {}) as Json);
        break;
      case s.RequestType.SignatureUpload:
        res = { failures: {} };
        break;
      default:
        break;
    }
    if (req.id) await dev.machine.markRequestAsSent(req.id, req.type, JSON.stringify(res));
  }

  /** To-Device-Nachricht an ein simuliertes Gerät (z. B. ein Raumschlüssel von Max). */
  private receive(userId: string, deviceId: string, ev: ToDeviceEvent): boolean {
    const dev = this.devices.get(`${userId}|${deviceId}`);
    if (!dev) return false;
    const s = this.sdk;
    const keys = this.s.keys;
    this.run(dev, async () => {
      const processed = await dev.machine.receiveSyncChanges(
        JSON.stringify([ev]),
        new s.DeviceLists(),
        new Map(Object.entries(keys.counts(userId, deviceId))),
        new Set(keys.unusedFallback(userId, deviceId)),
      );
      for (const p of processed) {
        if (p.type !== s.ProcessedToDeviceEventType.Decrypted || !this.onToDevice) continue;
        const d = p as Sdk.DecryptedToDeviceEvent;
        const raw = JSON.parse(d.rawEvent) as { type?: string; content?: Json };
        this.onToDevice(
          { userId, deviceId },
          {
            type: String(raw.type ?? ''),
            sender: d.encryptionInfo.sender.toString(),
            content: raw.content ?? {},
            encrypted: true,
            senderDevice: d.encryptionInfo.senderDevice?.toString(),
          },
        );
      }
      await this.flush(dev);
    }).catch((err) => console.warn('Demo-Verschlüsselung:', err));
    return true;
  }

  private deviceListChanged(userId: string) {
    const s = this.sdk;
    for (const dev of this.devices.values()) {
      this.run(dev, () => dev.machine.receiveSyncChanges('[]', new s.DeviceLists([new s.UserId(userId)]), new Map())).catch(
        () => undefined,
      );
    }
  }

  private members(room: RoomRec) {
    return Object.entries(room.state['m.room.member'] ?? {})
      .filter(([, ev]) => ev.content.membership === 'join' || ev.content.membership === 'invite')
      .map(([id]) => id);
  }

  /** Inhalt einer simulierten Person für einen verschlüsselten Raum verschlüsseln (Raumschlüssel vorher verteilen). */
  encrypt(room: RoomRec, sender: string, type: string, content: Json, device?: SimDevice): Promise<Json> {
    const dev = device ?? this.primary.get(sender);
    if (!dev) return Promise.reject(new Error(`Kein Gerät für ${sender}`));
    const s = this.sdk;
    return this.run(dev, async () => {
      const ids = () => this.members(room).map((u) => new s.UserId(u));
      await dev.machine.updateTrackedUsers(ids());
      await this.flush(dev);
      const claim = await dev.machine.getMissingSessions(ids());
      if (claim) await this.send(dev, claim);
      const settings = new s.EncryptionSettings();
      settings.sharingStrategy = s.CollectStrategy.allDevices();
      settings.historyVisibility = s.HistoryVisibility.Shared;
      for (const req of await dev.machine.shareRoomKey(new s.RoomId(room.id), ids(), settings)) await this.send(dev, req);
      return JSON.parse(await dev.machine.encryptRoomEvent(new s.RoomId(room.id), type, JSON.stringify(content))) as Json;
    });
  }

  /** Verschlüsselte Nachricht mit dem Gerät eines Mitglieds lesen (null, wenn keines den Schlüssel hat). */
  async decrypt(room: RoomRec, ev: StoredEvent): Promise<StoredEvent | null> {
    const s = this.sdk;
    for (const userId of this.s.joined(room)) {
      const dev = this.primary.get(userId);
      if (!dev || userId === ev.sender) continue;
      try {
        const res = await this.run(dev, () =>
          dev.machine.decryptRoomEvent(JSON.stringify(ev), new s.RoomId(room.id), new s.DecryptionSettings(s.TrustRequirement.Untrusted)),
        );
        const clear = JSON.parse(res.event) as { type?: string; content?: Json };
        const content: Json = { ...(clear.content ?? {}) };
        if (ev.content['m.relates_to'] && !content['m.relates_to']) content['m.relates_to'] = ev.content['m.relates_to'];
        return { ...ev, type: String(clear.type ?? 'm.room.message'), content };
      } catch {
        /* dieses Gerät hat den Schlüssel nicht – das nächste versuchen */
      }
    }
    return null;
  }

  /**
   * Beim ersten Start: Den Beispielverlauf verschlüsselter Räume verschlüsseln, sobald Max' Gerät seine Schlüssel
   * hochgeladen hat. Max' eigene ältere Nachrichten stammen von seinem „früheren Gerät“, das die Raumschlüssel
   * ebenfalls an sein jetziges Gerät verteilt. Wartet höchstens timeoutMs.
   */
  ready(timeoutMs = 10_000): Promise<void> {
    if (!this.s.d.keys.pendingRooms.length && !this.history) return Promise.resolve();
    this.history ??= this.maxReady.then(() => this.encryptHistory()).catch((err) => console.warn('Demo-Verschlüsselung:', err));
    return Promise.race([this.history, sleep(timeoutMs)]);
  }

  private async encryptHistory() {
    const pendingRooms = [...this.s.d.keys.pendingRooms];
    if (!pendingRooms.length) return;
    const earlier = await this.createDevice(ME, 'Smartphone');
    for (const roomId of pendingRooms) {
      const room = this.s.d.rooms[roomId];
      if (!room) continue;
      for (const ev of room.events) {
        if (ev.type !== 'm.room.message' || ev.unsigned?.redacted_because) continue;
        const dev = ev.sender === ME ? earlier : this.primary.get(ev.sender);
        if (!dev) continue;
        ev.content = await this.encrypt(room, ev.sender, ev.type, ev.content, dev);
        ev.type = 'm.room.encrypted';
      }
    }
    this.s.d.keys.pendingRooms = [];
    this.s.touch();
  }
}
