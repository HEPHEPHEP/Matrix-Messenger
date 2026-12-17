/**
 * Simulierter Matrix-Homeserver und Messenger-Backend für die Demo.
 *
 * Bildet die Teile der Matrix-Client-API und des eigenen Backends nach, die der Messenger nutzt:
 * Long-Polling-Sync, Räume mit Rechten, Einladungen, Lesebestätigungen, Tippen, Anwesenheit, Suche,
 * Dateien und Verwaltung. Alles läuft im Browser; der Zustand liegt im localStorage, Dateien in IndexedDB.
 */
import { escapeHtml, needsFormattedBody, renderMarkdown, renderPlain } from '../lib/markdown';
import { POLL_START_TYPES } from '../lib/polls';
import { mentionsUser } from '../lib/pushrules';
import type { CustomEmoji, Json, MatrixEvent, Role } from '../lib/types';
import { type KeyData, KeyError, KeyStore, emptyKeyData } from './keys';
import * as files from './media';

export const SERVER = 'demo.local';
export const ME = `@max.mustermann:${SERVER}`;
export const CALL_MEMBER = 'de.pliete.call.member';
export const VOICE_MARKER = 'io.matrix.room.type';
export const AUTO_JOIN = 'de.pliete.auto_join';
export const UPLOAD_LIMIT = 15 * 1024 * 1024;
export const STORAGE_KEY = 'mm.demo.state';
export const VERSION = 3;
export const MEGOLM = 'm.megolm.v1.aes-sha2';

const MAX_EVENTS = 400;
const COUNTED = new Set(['m.room.message', 'm.room.encrypted', 'm.sticker', ...POLL_START_TYPES]);
const ROLES: Role[] = ['user', 'moderator', 'admin'];

/* ── Datenmodell ────────────────────────────────────────────────────────── */

export interface StoredEvent extends MatrixEvent {
  pos: number;
  seq: number;
}

export interface UserRec {
  id: string;
  displayname: string;
  avatar_url?: string;
  password: string;
  manualRole: Role;
  ldapRole: Role | null;
  authMethod: 'local' | 'ldap';
  deactivated: boolean;
  created: number;
  lastLogin: number | null;
  presence: 'online' | 'busy' | 'unavailable' | 'offline';
  statusMsg: string;
  /** Status, zu dem die Simulation zurückkehrt */
  homeStatus: string;
  lastActive: number;
  presencePos: number;
}

export interface RoomRec {
  id: string;
  events: StoredEvent[];
  nextSeq: number;
  state: Record<string, Record<string, StoredEvent>>;
  /** Lesebestätigungen; `private` (m.read.private) sieht nur der Benutzer selbst */
  receipts: Record<string, { eventId: string; ts: number; pos: number; private?: boolean }>;
  typing: Record<string, number>;
  typingPos: number;
  fullyRead: { eventId: string; pos: number } | null;
  /** Stream-Position der letzten Änderung der eigenen Mitgliedschaft */
  memberPos: number;
  lastPos: number;
  published: boolean;
  alias?: string;
  deleted?: boolean;
  forgotten?: boolean;
}

export interface EmojiRec {
  id: string;
  shortcode: string;
  animated: boolean;
  uploaded_by: string | null;
  dataUrl?: string;
  fileId?: string;
}

export interface DemoSettings {
  allow_room_creation: boolean;
  deleted_display: 'placeholder' | 'hide';
  page_size: number;
  ldap: {
    server: string;
    domain: string;
    base_dn: string;
    bind_user: string;
    bind_password: string;
    admin_group: string;
    moderator_group: string;
  };
}

export interface DemoData {
  version: number;
  createdAt: number;
  pos: number;
  counter: number;
  users: Record<string, UserRec>;
  rooms: Record<string, RoomRec>;
  accountData: Record<string, { content: Json; pos: number }>;
  emoji: EmojiRec[];
  settings: DemoSettings;
  session: { token: string; deviceId: string } | null;
  loggedOut: boolean;
  /** „Nicht stören“ beim Backend (unterdrückt in echt die Push-Benachrichtigungen) */
  dnd?: boolean;
  /** Selbst gewählte Namensfarben (Farbton 0–359) */
  colors?: Record<string, number>;
  txns: Record<string, string>;
  /** Schlüssel der Ende-zu-Ende-Verschlüsselung (öffentliche Teile und Geheimtexte) */
  keys: KeyData;
  /** Simulation: schon gesendete Gesprächsbeiträge (in verschlüsselten Räumen nicht am Inhalt erkennbar) */
  simSaid?: string[];
}

export function emptyData(now = Date.now()): DemoData {
  return {
    version: VERSION,
    createdAt: now,
    pos: 0,
    counter: 0,
    users: {},
    rooms: {},
    accountData: {},
    emoji: [],
    settings: {
      allow_room_creation: true,
      deleted_display: 'placeholder',
      page_size: 40,
      ldap: {
        server: '',
        domain: '',
        base_dn: '',
        bind_user: '',
        bind_password: '',
        admin_group: 'matrix-admins',
        moderator_group: 'matrix-moderators',
      },
    },
    session: null,
    loggedOut: false,
    txns: {},
    keys: emptyKeyData(),
  };
}

/* ── Fehler und Antworten ───────────────────────────────────────────────── */

class HttpError extends Error {
  constructor(
    public status: number,
    public body: Json,
  ) {
    super(String(body.error ?? status));
  }
}

const mxError = (status: number, errcode: string, error: string) => new HttpError(status, { errcode, error });
const apiError = (status: number, error: string) => new HttpError(status, { error });
const notFound = () => mxError(404, 'M_NOT_FOUND', 'Nicht gefunden');
const forbidden = (error = 'Dafür fehlt die Berechtigung') => mxError(403, 'M_FORBIDDEN', error);
const unrecognized = () => mxError(404, 'M_UNRECOGNIZED', 'Diese Funktion gibt es in der Demo nicht');

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Req {
  method: string;
  segs: string[];
  query: URLSearchParams;
  body: Json;
  form: FormData | null;
  token: string | null;
  signal?: AbortSignal;
}

/* ── Hilfen ─────────────────────────────────────────────────────────────── */

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export function randomId(length = 18) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
/** „Nicht stören“ nach MSC3026, wie es Synapse mit „msc3026_enabled“ annimmt und ausliefert */
const BUSY = 'org.matrix.msc3026.busy';
const wirePresence = (p: UserRec['presence']) => (p === 'busy' ? BUSY : p);
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

export function relatesTo(ev: MatrixEvent): Json {
  return obj(ev.content['m.relates_to']);
}

export function isEditEvent(ev: MatrixEvent) {
  return relatesTo(ev).rel_type === 'm.replace';
}

/** Nachrichteninhalt wie vom Messenger erzeugt (Markdown, Erwähnungen). */
export function textContent(text: string, mentions: { id: string; name: string }[] = [], msgtype = 'm.text'): Json {
  let html: string | null = needsFormattedBody(text) ? renderMarkdown(text) : null;
  const ids: string[] = [];
  for (const m of mentions) {
    const token = `@${m.name}`;
    if (!text.includes(token)) continue;
    ids.push(m.id);
    html = (html ?? renderPlain(text)).split(escapeHtml(token)).join(`<a href="https://matrix.to/#/${m.id}">${escapeHtml(m.name)}</a>`);
  }
  const content: Json = { msgtype, body: text };
  if (html) {
    content.format = 'org.matrix.custom.html';
    content.formatted_body = html;
  }
  content['m.mentions'] = ids.length ? { user_ids: ids } : {};
  return content;
}

function redactedContent(ev: StoredEvent): Json {
  const c = ev.content;
  const keep: Record<string, string[]> = {
    'm.room.member': ['membership'],
    'm.room.create': ['creator'],
    'm.room.join_rules': ['join_rule'],
    'm.room.power_levels': ['ban', 'events', 'events_default', 'kick', 'redact', 'state_default', 'users', 'users_default'],
    'm.room.history_visibility': ['history_visibility'],
  };
  const out: Json = {};
  for (const k of keep[ev.type] ?? []) if (k in c) out[k] = c[k];
  return out;
}

export function defaultPowerLevels(creator: string, extra: Record<string, number> = {}): Json {
  return {
    users: { [creator]: 100, ...extra },
    users_default: 0,
    events_default: 0,
    state_default: 50,
    ban: 50,
    kick: 50,
    redact: 50,
    invite: 0,
    events: {
      'm.room.name': 50,
      'm.room.power_levels': 100,
      'm.room.history_visibility': 100,
      'm.room.canonical_alias': 50,
      'm.room.avatar': 50,
      'm.room.tombstone': 100,
      'm.room.server_acl': 100,
      'm.room.encryption': 100,
    },
    notifications: { room: 50 },
  };
}

