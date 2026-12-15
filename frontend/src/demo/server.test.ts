import { beforeEach, describe, expect, it } from 'vitest';
import { mutedRooms } from '../lib/pushrules';
import type { Json } from '../lib/types';
import { PEOPLE, ROOMS, seed } from './seed';
import { DemoServer, emptyData, ME, textContent } from './server';

// Node hat (ohne Schalter) keinen localStorage – für die Tests genügt ein Ersatz im Speicher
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

let s: DemoServer;
let token: string;

async function call(method: string, path: string, body?: Json, auth = true) {
  const headers = new Headers(auth ? { Authorization: `Bearer ${token}` } : {});
  const res = await s.handle(method, new URL(path, 'http://localhost'), headers, body === undefined ? undefined : JSON.stringify(body));
  return { status: res.status, body: (await res.json()) as Json };
}

const enc = encodeURIComponent;
const sync = async (since?: string) =>
  (await call('GET', `/_matrix/client/v3/sync?timeout=0${since ? `&since=${since}` : ''}`)).body as {
    next_batch: string;
    rooms: { join: Record<string, Json>; invite: Record<string, Json>; leave: Record<string, Json> };
    account_data: { events: Json[] };
  };
const unread = (room: Json) => room.unread_notifications as { notification_count: number; highlight_count: number };
const timelineOf = (room: Json) => (room.timeline as { events: Json[] }).events;

beforeEach(() => {
  s = new DemoServer(emptyData());
  s.quiet = true;
  seed(s);
  s.quiet = false;
  token = s.issueSession().token;
});

describe('Demo-Server: Sync', () => {
  it('liefert Räume, Einladungen, Ungelesen-Zähler und Direktnachrichten', async () => {
    const res = await sync();
    expect(Object.keys(res.rooms.join)).toEqual(expect.arrayContaining([ROOMS.team, ROOMS.empfang, ROOMS.dmAnna, ROOMS.notes]));
    expect(Object.keys(res.rooms.invite)).toEqual([ROOMS.qz]);
    expect(res.rooms.join[ROOMS.fortbildung]).toBeUndefined();
    expect(unread(res.rooms.join[ROOMS.team])).toEqual({ notification_count: 2, highlight_count: 1 });
    expect(unread(res.rooms.join[ROOMS.empfang]).notification_count).toBe(3);
    expect(unread(res.rooms.join[ROOMS.labor]).notification_count).toBe(0);
    expect(res.account_data.events.find((e) => e.type === 'm.direct')).toBeTruthy();
  });

  it('verlangt ein gültiges Zugangstoken', async () => {
    const res = await call('GET', '/_matrix/client/v3/sync', undefined, false);
    expect(res.status).toBe(401);
    expect(res.body.errcode).toBe('M_UNKNOWN_TOKEN');
  });

  it('liefert gesendete Nachrichten im nächsten Sync – mit Transaktions-ID, ohne Dopplung', async () => {
    const first = await sync();
    const path = `/_matrix/client/v3/rooms/${enc(ROOMS.empfang)}/send/m.room.message/txn1`;
    const a = await call('PUT', path, { msgtype: 'm.text', body: 'Hallo' });
    const b = await call('PUT', path, { msgtype: 'm.text', body: 'Hallo' });
    expect(a.status).toBe(200);
    expect(b.body.event_id).toBe(a.body.event_id);
    const next = await sync(first.next_batch);
    const events = timelineOf(next.rooms.join[ROOMS.empfang]).filter((e) => e.type === 'm.room.message');
    expect(events).toHaveLength(1);
    expect(events[0].event_id).toBe(a.body.event_id);
    expect((events[0].unsigned as Json).transaction_id).toBe('txn1');
  });

  it('Lesemarkierung setzt den Zähler zurück', async () => {
    const res = await sync();
    const events = timelineOf(res.rooms.join[ROOMS.empfang]);
    const last = events[events.length - 1].event_id as string;
    await call('POST', `/_matrix/client/v3/rooms/${enc(ROOMS.empfang)}/read_markers`, { 'm.fully_read': last, 'm.read': last });
    const next = await sync(res.next_batch);
    expect(unread(next.rooms.join[ROOMS.empfang]).notification_count).toBe(0);
  });

  it('private Lesebestätigung: Zähler zurück, nur für einen selbst sichtbar', async () => {
    const res = await sync();
    const events = timelineOf(res.rooms.join[ROOMS.empfang]);
    const last = events[events.length - 1].event_id as string;
    await call('POST', `/_matrix/client/v3/rooms/${enc(ROOMS.empfang)}/read_markers`, { 'm.fully_read': last, 'm.read.private': last });
    const next = await sync(res.next_batch);
    const room = next.rooms.join[ROOMS.empfang];
    expect(unread(room).notification_count).toBe(0);
    const receipt = ((room.ephemeral as { events: Json[] }).events.find((e) => e.type === 'm.receipt')?.content ?? {}) as Json;
    expect(Object.keys((receipt[last] as Json)['m.read.private'] as Json)).toEqual([ME]);
    expect((receipt[last] as Json)['m.read']).toBeUndefined();
  });

  it('Raumeinstellung „Lesebestätigungen aus“: andere bestätigen nur noch privat', async () => {
    const res = await sync();
    const put = await call('PUT', `/_matrix/client/v3/rooms/${enc(ROOMS.team)}/state/de.pliete.receipts/`, { enabled: false });
    expect(put.status).toBe(200);
    const room = s.d.rooms[ROOMS.team];
    expect(s.receiptsOff(room)).toBe(true);
    const ev = room.events[room.events.length - 1];
    s.setReceipt(room, PEOPLE.lea.id, ev.event_id, Date.now(), s.receiptsOff(room));
    const next = await sync(res.next_batch);
    const ephemeral = ((next.rooms.join[ROOMS.team].ephemeral as { events: Json[] } | undefined)?.events ?? []) as Json[];
    expect(ephemeral.some((e) => e.type === 'm.receipt' && JSON.stringify(e.content).includes(PEOPLE.lea.id))).toBe(false);
  });

  it('zählt Nachrichten von vor dem eigenen Beitritt nicht', async () => {
    const res = await call('POST', `/_matrix/client/v3/join/${enc(ROOMS.fortbildung)}`, {});
    expect(res.body.room_id).toBe(ROOMS.fortbildung);
    const after = await sync();
    expect(unread(after.rooms.join[ROOMS.fortbildung]).notification_count).toBe(0);
  });

  it('nimmt Einladungen an und lehnt Beitritte zu privaten Räumen ohne Einladung ab', async () => {
    expect((await call('POST', `/_matrix/client/v3/rooms/${enc(ROOMS.qz)}/join`, {})).status).toBe(200);
    expect((await call('POST', `/_matrix/client/v3/join/${enc(ROOMS.aerzte)}`, {})).status).toBe(200); // schon Mitglied
    const priv = await call('POST', '/api/rooms', { name: 'Privat', visibility: 'private' });
    const roomId = priv.body.room_id as string;
    await call('POST', `/_matrix/client/v3/rooms/${enc(roomId)}/leave`, {});
    expect((await call('POST', `/_matrix/client/v3/join/${enc(roomId)}`, {})).status).toBe(403);
  });
});

