/**
 * Ende-zu-Ende-Verschlüsselung im Zusammenspiel: Max' Gerät (lib/crypto.ts, echte Bibliothek) und die simulierten
 * Personen (demo/simcrypto.ts) tauschen über den Demo-Server Schlüssel und Nachrichten aus.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PEOPLE, ROOMS, seed } from '../demo/seed';
import { DemoServer, emptyData, ME } from '../demo/server';
import { SimCrypto } from '../demo/simcrypto';
import { setState } from '../store';
import { decryptAttachment, encryptAttachment } from './attachments';
import {
  checkBackup,
  decryptEvent,
  encryptEvent,
  prepareSync,
  processOutgoing,
  restoreBackup,
  sendEncryptedToDevice,
  setupBackup,
  startCrypto,
  stopCrypto,
} from './crypto';
import { mx, setAccessToken } from './http';
import { RecoveryKeyError, decodeRecoveryKey, encodeRecoveryKey } from './recoverykey';
import { applyState, newRoom, type RoomData } from './room';
import type { Json, MatrixEvent, SyncResponse } from './types';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    },
  });
}

const FILTER = JSON.stringify({ room: { timeline: { limit: 50 } } });
let s: DemoServer;
let sim: SimCrypto;
let since: string | undefined;
const realFetch = globalThis.fetch;

/** Wie der Client: Sync holen, Verschlüsselung vorschalten, Räume für die Verschlüsselung bereitstellen. */
async function syncOnce(): Promise<SyncResponse> {
  const res = await mx.sync({ since, timeout: 0, filter: FILTER });
  await prepareSync(res);
  since = res.next_batch;
  const rooms: Record<string, RoomData> = {};
  for (const [id, jr] of Object.entries(res.rooms?.join ?? {})) {
    rooms[id] = { ...newRoom(id), state: applyState({}, [...(jr.state?.events ?? []), ...(jr.timeline?.events ?? []).filter((e) => e.state_key !== undefined)]) };
  }
  setState((st) => ({ rooms: { ...st.rooms, ...rooms } }));
  await processOutgoing();
  return res;
}

const timeline = (res: SyncResponse, roomId: string) => res.rooms?.join?.[roomId]?.timeline?.events ?? [];
const texts = (events: MatrixEvent[]) => events.filter((e) => e.type === 'm.room.message').map((e) => String(e.content.body));

beforeAll(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
    return s.handle((init?.method ?? 'GET').toUpperCase(), url, new Headers(init?.headers), init?.body ?? undefined, init?.signal);
  }) as typeof fetch;
  s = new DemoServer(emptyData());
  s.quiet = true;
  seed(s);
  s.quiet = false;
  const session = s.issueSession();
  setAccessToken(session.token);
  sim = new SimCrypto(s);
  await sim.start(Object.keys(s.d.users).filter((id) => id !== ME));
  s.beforeSync = () => sim.ready(20_000);
  expect(await startCrypto(ME, session.deviceId, { persistent: false })).toBe('ready');
  await processOutgoing();
}, 60_000);

afterAll(async () => {
  await stopCrypto(false);
  globalThis.fetch = realFetch;
});