/** Rechte wie vom Backend für neue Räume vergeben (siehe backend/blueprints/rooms.py). */
export function policyPowerLevels(creator: string, extra: Record<string, number> = {}): Json {
  return {
    users: { [creator]: 100, ...extra },
    users_default: 0,
    events_default: 0,
    state_default: 50,
    ban: 50,
    kick: 50,
    redact: 50,
    invite: 50,
    events: {
      'm.room.name': 50,
      'm.room.topic': 50,
      'm.room.avatar': 50,
      'm.room.canonical_alias': 50,
      'm.room.join_rules': 50,
      'm.room.retention': 50,
      'm.room.history_visibility': 100,
      'm.room.power_levels': 100,
      'm.room.encryption': 100,
      'm.room.server_acl': 100,
      'm.room.tombstone': 100,
      [CALL_MEMBER]: 0,
    },
    notifications: { room: 50 },
  };
}

export interface CreateRoomOptions {
  id?: string;
  name?: string;
  topic?: string;
  preset: 'private_chat' | 'public_chat' | 'trusted_private_chat';
  isDirect?: boolean;
  invite?: string[];
  inviteExtra?: Json;
  initialState?: { type: string; state_key?: string; content: Json }[];
  publish?: boolean;
  powerLevels?: Json;
  alias?: string;
  ts?: number;
}

type Listener = (room: RoomRec, ev: StoredEvent) => void;

/* ── Server ─────────────────────────────────────────────────────────────── */

export class DemoServer {
  private waiters = new Set<() => void>();
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private emojiUrls = new Map<string, string>();
  /** Beim Aufbau der Beispieldaten kein Speichern und keine Simulation auslösen */
  quiet = false;
  private frozen = false;

  /** Geräte- und Einmalschlüssel, To-Device-Nachrichten und Schlüsselsicherung */
  keys: KeyStore;
  /** Vor dem ersten Sync abwarten (die Demo verschlüsselt dort den Beispielverlauf) */
  beforeSync: (() => Promise<void>) | null = null;

  constructor(public d: DemoData) {
    d.keys ??= emptyKeyData();
    this.keys = new KeyStore(d.keys, () => this.touch(), (userId, deviceId) => userId === ME && deviceId === this.d.session?.deviceId);
  }

  /** Neue Position im Datenstrom: wartende /sync-Anfragen bekommen die Änderung sofort. */
  touch() {
    const pos = this.nextPos();
    this.changed();
    return pos;
  }

  isEncrypted(room: RoomRec) {
    return !!room.state['m.room.encryption']?.[''];
  }

  /* ── Speichern ────────────────────────────────────────────────────────── */