describe('Demo-Server: Räume und Rechte', () => {
  it('legt Räume mit den Rechten des echten Backends an', async () => {
    const res = await call('POST', '/api/rooms', { name: 'Projekt', topic: 'Test', visibility: 'public', type: 'voice', retention_days: 30 });
    expect(res.status).toBe(200);
    const roomId = res.body.room_id as string;
    const state = (await call('GET', `/_matrix/client/v3/rooms/${enc(roomId)}/state/m.room.power_levels/`)).body;
    expect(state.invite).toBe(50);
    expect(state.state_default).toBe(50);
    expect((state.events as Json)['de.pliete.call.member']).toBe(0);
    expect((state.users as Json)[ME]).toBe(100);
    const retention = (await call('GET', `/_matrix/client/v3/rooms/${enc(roomId)}/state/m.room.retention/`)).body;
    expect(retention.max_lifetime).toBe(30 * 86_400_000);
    const marker = (await call('GET', `/_matrix/client/v3/rooms/${enc(roomId)}/state/io.matrix.room.type/`)).body;
    expect(marker.type).toBe('voice');
  });

  it('prüft Eingaben wie das Backend', async () => {
    expect((await call('POST', '/api/rooms', { name: ' ', visibility: 'private' })).status).toBe(400);
    expect((await call('POST', '/api/rooms', { name: 'X', visibility: 'private', retention_days: 400 })).status).toBe(400);
  });

  it('Löschen fremder Nachrichten richtet sich nach der Raumberechtigung', async () => {
    const res = await sync();
    const team = timelineOf(res.rooms.join[ROOMS.team]).find((e) => e.type === 'm.room.message' && e.sender !== ME)!;
    const pl = (await call('GET', `/_matrix/client/v3/rooms/${enc(ROOMS.team)}/state/m.room.power_levels/`)).body;
    const mine = Number((pl.users as Json)[ME] ?? pl.users_default ?? 0);
    const needed = Number(pl.redact ?? 50);
    const del = await call('PUT', `/_matrix/client/v3/rooms/${enc(ROOMS.team)}/redact/${enc(team.event_id as string)}/r1`, {});
    expect(del.status).toBe(mine >= needed ? 200 : 403);
  });

  it('meldet eine abgemeldete Sitzung ab', async () => {
    expect((await call('POST', '/_matrix/client/v3/logout', {})).status).toBe(200);
    expect((await call('GET', '/_matrix/client/v3/account/whoami')).status).toBe(401);
    expect(s.d.loggedOut).toBe(true);
  });
});