describe('Ende-zu-Ende-Verschlüsselung über den Demo-Server', () => {
  it('entschlüsselt den Beispielverlauf, den der Server nur verschlüsselt kennt', async () => {
    const res = await syncOnce();
    // Auf dem Server liegt kein Klartext mehr
    const stored = JSON.stringify(s.d.rooms[ROOMS.dmAnna].events);
    expect(stored).not.toContain('Einarbeitung');
    expect(s.d.rooms[ROOMS.dmAnna].events.filter((e) => e.type === 'm.room.message')).toEqual([]);
    // Max' Gerät liest ihn trotzdem – auch seine eigenen älteren Nachrichten (von seinem früheren Gerät)
    const dm = timeline(res, ROOMS.dmAnna);
    expect(texts(dm)).toEqual([
      'Danke für die schnelle Hilfe heute mit der Abrechnung!',
      'Gerne! Die restlichen Fälle schaue ich mir morgen früh an.',
      'Hast du heute kurz Zeit für ein Gespräch wegen der Einarbeitung der neuen Kollegin?',
    ]);
    expect(dm.filter((e) => e.type === 'm.room.message').every((e) => e.e2e?.status === 'ok')).toBe(true);
    // Bearbeitungen im verschlüsselten Gruppenraum bleiben Bearbeitungen (Bezug im Klartext)
    const edit = timeline(res, ROOMS.aerzte).find((e) => e.content['m.new_content']);
    expect((edit?.content['m.relates_to'] as Json | undefined)?.rel_type).toBe('m.replace');
    expect((edit?.content['m.new_content'] as Json).body).toContain('Erledigt');
    // Unverschlüsselte Räume bleiben unverändert
    expect(texts(timeline(res, ROOMS.team)).length).toBeGreaterThan(2);
  }, 60_000);

  it('Max verschlüsselt, Anna liest; Anna antwortet, Max liest', async () => {
    const room = s.d.rooms[ROOMS.dmAnna];
    const content = await encryptEvent(ROOMS.dmAnna, 'm.room.message', { msgtype: 'm.text', body: 'Streng geheim: Tür 42' });
    expect(content.algorithm).toBe('m.megolm.v1.aes-sha2');
    // Leerzeichen und Umlaute kommen in Base64 nicht vor: ein Treffer wäre echter Klartext
    expect(JSON.stringify(content)).not.toContain('Tür 42');
    const { event_id } = await mx.send(ROOMS.dmAnna, 'm.room.encrypted', 'txn-geheim', content);
    const stored = room.events.find((e) => e.event_id === event_id)!;
    const clear = await sim.decrypt(room, stored);
    expect(clear?.content.body).toBe('Streng geheim: Tür 42');
    expect(JSON.stringify(room.events)).not.toContain('Tür 42');

    const reply = await sim.encrypt(room, PEOPLE.anna.id, 'm.room.message', {
      msgtype: 'm.text',
      body: 'Verstanden!',
      'm.relates_to': { 'm.in_reply_to': { event_id } },
    });
    // Beziehungen bleiben für den Server sichtbar (wie in der Spezifikation vorgesehen)
    expect(reply['m.relates_to']).toEqual({ 'm.in_reply_to': { event_id } });
    s.sendMessage(room, PEOPLE.anna.id, reply, { type: 'm.room.encrypted' });
    const res = await syncOnce();
    const got = timeline(res, ROOMS.dmAnna).find((e) => e.sender === PEOPLE.anna.id);
    expect(got?.type).toBe('m.room.message');
    expect(got?.content.body).toBe('Verstanden!');
    expect(got?.content['m.relates_to']).toEqual({ 'm.in_reply_to': { event_id } });
  }, 60_000);

  it('Signale im verschlüsselten Sprachkanal gehen Olm-verschlüsselt an genau ein Gerät', async () => {
    const anna = PEOPLE.anna.id;
    const [annaDevice] = s.keys.deviceIds(anna);
    const got = new Promise<{ to: string; type: string; content: Json; senderDevice?: string }>((resolve) => {
      sim.onToDevice = (to, ev) => resolve({ to: to.deviceId, type: ev.type, content: ev.content, senderDevice: ev.senderDevice });
    });
    const sent: string[] = [];
    const orig = s.keys.sendToDevice.bind(s.keys);
    s.keys.sendToDevice = (sender, type, messages) => {
      sent.push(JSON.stringify({ type, messages }));
      return orig(sender, type, messages);
    };
    try {
      await sendEncryptedToDevice([{ userId: anna, deviceId: annaDevice }], 'de.pliete.call.signal', {
        type: 'offer',
        sdp: 'v=0 a=fingerprint:sha-256 AB:CD',
        device_id: s.d.session!.deviceId,
      });
      const msg = await got;
      expect(msg.to).toBe(annaDevice);
      expect(msg.type).toBe('de.pliete.call.signal');
      expect(msg.content.sdp).toBe('v=0 a=fingerprint:sha-256 AB:CD');
      expect(msg.senderDevice).toBe(s.d.session!.deviceId);
      // Über den Server ging nur Geheimtext
      const wire = sent.find((m) => m.includes('m.room.encrypted') && m.includes(annaDevice));
      expect(wire).toBeDefined();
      expect(wire).not.toContain('fingerprint');
    } finally {
      s.keys.sendToDevice = orig;
      sim.onToDevice = undefined;
    }
  }, 60_000);

  it('Schlüsselsicherung: ein neues Gerät liest alte Nachrichten mit dem Wiederherstellungsschlüssel', async () => {
    expect(s.d.keys.backup).toBeNull();
    const recoveryKey = await setupBackup();
    expect(recoveryKey).toMatch(/^(\S{4} )+\S{1,4}$/);
    // Hochladen läuft im Hintergrund
    for (let i = 0; i < 50 && !Object.keys(s.d.keys.backup?.rooms ?? {}).length; i++) await new Promise((r) => setTimeout(r, 100));
    expect(Object.keys(s.d.keys.backup!.rooms)).toContain(ROOMS.dmAnna);
    expect(JSON.stringify(s.d.keys.backup)).not.toContain('Einarbeitung');

    // Neues Gerät: kennt die alten Raumschlüssel nicht
    const old = s.d.rooms[ROOMS.dmAnna].events.find((e) => e.type === 'm.room.encrypted')!;
    await stopCrypto(true);
    const session = s.issueSession();
    setAccessToken(session.token);
    expect(await startCrypto(ME, session.deviceId, { persistent: false })).toBe('ready');
    await processOutgoing();
    const before = await decryptEvent(ROOMS.dmAnna, old);
    expect(before.e2e?.status).toBe('missing');

    await expect(restoreBackup('EsTc LW2K PGiF wKEo')).rejects.toBeInstanceOf(RecoveryKeyError);
    const { imported, total } = await restoreBackup(recoveryKey);
    expect(total).toBeGreaterThan(0);
    expect(imported).toBe(total);
    const after = await decryptEvent(ROOMS.dmAnna, old);
    expect(after.e2e?.status).toBe('ok');
    expect(after.content.body).toBe('Danke für die schnelle Hilfe heute mit der Abrechnung!');
    await checkBackup();
  }, 60_000);
});