  saveSoon() {
    if (this.quiet) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  /** Nach dem Zurücksetzen nichts mehr schreiben (die Seite lädt gleich neu). */
  stopPersisting() {
    this.frozen = true;
    clearTimeout(this.saveTimer);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    if (this.frozen || this.quiet) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.d));
    } catch {
      // Speicher voll: ältere Ereignisse kürzen und noch einmal versuchen
      for (const room of Object.values(this.d.rooms)) room.events = room.events.slice(-120);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.d));
      } catch {
        /* Demo läuft ohne Speichern weiter */
      }
    }
  }

  private changed() {
    this.saveSoon();
    const waiting = [...this.waiters];
    this.waiters.clear();
    waiting.forEach((fn) => fn());
  }

  onEvent(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /* ── Grundfunktionen ──────────────────────────────────────────────────── */

  nextPos() {
    this.d.pos += 1;
    return this.d.pos;
  }

  newEventId() {
    this.d.counter += 1;
    return `$${this.d.counter.toString(36)}${randomId(20)}`;
  }

  user(id: string): UserRec | undefined {
    return this.d.users[id];
  }

  displayName(id: string) {
    return this.d.users[id]?.displayname ?? id.replace(/^@/, '').split(':')[0];
  }

  membership(room: RoomRec, userId: string): string | undefined {
    return str(room.state['m.room.member']?.[userId]?.content.membership) || undefined;
  }

  joined(room: RoomRec): string[] {
    return Object.entries(room.state['m.room.member'] ?? {})
      .filter(([, ev]) => ev.content.membership === 'join')
      .map(([id]) => id);
  }

  stateContent(room: RoomRec, type: string, key = ''): Json | undefined {
    return room.state[type]?.[key]?.content;
  }

  powerLevels(room: RoomRec): Json {
    return this.stateContent(room, 'm.room.power_levels') ?? {};
  }

  levelOf(room: RoomRec, userId: string): number {
    const pl = this.powerLevels(room);
    const users = obj(pl.users);
    return typeof users[userId] === 'number' ? (users[userId] as number) : Number(pl.users_default ?? 0);
  }

  private needed(room: RoomRec, key: 'ban' | 'kick' | 'redact' | 'invite', fallback: number) {
    const v = this.powerLevels(room)[key];
    return typeof v === 'number' ? v : fallback;
  }

  canSendState(room: RoomRec, userId: string, type: string) {
    const pl = this.powerLevels(room);
    const events = obj(pl.events);
    const needed = typeof events[type] === 'number' ? (events[type] as number) : Number(pl.state_default ?? 50);
    return this.levelOf(room, userId) >= needed;
  }

  canSendEvent(room: RoomRec, userId: string, type: string) {
    const pl = this.powerLevels(room);
    const events = obj(pl.events);
    const needed = typeof events[type] === 'number' ? (events[type] as number) : Number(pl.events_default ?? 0);
    return this.levelOf(room, userId) >= needed;
  }

  isDirectForMe(roomId: string) {
    const map = obj(this.d.accountData['m.direct']?.content);
    return Object.values(map).some((ids) => Array.isArray(ids) && ids.includes(roomId));
  }

  /** Ereignis anlegen; Zustandsereignisse aktualisieren den Raumzustand. */
  addEvent(
    room: RoomRec,
    e: { type: string; sender: string; content: Json; state_key?: string; redacts?: string; ts?: number; txnId?: string },
  ): StoredEvent {
    const pos = this.nextPos();
    const ev: StoredEvent = {
      event_id: this.newEventId(),
      type: e.type,
      sender: e.sender,
      content: e.content,
      origin_server_ts: e.ts ?? Date.now(),
      room_id: room.id,
      pos,
      seq: room.nextSeq,
    };
    room.nextSeq += 1;
    if (e.state_key !== undefined) {
      ev.state_key = e.state_key;
      const prev = room.state[e.type]?.[e.state_key];
      if (prev) ev.unsigned = { prev_content: prev.content, replaces_state: prev.event_id };
      (room.state[e.type] ??= {})[e.state_key] = ev;
    }
    if (e.redacts) ev.redacts = e.redacts;
    if (e.txnId) ev.unsigned = { ...(ev.unsigned ?? {}), transaction_id: e.txnId };
    room.events.push(ev);
    if (room.events.length > MAX_EVENTS) room.events = room.events.slice(-MAX_EVENTS);
    room.lastPos = pos;
    // Wer schreibt, hat den Raum bis hierhin gelesen
    if (COUNTED.has(e.type) && !isEditEvent(ev)) room.receipts[e.sender] = { eventId: ev.event_id, ts: ev.origin_server_ts, pos };
    if ((e.type === 'm.room.message' || e.type === 'm.room.encrypted') && room.typing[e.sender]) {
      delete room.typing[e.sender];
      room.typingPos = pos;
    }
    if (!this.quiet) {
      this.listeners.forEach((fn) => {
        try {
          fn(room, ev);
        } catch (err) {
          console.warn('Demo-Simulation:', err);
        }
      });
    }
    this.changed();
    return ev;
  }

  setMembership(room: RoomRec, target: string, membership: string, sender: string, extra: Json = {}, ts?: number) {
    const prev = this.membership(room, target);
    const content: Json = { ...extra, membership };
    const user = this.d.users[target];
    if ((membership === 'join' || membership === 'invite') && user) {
      content.displayname = user.displayname;
      if (user.avatar_url) content.avatar_url = user.avatar_url;
    }
    const ev = this.addEvent(room, { type: 'm.room.member', state_key: target, sender, content, ts });
    if (target === ME && prev !== membership) room.memberPos = ev.pos;
    if (membership !== 'join') {
      delete room.typing[target];
      const call = this.stateContent(room, CALL_MEMBER, target);
      if (call && Object.keys(call).length) this.addEvent(room, { type: CALL_MEMBER, state_key: target, sender: target, content: {}, ts });
    }
    return ev;
  }

  createRoom(creator: string, o: CreateRoomOptions): RoomRec {
    let id = o.id ?? `!${randomId(18)}:${SERVER}`;
    while (this.d.rooms[id] && !o.id) id = `!${randomId(18)}:${SERVER}`;
    const room: RoomRec = {
      id,
      events: [],
      nextSeq: 1,
      state: {},
      receipts: {},
      typing: {},
      typingPos: 0,
      fullyRead: null,
      memberPos: 0,
      lastPos: 0,
      published: !!o.publish,
      alias: o.alias,
    };
    this.d.rooms[id] = room;
    const ts = o.ts;
    const add = (type: string, content: Json, key = '') => this.addEvent(room, { type, state_key: key, sender: creator, content, ts });
    add('m.room.create', { creator, room_version: '10' });
    this.setMembership(room, creator, 'join', creator, {}, ts);
    const trusted = o.preset === 'trusted_private_chat';
    const extra: Record<string, number> = {};
    if (trusted) for (const u of o.invite ?? []) extra[u] = 100;
    add('m.room.power_levels', o.powerLevels ?? defaultPowerLevels(creator, extra));
    if (o.alias) add('m.room.canonical_alias', { alias: o.alias });
    add('m.room.join_rules', { join_rule: o.preset === 'public_chat' ? 'public' : 'invite' });
    add('m.room.history_visibility', { history_visibility: 'shared' });
    for (const s of o.initialState ?? []) add(s.type, s.content, s.state_key ?? '');
    if (o.name) add('m.room.name', { name: o.name });
    if (o.topic) add('m.room.topic', { topic: o.topic });
    for (const u of o.invite ?? []) {
      this.setMembership(room, u, 'invite', creator, { ...(o.isDirect ? { is_direct: true } : {}), ...(o.inviteExtra ?? {}) }, ts);
    }
    return room;
  }

  sendMessage(room: RoomRec, sender: string, content: Json, opts: { type?: string; ts?: number; txnId?: string } = {}) {
    return this.addEvent(room, { type: opts.type ?? 'm.room.message', sender, content, ts: opts.ts, txnId: opts.txnId });
  }

  react(room: RoomRec, sender: string, eventId: string, key: string, ts?: number) {
    const exists = room.events.some(
      (e) =>
        e.type === 'm.reaction' &&
        e.sender === sender &&
        !e.unsigned?.redacted_because &&
        relatesTo(e).event_id === eventId &&
        relatesTo(e).key === key,
    );
    if (exists) return null;
    return this.addEvent(room, {
      type: 'm.reaction',
      sender,
      content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key } },
      ts,
    });
  }

  edit(room: RoomRec, sender: string, target: StoredEvent, text: string, ts?: number) {
    const fresh = textContent(text);
    delete fresh['m.mentions'];
    return this.addEvent(room, {
      type: 'm.room.message',
      sender,
      ts,
      content: {
        ...textContent(`* ${text}`),
        'm.new_content': fresh,
        'm.relates_to': { rel_type: 'm.replace', event_id: target.event_id },
      },
    });
  }

  redact(room: RoomRec, eventId: string, sender: string, reason?: string, txnId?: string) {
    const target = room.events.find((e) => e.event_id === eventId);
    if (!target) throw notFound();
    if (target.sender !== sender && this.levelOf(room, sender) < this.needed(room, 'redact', 50)) throw forbidden();
    const red = this.addEvent(room, { type: 'm.room.redaction', sender, content: reason ? { reason } : {}, redacts: eventId, txnId });
    target.content = redactedContent(target);
    target.unsigned = { ...(target.unsigned ?? {}), redacted_because: this.plain(red) };
    return red;
  }

  setReceipt(room: RoomRec, userId: string, eventId: string, ts = Date.now(), isPrivate = false) {
    const pos = this.nextPos();
    room.receipts[userId] = isPrivate ? { eventId, ts, pos, private: true } : { eventId, ts, pos };
    if (userId === ME) room.fullyRead = { eventId, pos };
    room.lastPos = pos;
    this.changed();
  }

  setTyping(room: RoomRec, userId: string, typing: boolean, timeoutMs = 20_000) {
    if (typing) room.typing[userId] = Date.now() + Math.min(timeoutMs, 30_000);
    else if (room.typing[userId]) delete room.typing[userId];
    else return;
    room.typingPos = room.lastPos = this.nextPos();
    this.changed();
  }

  setPresence(userId: string, presence: UserRec['presence'], statusMsg?: string) {
    const u = this.d.users[userId];
    if (!u) return;
    if (u.presence === presence && (statusMsg === undefined || statusMsg === u.statusMsg)) return;
    u.presence = presence;
    if (statusMsg !== undefined) u.statusMsg = statusMsg;
    if (presence === 'online' || presence === 'busy') u.lastActive = Date.now();
    u.presencePos = this.nextPos();
    this.changed();
  }

  setAccountData(type: string, content: Json) {
    this.d.accountData[type] = { content, pos: this.nextPos() };
    this.changed();
  }

  /** Stummgeschaltete Räume: Raumregeln ohne Aktionen in m.push_rules (wie bei Synapse) */
  mutedRooms(): Set<string> {
    const rules = obj(this.d.accountData['m.push_rules']?.content.global).room;
    return new Set((Array.isArray(rules) ? (rules as Json[]) : []).filter((r) => Array.isArray(r.actions) && !r.actions.length).map((r) => str(r.rule_id)));
  }

  setRoomMuted(roomId: string, muted: boolean) {
    const ids = this.mutedRooms();
    if (muted) ids.add(roomId);
    else ids.delete(roomId);
    const room = [...ids].map((id) => ({ rule_id: id, actions: [], default: false, enabled: true }));
    this.setAccountData('m.push_rules', { global: { override: [], content: [], room, sender: [], underride: [] } });
    // Zähler neu ausliefern: stumme Räume zählen nur Erwähnungen
    const rec = this.d.rooms[roomId];
    if (rec) rec.lastPos = this.nextPos();
  }

  /* ── Ausgabe ──────────────────────────────────────────────────────────── */

  private plain(ev: StoredEvent): MatrixEvent {
    const out: MatrixEvent = {
      event_id: ev.event_id,
      type: ev.type,
      sender: ev.sender,
      origin_server_ts: ev.origin_server_ts,
      content: ev.content,
      room_id: ev.room_id,
    };
    if (ev.state_key !== undefined) out.state_key = ev.state_key;
    if (ev.redacts) out.redacts = ev.redacts;
    if (ev.unsigned) out.unsigned = ev.unsigned;
    return out;
  }

  private serve(ev: StoredEvent, edits?: Map<string, StoredEvent>): MatrixEvent {
    const out = this.plain(ev);
    const unsigned: Json = { ...(ev.unsigned ?? {}), age: Math.max(0, Date.now() - ev.origin_server_ts) };
    const edit = edits?.get(ev.event_id);
    if (edit && !ev.unsigned?.redacted_because) unsigned['m.relations'] = { 'm.replace': this.plain(edit) };
    out.unsigned = unsigned;
    return out;
  }

  private editsIndex(room: RoomRec): Map<string, StoredEvent> {
    const byId = new Map(room.events.map((e) => [e.event_id, e]));
    const out = new Map<string, StoredEvent>();
    for (const e of room.events) {
      if (!isEditEvent(e) || e.unsigned?.redacted_because) continue;
      const target = byId.get(str(relatesTo(e).event_id));
      if (target && target.sender === e.sender) out.set(target.event_id, e);
    }
    return out;
  }

  mentionsMe(ev: MatrixEvent) {
    return mentionsUser(ev.content, ME, this.displayName(ME));
  }

  unread(room: RoomRec) {
    const r = room.receipts[ME];
    let idx = r ? room.events.findIndex((e) => e.event_id === r.eventId) : -1;
    // Wie Synapse: Nachrichten von vor dem eigenen Beitritt zählen nicht
    for (let i = room.events.length - 1; i > idx; i--) {
      const e = room.events[i];
      const prev = (e.unsigned?.prev_content as Json | undefined)?.membership;
      if (e.type === 'm.room.member' && e.state_key === ME && e.content.membership === 'join' && prev !== 'join') {
        idx = i;
        break;
      }
    }
    let count = 0;
    let highlight = 0;
    const muted = this.mutedRooms().has(room.id);
    for (let i = idx + 1; i < room.events.length; i++) {
      const e = room.events[i];
      if (r && idx < 0 && e.origin_server_ts <= r.ts) continue;
      if (e.sender === ME || !COUNTED.has(e.type) || isEditEvent(e) || e.unsigned?.redacted_because) continue;
      const mention = this.mentionsMe(e);
      if (muted && !mention) continue;
      count += 1;
      if (mention) highlight += 1;
    }
    return { notification_count: count, highlight_count: highlight };
  }

  private summary(room: RoomRec) {
    const members = Object.entries(room.state['m.room.member'] ?? {});
    const joined = members.filter(([, e]) => e.content.membership === 'join').map(([id]) => id);
    const invited = members.filter(([, e]) => e.content.membership === 'invite').map(([id]) => id);
    return {
      'm.heroes': [...joined, ...invited].filter((id) => id !== ME).sort().slice(0, 5),
      'm.joined_member_count': joined.length,
      'm.invited_member_count': invited.length,
    };
  }

  private typingEvent(room: RoomRec) {
    const now = Date.now();
    return { type: 'm.typing', content: { user_ids: Object.entries(room.typing).filter(([, exp]) => exp > now).map(([id]) => id) } };
  }

  private receiptEvent(room: RoomRec, since: number | null) {
    const content: Json = {};
    for (const [userId, r] of Object.entries(room.receipts)) {
      if (since !== null && r.pos <= since) continue;
      // Private Bestätigungen gehen wie bei Synapse nur an den Benutzer selbst
      if (r.private && userId !== ME) continue;
      const kind = r.private ? 'm.read.private' : 'm.read';
      const entry = obj(content[r.eventId]);
      const read = obj(entry[kind]);
      read[userId] = { ts: r.ts };
      entry[kind] = read;
      content[r.eventId] = entry;
    }
    return Object.keys(content).length ? { type: 'm.receipt', content } : null;
  }

  /** Raumeinstellung „Lesebestätigungen aus“ (de.pliete.receipts) */
  receiptsOff(room: RoomRec) {
    return room.state['de.pliete.receipts']?.['']?.content.enabled === false;
  }

  private allState(room: RoomRec): StoredEvent[] {
    return Object.values(room.state).flatMap((byKey) => Object.values(byKey));
  }

  private strippedState(room: RoomRec) {
    const types = ['m.room.create', 'm.room.name', 'm.room.avatar', 'm.room.topic', 'm.room.join_rules', 'm.room.canonical_alias', VOICE_MARKER];
    const out = types
      .map((t) => room.state[t]?.[''])
      .filter((e): e is StoredEvent => !!e)
      .map((e) => ({ type: e.type, state_key: '', sender: e.sender, content: e.content }));
    const own = room.state['m.room.member']?.[ME];
    if (own) {
      out.push({ type: own.type, state_key: ME, sender: own.sender, content: own.content });
      const inviter = room.state['m.room.member']?.[own.sender];
      if (inviter && own.sender !== ME) out.push({ type: inviter.type, state_key: own.sender, sender: inviter.sender, content: inviter.content });
    }
    return out;
  }

  /* ── Sync ─────────────────────────────────────────────────────────────── */

  private waitForChange(since: number, timeoutMs: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      if (this.d.pos > since) return resolve();
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.waiters.delete(finish);
        resolve();
      };
      const onAbort = () => {
        clearTimeout(timer);
        this.waiters.delete(finish);
        reject(new DOMException('Abgebrochen', 'AbortError'));
      };
      const timer = setTimeout(finish, timeoutMs);
      signal?.addEventListener('abort', onAbort);
      this.waiters.add(finish);
    });
  }

  private async sync(req: Req) {
    let since: number | null = req.query.has('since') ? Number(req.query.get('since')) : null;
    if (since !== null && (!Number.isFinite(since) || since > this.d.pos)) since = null;
    const presence = req.query.get('set_presence');
    // Wie Synapse: Synchronisieren überschreibt „Nicht stören“ nicht
    if ((presence === 'online' || presence === 'unavailable' || presence === 'offline') && this.user(ME)?.presence !== 'busy') {
      this.setPresence(ME, presence);
    }
    let limit = 20;
    try {
      const f = JSON.parse(req.query.get('filter') ?? '{}') as Json;
      const l = obj(obj(f.room).timeline).limit;
      if (typeof l === 'number' && l > 0) limit = Math.min(l, 100);
    } catch {
      /* Standard */
    }
    const timeout = Math.min(Number(req.query.get('timeout') ?? 0) || 0, 30_000);
    if (since === null && this.beforeSync) await this.beforeSync();
    if (since !== null && timeout > 0) await this.waitForChange(since, timeout, req.signal);
    return this.buildSync(since, limit);
  }

  private buildSync(since: number | null, limit: number) {
    const join: Json = {};
    const invite: Json = {};
    const leave: Json = {};
    for (const room of Object.values(this.d.rooms)) {
      if (room.forgotten) continue;
      const m = this.membership(room, ME);
      if (m === 'join') {
        if (since === null || room.memberPos > since) join[room.id] = this.fullRoom(room, limit);
        else if (room.lastPos > since) join[room.id] = this.deltaRoom(room, since, limit);
      } else if (m === 'invite') {
        if (since === null || room.memberPos > since) invite[room.id] = { invite_state: { events: this.strippedState(room) } };
      } else if ((m === 'leave' || m === 'ban') && since !== null && room.memberPos > since) {
        const own = room.state['m.room.member']?.[ME];
        leave[room.id] = { timeline: { events: own ? [this.serve(own)] : [] }, state: { events: [] } };
      }
    }
    const presence = Object.values(this.d.users)
      .filter((u) => !u.deactivated && (since === null || u.presencePos > since))
      .map((u) => ({
        type: 'm.presence',
        sender: u.id,
        content: {
          presence: wirePresence(u.presence),
          status_msg: u.statusMsg || undefined,
          last_active_ago: Math.max(0, Date.now() - u.lastActive),
          currently_active: u.presence === 'online' || u.presence === 'busy',
        },
      }));
    const accountData = Object.entries(this.d.accountData)
      .filter(([, v]) => since === null || v.pos > since)
      .map(([type, v]) => ({ type, content: v.content }));
    const deviceId = this.d.session?.deviceId ?? '';
    return {
      next_batch: String(this.d.pos),
      rooms: { join, invite, leave },
      presence: { events: presence },
      account_data: { events: accountData },
      to_device: { events: this.keys.inboxFor(ME, deviceId, since) },
      device_lists: { changed: this.keys.changedSince(since), left: [] },
      device_one_time_keys_count: this.keys.counts(ME, deviceId),
      device_unused_fallback_key_types: this.keys.unusedFallback(ME, deviceId),
    };
  }

  private fullRoom(room: RoomRec, limit: number) {
    const tl = room.events.slice(-limit);
    const ids = new Set(tl.map((e) => e.event_id));
    const edits = this.editsIndex(room);
    const ephemeral = [this.typingEvent(room), this.receiptEvent(room, null)].filter(Boolean);
    return {
      state: { events: this.allState(room).filter((e) => !ids.has(e.event_id)).map((e) => this.serve(e)) },
      timeline: {
        events: tl.map((e) => this.serve(e, edits)),
        limited: room.events.length > tl.length,
        prev_batch: `s${tl[0]?.seq ?? room.nextSeq}`,
      },
      ephemeral: { events: ephemeral },
      account_data: { events: room.fullyRead ? [{ type: 'm.fully_read', content: { event_id: room.fullyRead.eventId } }] : [] },
      unread_notifications: this.unread(room),
      summary: this.summary(room),
    };
  }

  private deltaRoom(room: RoomRec, since: number, limit: number) {
    const fresh = room.events.filter((e) => e.pos > since);
    const tl = fresh.slice(-limit);
    const limited = fresh.length > tl.length;
    const edits = this.editsIndex(room);
    const out: Json = {
      timeline: { events: tl.map((e) => this.serve(e, edits)), limited, prev_batch: `s${tl[0]?.seq ?? room.nextSeq}` },
      unread_notifications: this.unread(room),
      summary: this.summary(room),
    };
    if (limited) {
      const ids = new Set(tl.map((e) => e.event_id));
      out.state = { events: this.allState(room).filter((e) => !ids.has(e.event_id)).map((e) => this.serve(e)) };
    }
    const ephemeral: Json[] = [];
    if (room.typingPos > since) ephemeral.push(this.typingEvent(room));
    const receipts = this.receiptEvent(room, since);
    if (receipts) ephemeral.push(receipts);
    if (ephemeral.length) out.ephemeral = { events: ephemeral };
    if (room.fullyRead && room.fullyRead.pos > since) {
      out.account_data = { events: [{ type: 'm.fully_read', content: { event_id: room.fullyRead.eventId } }] };
    }
    return out;
  }

  /* ── Anfragen ─────────────────────────────────────────────────────────── */

  async handle(method: string, url: URL, headers: Headers, rawBody: unknown, signal?: AbortSignal | null): Promise<Response> {
    try {
      const segs = url.pathname.split('/').slice(1).map((s) => decodeURIComponent(s));
      let body: Json = {};
      let form: FormData | null = null;
      if (rawBody instanceof FormData) form = rawBody;
      else if (typeof rawBody === 'string' && rawBody) body = obj(JSON.parse(rawBody));
      const auth = headers.get('Authorization') ?? '';
      const req: Req = {
        method: method.toUpperCase(),
        segs,
        query: url.searchParams,
        body,
        form,
        token: auth.startsWith('Bearer ') ? auth.slice(7) : null,
        signal: signal ?? undefined,
      };
      const result = segs[0] === '_matrix' ? await this.matrix(req) : await this.api(req);
      if (result instanceof Blob) {
        return new Response(result, { status: 200, headers: { 'Content-Type': result.type || 'application/octet-stream' } });
      }
      return jsonResponse(200, result);
    } catch (err) {
      if (err instanceof HttpError) return jsonResponse(err.status, err.body);
      if (err instanceof KeyError) return jsonResponse(err.status, { errcode: err.errcode, error: err.message });
      if ((err as Error)?.name === 'AbortError') throw err;
      console.error('Demo-Server:', err);
      return jsonResponse(500, { errcode: 'M_UNKNOWN', error: 'Interner Fehler im Demo-Server' });
    }
  }

  /* ── Schlüssel (Ende-zu-Ende-Verschlüsselung) ─────────────────────────── */

  private keysApi(req: Req, what: string | undefined, sub: string | undefined): Json {
    const deviceId = this.d.session?.deviceId ?? '';
    if (req.method === 'POST' && what === 'upload') return this.keys.upload(ME, deviceId, req.body);
    if (req.method === 'POST' && what === 'query') return this.keys.query(req.body);
    if (req.method === 'POST' && what === 'claim') return this.keys.claim(req.body);
    if (req.method === 'POST' && what === 'signatures' && sub === 'upload') return { failures: {} };
    if (req.method === 'POST' && what === 'device_signing' && sub === 'upload') return {};
    if (req.method === 'GET' && what === 'changes') {
      const from = Number(req.query.get('from') ?? 0);
      return { changed: this.keys.changedSince(Number.isFinite(from) ? from : 0), left: [] };
    }
    throw unrecognized();
  }

  private roomKeysApi(req: Req, what: string | undefined, a?: string, b?: string, c?: string): Json {
    const version = req.query.get('version');
    if (what === 'version') {
      if (req.method === 'GET') return this.keys.backupInfo(a);
      if (req.method === 'POST' && !a) return this.keys.createBackup(req.body);
      if (req.method === 'PUT' && a) return {};
      if (req.method === 'DELETE' && a) return this.keys.deleteBackup(a);
    }
    if (what === 'keys') {
      if (req.method === 'GET') return this.keys.getKeys(version, a, b);
      if (req.method === 'PUT') return this.keys.putKeys(version, req.body, a, b);
    }
    void c;
    throw unrecognized();
  }

  private requireAuth(req: Req) {
    if (!this.d.session || req.token !== this.d.session.token) {
      throw mxError(401, 'M_UNKNOWN_TOKEN', 'Sitzung abgelaufen');
    }
  }

  private room(roomId: string): RoomRec {
    const room = this.d.rooms[roomId];
    if (!room || room.deleted) throw mxError(404, 'M_NOT_FOUND', 'Raum nicht gefunden');
    return room;
  }

  private requireJoined(room: RoomRec) {
    if (this.membership(room, ME) !== 'join') throw forbidden('Du bist nicht Mitglied dieses Raums');
  }

  /* ── Matrix-Client-API ────────────────────────────────────────────────── */

  private async matrix(req: Req): Promise<Json | Blob> {
    const [, area, version, ...rest] = req.segs;
    if (area !== 'client') throw unrecognized();
    this.requireAuth(req);
    const m = req.method;
    if (version === 'v1' && rest[0] === 'media') {
      if (rest[1] === 'config') return { 'm.upload.size': UPLOAD_LIMIT };
      if ((rest[1] === 'download' || rest[1] === 'thumbnail') && rest[2] === SERVER) {
        const file = await files.getFile(rest[3] ?? '');
        if (!file) throw mxError(404, 'M_NOT_FOUND', 'Datei nicht gefunden');
        return file.blob;
      }
      throw unrecognized();
    }
    if (version !== 'v3') throw unrecognized();
    const [a, b, c, d] = rest;
    switch (a) {
      case 'sync':
        return this.sync(req);
      case 'rooms':
        return this.roomEndpoint(req, b ?? '', c ?? '', rest.slice(3));
      case 'join':
        return { room_id: this.join(b ?? '', ME).id };
      case 'createRoom':
        return { room_id: this.createRoomEndpoint(req.body).id };
      case 'publicRooms':
        return this.publicRooms(req.method === 'GET' ? {} : req.body);
      case 'directory':
        if (b === 'list' && c === 'room' && d) {
          const room = this.room(d);
          if (m === 'GET') return { visibility: room.published ? 'public' : 'private' };
          if (!this.canSendState(room, ME, 'm.room.canonical_alias')) throw forbidden();
          room.published = req.body.visibility === 'public';
          this.changed();
          return {};
        }
        break;
      case 'user_directory':
        return this.userSearch(req.body);
      case 'profile':
        return this.profile(req, b ?? '', c);
      case 'presence': {
        const u = this.user(b ?? '');
        if (!u) throw notFound();
        if (m === 'PUT') {
          if (b !== ME) throw forbidden();
          const raw = str(req.body.presence);
          const p = raw === BUSY ? 'busy' : raw;
          if (p !== 'online' && p !== 'busy' && p !== 'unavailable' && p !== 'offline') throw mxError(400, 'M_INVALID_PARAM', 'Ungültiger Status');
          this.setPresence(ME, p, str(req.body.status_msg));
          return {};
        }
        return { presence: wirePresence(u.presence), status_msg: u.statusMsg || undefined, last_active_ago: Date.now() - u.lastActive };
      }
      case 'pushrules': {
        if (b === undefined || b === '') return this.d.accountData['m.push_rules']?.content ?? { global: {} };
        const ruleId = d ?? '';
        if (b !== 'global' || (c !== 'room' && c !== 'override') || !ruleId) throw notFound();
        if (m === 'PUT' && c === 'room') {
          if (!Array.isArray(req.body.actions) || req.body.actions.length) throw mxError(400, 'M_INVALID_PARAM', 'Die Demo kennt nur Raumregeln ohne Aktionen');
          this.setRoomMuted(ruleId, true);
          return {};
        }
        if (m === 'DELETE') {
          if (c !== 'room' || !this.mutedRooms().has(ruleId)) throw notFound();
          this.setRoomMuted(ruleId, false);
          return {};
        }
        throw unrecognized();
      }
      case 'user':
        if (b === ME && c === 'account_data' && d) {
          if (m === 'PUT') {
            this.setAccountData(d, req.body);
            return {};
          }
          const entry = this.d.accountData[d];
          if (!entry) throw notFound();
          return entry.content;
        }
        throw forbidden();
      case 'account':
        if (b === 'whoami') return { user_id: ME, device_id: this.d.session?.deviceId };
        if (b === 'password') return this.changePassword(req.body);
        break;
      case 'logout':
        // Wie Synapse: Mit der Sitzung verschwindet auch das Gerät samt seinen Schlüsseln
        if (this.d.session) this.keys.deleteDevice(ME, this.d.session.deviceId);
        this.d.session = null;
        this.d.loggedOut = true;
        this.saveNow();
        return {};
      case 'voip':
        return {};
      case 'sendToDevice':
        if (m !== 'PUT' || !b) throw unrecognized();
        this.keys.sendToDevice(ME, b, obj(req.body.messages));
        return {};
      case 'keys':
        return this.keysApi(req, b, c);
      case 'room_keys':
        return this.roomKeysApi(req, b, c, d, rest[4]);
      case 'search':
        return this.search(req);
      case 'pushers':
        return { pushers: [] };
    }
    throw unrecognized();
  }

  private roomEndpoint(req: Req, roomId: string, action: string, rest: string[]): Json {
    const room = this.room(roomId);
    const m = req.method;
    switch (action) {
      case 'messages':
        this.requireJoined(room);
        return this.messages(room, req.query);
      case 'send': {
        this.requireJoined(room);
        const [type, txnId] = rest;
        if (!type || !txnId) throw unrecognized();
        const key = `${room.id}|${txnId}`;
        if (this.d.txns[key]) return { event_id: this.d.txns[key] };
        if (!this.canSendEvent(room, ME, type)) throw forbidden();
        const ev = this.sendMessage(room, ME, req.body, { type, txnId });
        this.rememberTxn(key, ev.event_id);
        return { event_id: ev.event_id };
      }
      case 'redact': {
        this.requireJoined(room);
        const [eventId, txnId] = rest;
        const key = `${room.id}|${txnId}`;
        if (txnId && this.d.txns[key]) return { event_id: this.d.txns[key] };
        const red = this.redact(room, eventId ?? '', ME, str(req.body.reason) || undefined, txnId);
        if (txnId) this.rememberTxn(key, red.event_id);
        return { event_id: red.event_id };
      }
      case 'state': {
        const [type, key = ''] = rest;
        if (!type) throw unrecognized();
        if (m === 'GET') {
          const ev = room.state[type]?.[key];
          if (!ev) throw mxError(404, 'M_NOT_FOUND', 'Zustand nicht vorhanden');
          return ev.content;
        }
        return { event_id: this.putState(room, type, key, req.body).event_id };
      }
      case 'read_markers': {
        this.requireJoined(room);
        const visible = str(req.body['m.read']);
        const hidden = str(req.body['m.read.private']);
        const eventId = visible || hidden || str(req.body['m.fully_read']);
        if (eventId) this.setReceipt(room, ME, eventId, Date.now(), !visible && !!hidden);
        return {};
      }
      case 'receipt': {
        this.requireJoined(room);
        if (rest[1]) this.setReceipt(room, ME, rest[1], Date.now(), rest[0] === 'm.read.private');
        return {};
      }
      case 'typing':
        if (this.membership(room, ME) === 'join') this.setTyping(room, ME, !!req.body.typing, Number(req.body.timeout) || 20_000);
        return {};
      case 'join':
        return { room_id: this.join(room.id, ME).id };
      case 'leave':
        if (this.membership(room, ME) === 'join' || this.membership(room, ME) === 'invite') this.setMembership(room, ME, 'leave', ME);
        return {};
      case 'forget':
        if (this.membership(room, ME) === 'join') throw mxError(400, 'M_UNKNOWN', 'Du bist noch Mitglied');
        room.forgotten = true;
        this.changed();
        return {};
      case 'kick':
      case 'ban':
      case 'unban':
        this.moderate(room, action, str(req.body.user_id), str(req.body.reason) || undefined);
        return {};
      case 'invite':
        this.invite(room, str(req.body.user_id), {});
        return {};
      case 'joined_members': {
        this.requireJoined(room);
        const joined: Json = {};
        for (const id of this.joined(room)) {
          const c = room.state['m.room.member']![id].content;
          joined[id] = { display_name: c.displayname, avatar_url: c.avatar_url };
        }
        return { joined };
      }
    }
    throw unrecognized();
  }

  private rememberTxn(key: string, eventId: string) {
    this.d.txns[key] = eventId;
    const keys = Object.keys(this.d.txns);
    if (keys.length > 300) for (const k of keys.slice(0, keys.length - 200)) delete this.d.txns[k];
  }

  private messages(room: RoomRec, query: URLSearchParams): Json {
    const from = query.get('from');
    const limit = Math.max(1, Math.min(Number(query.get('limit')) || 20, 100));
    const before = from && /^s\d+$/.test(from) ? Number(from.slice(1)) : room.nextSeq;
    const older = room.events.filter((e) => e.seq < before);
    const chunk = older.slice(-limit);
    const edits = this.editsIndex(room);
    const hasMore = older.length > chunk.length;
    return {
      chunk: chunk.reverse().map((e) => this.serve(e, edits)),
      start: from ?? `s${room.nextSeq}`,
      ...(hasMore && chunk.length ? { end: `s${chunk[chunk.length - 1].seq}` } : {}),
    };
  }

  private putState(room: RoomRec, type: string, key: string, content: Json): StoredEvent {
    if (type === 'm.room.member') {
      const membership = str(content.membership);
      if (key === ME) {
        if (membership === 'leave') return this.setMembership(room, ME, 'leave', ME);
        if (membership === 'join' && this.membership(room, ME) === 'join') {
          const user = this.d.users[ME];
          return this.setMembership(room, ME, 'join', ME, { ...content, displayname: user?.displayname });
        }
      }
      if (membership === 'invite') {
        const extra = { ...content };
        delete extra.membership;
        return this.invite(room, key, extra);
      }
      if (membership === 'leave' || membership === 'ban') return this.moderate(room, membership === 'ban' ? 'ban' : 'kick', key);
      throw forbidden();
    }
    this.requireJoined(room);
    if (!this.canSendState(room, ME, type)) throw forbidden();
    if (type === CALL_MEMBER && key !== ME) throw forbidden('Nur der eigene Teilnahmestatus kann gesetzt werden');
    if (type === 'm.room.power_levels') this.checkPowerLevelChange(room, content);
    return this.addEvent(room, { type, state_key: key, sender: ME, content });
  }

  private checkPowerLevelChange(room: RoomRec, next: Json) {
    const mine = this.levelOf(room, ME);
    const before = obj(this.powerLevels(room).users);
    const after = obj(next.users);
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const a = Number(before[id] ?? 0);
      const b = Number(after[id] ?? 0);
      if (a === b) continue;
      if (b > mine) throw forbidden('Du kannst keine höhere Rolle als deine eigene vergeben');
      if (id !== ME && a >= mine) throw forbidden('Die Rolle dieser Person kannst du nicht ändern');
    }
  }

  invite(room: RoomRec, target: string, extra: Json): StoredEvent {
    this.requireJoined(room);
    const user = this.user(target);
    if (!user) throw mxError(404, 'M_NOT_FOUND', 'Diese Person gibt es nicht');
    if (this.levelOf(room, ME) < this.needed(room, 'invite', 0)) throw forbidden();
    const m = this.membership(room, target);
    if (m === 'join') throw forbidden(`${user.displayname} ist bereits Mitglied`);
    if (m === 'ban') throw forbidden(`${user.displayname} ist in diesem Raum gesperrt`);
    return this.setMembership(room, target, 'invite', ME, extra);
  }

  private moderate(room: RoomRec, action: string, target: string, reason?: string): StoredEvent {
    this.requireJoined(room);
    const mine = this.levelOf(room, ME);
    const needed = this.needed(room, action === 'unban' ? 'ban' : (action as 'kick' | 'ban'), 50);
    if (mine < needed) throw forbidden();
    const current = this.membership(room, target);
    if (action === 'unban') {
      if (current !== 'ban') throw mxError(400, 'M_UNKNOWN', 'Diese Person ist nicht gesperrt');
      return this.setMembership(room, target, 'leave', ME);
    }
    if (target !== ME && this.levelOf(room, target) >= mine) throw forbidden('Diese Person hat dieselbe oder eine höhere Rolle');
    if (action === 'kick' && current !== 'join' && current !== 'invite') throw forbidden('Diese Person ist nicht im Raum');
    return this.setMembership(room, target, action === 'ban' ? 'ban' : 'leave', ME, reason ? { reason } : {});
  }

  join(idOrAlias: string, userId: string): RoomRec {
    let room: RoomRec | undefined;
    if (idOrAlias.startsWith('#')) {
      const alias = idOrAlias.toLowerCase();
      room = Object.values(this.d.rooms).find((r) => !r.deleted && r.alias?.toLowerCase() === alias);
    } else room = this.d.rooms[idOrAlias];
    if (!room || room.deleted) throw mxError(404, 'M_NOT_FOUND', 'Raum nicht gefunden');
    const m = this.membership(room, userId);
    if (m === 'join') return room;
    if (m === 'ban') throw forbidden('Du bist in diesem Raum gesperrt');
    const rule = str(this.stateContent(room, 'm.room.join_rules')?.join_rule, 'invite');
    if (m !== 'invite' && rule !== 'public') throw forbidden('Für diesen Raum brauchst du eine Einladung');
    room.forgotten = false;
    this.setMembership(room, userId, 'join', userId);
    return room;
  }

  private createRoomEndpoint(body: Json): RoomRec {
    const preset = str(body.preset, body.visibility === 'public' ? 'public_chat' : 'private_chat');
    const invite = Array.isArray(body.invite) ? body.invite.map(String) : [];
    for (const id of invite) if (!this.user(id)) throw mxError(404, 'M_NOT_FOUND', `${id} gibt es nicht`);
    const initialState = Array.isArray(body.initial_state)
      ? (body.initial_state as Json[]).map((s) => ({ type: str(s.type), state_key: str(s.state_key), content: obj(s.content) }))
      : [];
    return this.createRoom(ME, {
      preset: preset === 'public_chat' || preset === 'trusted_private_chat' ? preset : 'private_chat',
      name: str(body.name) || undefined,
      topic: str(body.topic) || undefined,
      isDirect: !!body.is_direct,
      invite,
      initialState,
      publish: body.visibility === 'public',
      powerLevels: body.power_level_content_override ? obj(body.power_level_content_override) : undefined,
    });
  }

  private publicRooms(body: Json) {
    const term = str(obj(body.filter).generic_search_term).trim().toLowerCase();
    const chunk = Object.values(this.d.rooms)
      .filter((r) => r.published && !r.deleted && this.stateContent(r, 'm.room.join_rules')?.join_rule === 'public')
      .map((r) => ({
        room_id: r.id,
        name: str(this.stateContent(r, 'm.room.name')?.name) || undefined,
        topic: str(this.stateContent(r, 'm.room.topic')?.topic) || undefined,
        avatar_url: str(this.stateContent(r, 'm.room.avatar')?.url) || undefined,
        canonical_alias: r.alias,
        num_joined_members: this.joined(r).length,
        join_rule: 'public',
        world_readable: false,
        guest_can_join: false,
      }))
      .filter((r) => !term || [r.name, r.topic, r.canonical_alias].some((v) => v?.toLowerCase().includes(term)))
      .sort((a, b) => b.num_joined_members - a.num_joined_members);
    return { chunk, total_room_count_estimate: chunk.length };
  }

  private userSearch(body: Json) {
    const term = str(body.search_term).trim().toLowerCase();
    const limit = Math.min(Number(body.limit) || 10, 50);
    const results = Object.values(this.d.users)
      .filter((u) => !u.deactivated && (u.displayname.toLowerCase().includes(term) || u.id.toLowerCase().includes(term)))
      .sort((a, b) => a.displayname.localeCompare(b.displayname, 'de'))
      .map((u) => ({ user_id: u.id, display_name: u.displayname, avatar_url: u.avatar_url }));
    return { results: results.slice(0, limit), limited: results.length > limit };
  }

  private profile(req: Req, userId: string, field?: string): Json {
    const u = this.user(userId);
    if (!u) throw mxError(404, 'M_NOT_FOUND', 'Profil nicht gefunden');
    if (req.method === 'GET') {
      if (field === 'displayname') return { displayname: u.displayname };
      if (field === 'avatar_url') return { avatar_url: u.avatar_url };
      return { displayname: u.displayname, avatar_url: u.avatar_url };
    }
    if (userId !== ME) throw forbidden();
    if (field === 'displayname') {
      const name = str(req.body.displayname).trim().slice(0, 100);
      if (!name) throw mxError(400, 'M_INVALID_PARAM', 'Bitte einen Namen angeben');
      u.displayname = name;
    } else if (field === 'avatar_url') {
      u.avatar_url = str(req.body.avatar_url) || undefined;
    } else throw unrecognized();
    for (const room of Object.values(this.d.rooms)) {
      if (!room.deleted && this.membership(room, ME) === 'join') this.setMembership(room, ME, 'join', ME);
    }
    this.changed();
    return {};
  }

  private changePassword(body: Json): Json {
    const auth = obj(body.auth);
    if (!auth.type) {
      throw new HttpError(401, { session: 'demo-uia', flows: [{ stages: ['m.login.password'] }], params: {} });
    }
    if (!str(auth.password)) throw mxError(403, 'M_FORBIDDEN', 'Das aktuelle Passwort ist falsch');
    const next = str(body.new_password);
    if (next.length < 8) throw mxError(400, 'M_WEAK_PASSWORD', 'Das Passwort ist zu schwach');
    const me = this.user(ME);
    if (me) me.password = next;
    this.saveSoon();
    return {};
  }

  private search(req: Req) {
    const cat = obj(obj(req.body.search_categories).room_events);
    const term = str(cat.search_term).trim().toLowerCase();
    const filter = obj(cat.filter);
    const roomIds = Array.isArray(filter.rooms) ? filter.rooms.map(String) : Object.keys(this.d.rooms);
    const limit = Math.min(Number(filter.limit) || 10, 50);
    const offset = Number(req.query.get('next_batch') ?? 0) || 0;
    const hits: { ev: StoredEvent; edits: Map<string, StoredEvent> }[] = [];
    for (const id of roomIds) {
      const room = this.d.rooms[id];
      if (!room || room.deleted || this.membership(room, ME) !== 'join') continue;
      const edits = this.editsIndex(room);
      for (const ev of room.events) {
        if (ev.type !== 'm.room.message' || isEditEvent(ev) || ev.unsigned?.redacted_because) continue;
        const edit = edits.get(ev.event_id);
        const content = edit ? obj(edit.content['m.new_content']) : ev.content;
        const text = `${str(content.body)} ${str(ev.content.filename)}`.toLowerCase();
        if (term && text.includes(term)) hits.push({ ev, edits });
      }
    }
    hits.sort((a, b) => b.ev.origin_server_ts - a.ev.origin_server_ts);
    const page = hits.slice(offset, offset + limit);
    return {
      search_categories: {
        room_events: {
          count: hits.length,
          results: page.map(({ ev, edits }) => ({ rank: 1, result: this.serve(ev, edits) })),
          ...(offset + limit < hits.length ? { next_batch: String(offset + limit) } : {}),
        },
      },
    };
  }

  /* ── Eigenes Backend (/api) ───────────────────────────────────────────── */

  effectiveRole(u: UserRec): Role {
    const a = ROLES.indexOf(u.manualRole);
    const b = u.ldapRole ? ROLES.indexOf(u.ldapRole) : 0;
    return ROLES[Math.max(a, b)];
  }

  private appSettings() {
    const s = this.d.settings;
    return { allow_room_creation: s.allow_room_creation, deleted_display: s.deleted_display, page_size: s.page_size };
  }

  private adminSettings() {
    const l = this.d.settings.ldap;
    return {
      ...this.appSettings(),
      ldap: {
        server: l.server,
        domain: l.domain,
        base_dn: l.base_dn,
        bind_user: l.bind_user,
        admin_group: l.admin_group,
        moderator_group: l.moderator_group,
        has_bind_password: !!l.bind_password,
        enabled: !!l.server,
      },
    };
  }

  issueSession() {
    this.d.session = { token: `demo_${randomId(32)}`, deviceId: `DEMO${randomId(6).toUpperCase()}` };
    this.d.loggedOut = false;
    const me = this.user(ME);
    if (me) me.lastLogin = Date.now();
    this.saveNow();
    return this.d.session;
  }

  private async api(req: Req): Promise<Json | Blob> {
    const [, a, b, c, d] = req.segs;
    const m = req.method;
    if (a === 'health') return { status: 'ok' };
    if (a === 'auth' && b === 'login' && m === 'POST') {
      if (!str(req.body.username).trim() || !str(req.body.password)) throw apiError(400, 'Bitte Benutzername und Passwort angeben');
      const session = this.issueSession();
      const me = this.user(ME)!;
      return { access_token: session.token, device_id: session.deviceId, user_id: ME, role: this.effectiveRole(me), auth_method: me.authMethod };
    }
    if (!this.d.session || req.token !== this.d.session.token) throw apiError(401, 'Nicht angemeldet');
    const me = this.user(ME)!;
    const role = this.effectiveRole(me);
    const requireAdmin = () => {
      if (role !== 'admin') throw apiError(403, 'Nur für Administratoren');
    };

    if (a === 'auth' && b === 'me' && !c && m === 'GET') {
      return {
        user_id: ME,
        device_id: this.d.session.deviceId,
        role,
        auth_method: me.authMethod,
        settings: this.appSettings(),
        push_public_key: '',
        ice_servers: [],
        dnd: !!this.d.dnd,
      };
    }

    if (a === 'auth' && b === 'me' && c === 'dnd' && m === 'PUT') {
      if (typeof req.body.enabled !== 'boolean') throw apiError(400, '„enabled“ muss true oder false sein');
      this.d.dnd = req.body.enabled;
      this.saveSoon();
      return { dnd: this.d.dnd };
    }

    if (a === 'colors') {
      if (m === 'GET' && !b) return { ...(this.d.colors ?? {}) };
      if (m === 'PUT' && b === 'me') {
        const hue = req.body.hue;
        if (hue !== null && (typeof hue !== 'number' || !Number.isInteger(hue) || hue < 0 || hue > 359)) {
          throw apiError(400, '„hue“ muss eine ganze Zahl von 0 bis 359 oder null sein');
        }
        const colors = { ...(this.d.colors ?? {}) };
        if (hue === null) delete colors[ME];
        else colors[ME] = hue;
        this.d.colors = colors;
        this.saveSoon();
        return { hue };
      }
    }

    if (a === 'rooms') {
      if (m === 'POST' && !b) return { room_id: this.apiCreateRoom(req.body, role).id };
      if (m === 'DELETE' && b) {
        const room = this.room(b);
        if (role !== 'admin' && this.levelOf(room, ME) < 100) throw apiError(403, 'Nur Raum-Admins können den Raum löschen');
        this.deleteRoom(room);
        return { status: 'ok' };
      }
    }

    if (a === 'emoji') {
      if (m === 'GET' && !b) return (await this.emojiList()) as unknown as Json;
      if (m === 'POST' && !b) return (await this.emojiUpload(req.form, role)) as unknown as Json;
      if (m === 'DELETE' && b) {
        const e = this.d.emoji.find((x) => x.id === b);
        if (!e) throw apiError(404, 'Emoji nicht gefunden');
        if (role !== 'admin' && e.uploaded_by !== ME) throw apiError(403, 'Nur eigene Emojis können gelöscht werden');
        this.d.emoji = this.d.emoji.filter((x) => x.id !== b);
        if (e.fileId) void files.deleteFile(e.fileId);
        this.saveSoon();
        return { status: 'ok' };
      }
    }

    if (a === 'push') throw apiError(503, 'Push-Benachrichtigungen sind in der Demo nicht verfügbar');

    if (a === 'admin') {
      requireAdmin();
      if (b === 'users' && !c && m === 'GET') return this.adminUsers(req.query.get('search') ?? '');
      if (b === 'users' && !c && m === 'POST') return this.adminCreateUser(req.body);
      if (b === 'users' && c) {
        const u = this.user(c);
        if (!u) throw apiError(404, 'Benutzer nicht gefunden');
        if (d === 'role' && m === 'PUT') return this.adminSetRole(u, str(req.body.role) as Role);
        if (d === 'deactivate' && m === 'POST') return this.adminDeactivate(u);
        if (d === 'password' && m === 'POST') {
          if (u.authMethod === 'ldap') throw apiError(400, 'Passwörter von AD-Konten werden im Active Directory geändert');
          if (str(req.body.password).length < 8) throw apiError(400, 'Das Passwort muss mindestens 8 Zeichen lang sein');
          u.password = str(req.body.password);
          this.saveSoon();
          return { status: 'ok' };
        }
      }
      if (b === 'settings' && m === 'GET') return this.adminSettings();
      if (b === 'settings' && m === 'PUT') return this.adminSaveSettings(req.body);
      if (b === 'ldap' && c === 'test') {
        const server = this.d.settings.ldap.server;
        if (!server) return { ok: false, message: 'Es ist kein Server eingetragen.' };
        return {
          ok: true,
          message: `Simuliert: In der Demo gibt es keinen Verzeichnisdienst. Im echten Betrieb prüft dieser Test die Verbindung zu ${server} und die Anmeldung des Dienstkontos.`,
        };
      }
    }
    throw apiError(404, 'Nicht gefunden');
  }

  private apiCreateRoom(body: Json, role: Role): RoomRec {
    const name = str(body.name).trim().slice(0, 120);
    const topic = str(body.topic).trim().slice(0, 500);
    const isPublic = body.visibility === 'public';
    const voice = body.type === 'voice';
    const encrypted = body.encrypted === true;
    const retention = Number(body.retention_days ?? 0);
    if (!name) throw apiError(400, 'Bitte einen Namen angeben');
    if (!Number.isInteger(retention) || retention < 0 || retention > 365) {
      throw apiError(400, 'Die Aufbewahrung muss zwischen 1 und 365 Tagen liegen (0 = unbegrenzt)');
    }
    if (role === 'user' && !this.d.settings.allow_room_creation) {
      throw apiError(403, 'Das Anlegen von Räumen ist für Benutzer abgeschaltet – bitte an einen Administrator wenden');
    }
    const initialState: CreateRoomOptions['initialState'] = [];
    if (voice) initialState.push({ type: VOICE_MARKER, content: { type: 'voice' } });
    if (encrypted) initialState.push({ type: 'm.room.encryption', content: { algorithm: MEGOLM } });
    if (retention) initialState.push({ type: 'm.room.retention', content: { max_lifetime: retention * 86_400_000 } });
    return this.createRoom(ME, {
      preset: isPublic ? 'public_chat' : 'private_chat',
      name,
      topic: topic || undefined,
      publish: isPublic,
      initialState,
      powerLevels: policyPowerLevels(ME),
    });
  }

  deleteRoom(room: RoomRec) {
    for (const id of this.joined(room)) this.setMembership(room, id, 'leave', ME);
    for (const [id, ev] of Object.entries(room.state['m.room.member'] ?? {})) {
      if (ev.content.membership === 'invite') this.setMembership(room, id, 'leave', ME);
    }
    room.deleted = true;
    room.published = false;
    this.changed();
  }

  private async emojiList(): Promise<CustomEmoji[]> {
    const out: CustomEmoji[] = [];
    for (const e of this.d.emoji) {
      let url = e.dataUrl ?? this.emojiUrls.get(e.id);
      if (!url && e.fileId) {
        const file = await files.getFile(e.fileId);
        if (!file) continue;
        url = URL.createObjectURL(file.blob);
        this.emojiUrls.set(e.id, url);
      }
      if (url) out.push({ id: e.id, shortcode: e.shortcode, url, animated: e.animated, uploaded_by: e.uploaded_by });
    }
    return out;
  }

  private async emojiUpload(form: FormData | null, role: Role): Promise<CustomEmoji> {
    if (role === 'user') throw apiError(403, 'Eigene Emojis können Moderatoren und Administratoren hinzufügen');
    const file = form?.get('file');
    const shortcode = str(form?.get('shortcode')).replace(/:/g, '').trim().toLowerCase();
    if (!/^[a-z0-9_+-]{2,32}$/.test(shortcode)) throw apiError(400, 'Das Kürzel darf 2 bis 32 Zeichen lang sein: a–z, 0–9, _, + und -');
    if (this.d.emoji.some((e) => e.shortcode === shortcode)) throw apiError(409, `:${shortcode}: gibt es schon`);
    if (!(file instanceof Blob)) throw apiError(400, 'Bitte ein Bild auswählen');
    if (!['image/png', 'image/gif', 'image/webp', 'image/jpeg'].includes(file.type)) throw apiError(400, 'Erlaubt sind PNG, GIF, WebP und JPEG');
    if (file.size > 1024 * 1024) throw apiError(413, 'Das Bild ist zu groß (höchstens 1 MB)');
    try {
      const bmp = await createImageBitmap(file);
      const big = bmp.width > 512 || bmp.height > 512;
      bmp.close();
      if (big) throw apiError(400, 'Das Bild darf höchstens 512 × 512 Pixel groß sein');
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw apiError(400, 'Die Datei ist kein lesbares Bild');
    }
    const id = randomId(12);
    const fileId = `emoji-${id}`;
    await files.putFile(fileId, file, `${shortcode}`);
    const rec: EmojiRec = { id, shortcode, animated: file.type === 'image/gif', uploaded_by: ME, fileId };
    this.d.emoji.push(rec);
    this.saveSoon();
    const url = URL.createObjectURL(file);
    this.emojiUrls.set(id, url);
    return { id, shortcode, url, animated: rec.animated, uploaded_by: ME };
  }

  private adminUser(u: UserRec) {
    return {
      user_id: u.id,
      displayname: u.displayname,
      avatar_url: u.avatar_url ?? '',
      deactivated: u.deactivated,
      role: this.effectiveRole(u),
      manual_role: u.manualRole,
      ldap_role: u.ldapRole,
      auth_method: u.authMethod,
      last_login: u.lastLogin ? Math.floor(u.lastLogin / 1000) : null,
      created: Math.floor(u.created / 1000),
    };
  }

  private adminUsers(search: string) {
    const term = search.trim().toLowerCase();
    const users = Object.values(this.d.users)
      .filter((u) => !term || u.displayname.toLowerCase().includes(term) || u.id.toLowerCase().includes(term))
      .sort((a, b) => Number(a.deactivated) - Number(b.deactivated) || a.displayname.localeCompare(b.displayname, 'de'))
      .map((u) => this.adminUser(u));
    return { users, next: null, total: users.length };
  }

  private adminCreateUser(body: Json) {
    const username = str(body.username).trim().toLowerCase().replace(/^@/, '').split(':')[0];
    const password = str(body.password);
    const role = str(body.role, 'user') as Role;
    if (!/^[a-z0-9._=-]{1,64}$/.test(username)) {
      throw apiError(400, 'Der Benutzername darf nur a–z, 0–9 sowie . _ = - enthalten');
    }
    if (password.length < 8) throw apiError(400, 'Das Passwort muss mindestens 8 Zeichen lang sein');
    if (!ROLES.includes(role)) throw apiError(400, 'Unbekannte Rolle');
    const id = `@${username}:${SERVER}`;
    if (this.d.users[id]) throw apiError(409, 'Dieser Benutzername ist bereits vergeben');
    this.d.users[id] = {
      id,
      displayname: str(body.display_name).trim() || username,
      password,
      manualRole: role,
      ldapRole: null,
      authMethod: 'local',
      deactivated: false,
      created: Date.now(),
      lastLogin: null,
      presence: 'offline',
      statusMsg: '',
      homeStatus: '',
      lastActive: Date.now(),
      presencePos: this.nextPos(),
    };
    this.changed();
    return { user_id: id };
  }

  private adminSetRole(u: UserRec, role: Role) {
    if (!ROLES.includes(role)) throw apiError(400, 'Unbekannte Rolle');
    const admins = Object.values(this.d.users).filter((x) => !x.deactivated && this.effectiveRole(x) === 'admin');
    const wasAdmin = this.effectiveRole(u) === 'admin';
    const stillAdmin = ROLES.indexOf(role) === 2 || u.ldapRole === 'admin';
    if (wasAdmin && !stillAdmin && admins.length <= 1) throw apiError(400, 'Es muss mindestens einen Administrator geben');
    u.manualRole = role;
    this.saveSoon();
    return { role: this.effectiveRole(u), manual_role: u.manualRole };
  }

  private adminDeactivate(u: UserRec) {
    if (u.id === ME) throw apiError(400, 'Du kannst dein eigenes Konto nicht deaktivieren');
    if (u.deactivated) return { status: 'ok' };
    u.deactivated = true;
    for (const room of Object.values(this.d.rooms)) {
      const m = this.membership(room, u.id);
      if (!room.deleted && (m === 'join' || m === 'invite')) this.setMembership(room, u.id, 'leave', u.id);
    }
    this.setPresence(u.id, 'offline', '');
    this.changed();
    return { status: 'ok' };
  }

  private adminSaveSettings(body: Json) {
    const s = this.d.settings;
    if ('allow_room_creation' in body) s.allow_room_creation = !!body.allow_room_creation;
    if ('deleted_display' in body) {
      if (body.deleted_display !== 'placeholder' && body.deleted_display !== 'hide') throw apiError(400, 'Ungültige Anzeige für gelöschte Nachrichten');
      s.deleted_display = body.deleted_display;
    }
    if ('page_size' in body) {
      const n = Number(body.page_size);
      if (!Number.isInteger(n) || n < 10 || n > 200) throw apiError(400, 'Die Seitengröße muss zwischen 10 und 200 liegen');
      s.page_size = n;
    }
    if ('ldap' in body) {
      const l = obj(body.ldap);
      for (const key of ['server', 'domain', 'base_dn', 'bind_user', 'admin_group', 'moderator_group'] as const) {
        if (key in l) s.ldap[key] = str(l[key]).trim();
      }
      if (s.ldap.server && !/^ldaps?:\/\//i.test(s.ldap.server)) throw apiError(400, 'Der Server muss mit ldap:// oder ldaps:// beginnen');
      if (str(l.bind_password)) s.ldap.bind_password = str(l.bind_password);
    }
    this.saveSoon();
    return this.adminSettings();
  }
}