describe('Demo-Server: Status und Stummschalten', () => {
  const presencePath = `/_matrix/client/v3/presence/${enc(ME)}/status`;

  it('„Nicht stören“ (MSC3026) bleibt beim Synchronisieren erhalten', async () => {
    expect((await call('PUT', presencePath, { presence: 'org.matrix.msc3026.busy', status_msg: 'Fokus' })).status).toBe(200);
    expect((await call('PUT', presencePath, { presence: 'beschäftigt' })).status).toBe(400);
    const res = await call('GET', '/_matrix/client/v3/sync?timeout=0&set_presence=online');
    const mine = (res.body.presence as { events: Json[] }).events.find((e) => e.sender === ME)!;
    expect((mine.content as Json).presence).toBe('org.matrix.msc3026.busy');
    expect((await call('GET', presencePath)).body.presence).toBe('org.matrix.msc3026.busy');
    await call('PUT', presencePath, { presence: 'online' });
    expect((await call('GET', presencePath)).body.presence).toBe('online');
  });

  it('merkt sich „Nicht stören“ für Push-Benachrichtigungen', async () => {
    expect((await call('GET', '/api/auth/me')).body.dnd).toBe(false);
    expect((await call('PUT', '/api/auth/me/dnd', { enabled: 'ja' })).status).toBe(400);
    expect((await call('PUT', '/api/auth/me/dnd', { enabled: true })).body).toEqual({ dnd: true });
    expect((await call('GET', '/api/auth/me')).body.dnd).toBe(true);
    // Namensfarbe
    expect((await call('PUT', '/api/colors/me', { hue: 400 })).status).toBe(400);
    expect((await call('PUT', '/api/colors/me', { hue: 140 })).body).toEqual({ hue: 140 });
    expect((await call('GET', '/api/colors')).body).toEqual({ [ME]: 140 });
    expect((await call('PUT', '/api/colors/me', { hue: null })).body).toEqual({ hue: null });
    expect((await call('GET', '/api/colors')).body).toEqual({});
  });

  it('stumme Räume zählen nur Erwähnungen', async () => {
    const first = await sync();
    const rules = first.account_data.events.find((e) => e.type === 'm.push_rules');
    expect(mutedRooms(rules?.content)).toEqual(new Set([ROOMS.it]));
    const before = unread(first.rooms.join[ROOMS.empfang]);
    const room = `/_matrix/client/v3/pushrules/global/room/${enc(ROOMS.empfang)}`;

    expect((await call('PUT', room, { actions: [] })).status).toBe(200);
    let next = await sync(first.next_batch);
    expect(unread(next.rooms.join[ROOMS.empfang]).notification_count).toBe(before.highlight_count);
    expect(mutedRooms(next.account_data.events.find((e) => e.type === 'm.push_rules')?.content).has(ROOMS.empfang)).toBe(true);

    const empfang = s.d.rooms[ROOMS.empfang];
    s.sendMessage(empfang, PEOPLE.lea.id, textContent('Hallo zusammen'));
    s.sendMessage(empfang, PEOPLE.lea.id, textContent('@Max Mustermann hast du kurz Zeit?', [{ id: ME, name: 'Max Mustermann' }]));
    next = await sync(next.next_batch);
    expect(unread(next.rooms.join[ROOMS.empfang])).toEqual({
      notification_count: before.highlight_count + 1,
      highlight_count: before.highlight_count + 1,
    });

    expect((await call('DELETE', room)).status).toBe(200);
    expect((await call('DELETE', room)).status).toBe(404);
    next = await sync(next.next_batch);
    expect(unread(next.rooms.join[ROOMS.empfang]).notification_count).toBe(before.notification_count + 2);
  });
});