describe('Wiederherstellungsschlüssel', () => {
  it('kodiert 32 Byte und erkennt Tippfehler', () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
    const text = encodeRecoveryKey(key);
    expect(text.replace(/ /g, '')).toHaveLength(48);
    expect(Array.from(decodeRecoveryKey(text))).toEqual(Array.from(key));
    expect(Array.from(decodeRecoveryKey(` ${text.replace(/ /g, '')}\n`))).toEqual(Array.from(key));
    const typo = text.slice(0, 5) + (text[5] === 'A' ? 'B' : 'A') + text.slice(6);
    expect(() => decodeRecoveryKey(typo)).toThrow(RecoveryKeyError);
    expect(() => decodeRecoveryKey('0OIl')).toThrow(RecoveryKeyError);
  });
});

describe('Verschlüsselte Anhänge', () => {
  it('entschlüsselt und erkennt Veränderungen', async () => {
    const data = new TextEncoder().encode('Befund: alles in Ordnung').buffer;
    const { data: ciphertext, file } = await encryptAttachment(data);
    expect(new Uint8Array(ciphertext)).not.toEqual(new Uint8Array(data));
    const plain = await decryptAttachment(ciphertext, { ...file, url: 'mxc://demo.local/x' });
    expect(new TextDecoder().decode(plain)).toBe('Befund: alles in Ordnung');
    const tampered = new Uint8Array(ciphertext.slice(0));
    tampered[0] ^= 1;
    await expect(decryptAttachment(tampered.buffer, { ...file, url: 'mxc://demo.local/x' })).rejects.toThrow(/verändert/);
  });
});
