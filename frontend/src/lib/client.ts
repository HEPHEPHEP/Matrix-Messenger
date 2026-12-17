/**
 * Sitzung, Synchronisation und Navigation.
 *
 * Eine einzige Long-Polling-Schleife (/sync) hält Räume, Zeitleisten, Lesebestätigungen, Tippen,
 * Anwesenheit und Einladungen aktuell. Fehler führen zu einem erneuten Versuch mit wachsender Pause.
 */
import {
  type AccountPrefs,
  DEFAULT_ACCOUNT_PREFS,
  type Session,
  type StoreState,
  getState,
  initialState,
  setState,
  toast,
} from '../store';
import { afterSync, decryptEvents, onLateDecryption, prepareSync, startCrypto, stopCrypto } from './crypto';
import { ApiError, api, mx, setAccessToken, setUnauthorizedHandler } from './http';
import { clearMediaCache } from './media';
import { playChime, refreshPushRegistration, showDesktopNotification, IS_DEMO, disablePush, pushActive } from './notify';
import { stripMarkdown } from './markdown';
import {
  AUTO_JOIN_FLAG,
  type RoomData,
  applyState,
  memberName,
  newRoom,
  receiptsActive,
  roomName,
} from './room';
import { isPollStart, parsePoll, POLL_START_TYPES } from './polls';
import { mentionsUser, mutedRooms } from './pushrules';
import { acquireTabLock, onTabLockLost, releaseTabLock } from './tablock';
import * as T from './timeline';
import type { Json, MatrixEvent, PresenceState, SyncResponse, ToDeviceEvent } from './types';

const SESSION_KEY = 'mm.session';
const STATUS_KEY = 'mm.status';
/** „Nicht stören“ nach MSC3026; Synapse kennt den Zustand mit „experimental_features: msc3026_enabled“. */
export const BUSY_PRESENCE = 'org.matrix.msc3026.busy';
/** Account-Daten mit dem gewählten Status: So gilt er auf allen Geräten des Kontos. */
export const STATUS_EVENT = 'de.pliete.status';
/** Account-Daten mit den Konto-Einstellungen (z. B. Lesebestätigungen in Direktnachrichten). */
export const SETTINGS_EVENT = 'de.pliete.settings';
const ACCOUNT_PREFS_KEY = 'mm.accountPrefs';

/* ── Hilfen zum Ändern des Zustands ─────────────────────────────────────── */

export function updateTimeline(roomId: string, fn: (tl: T.Timeline) => T.Timeline) {
  setState((s) => ({ timelines: { ...s.timelines, [roomId]: fn(s.timelines[roomId] ?? T.emptyTimeline()) } }));
}

export function updateRoom(roomId: string, fn: (room: RoomData) => RoomData) {
  setState((s) => (s.rooms[roomId] ? { rooms: { ...s.rooms, [roomId]: fn(s.rooms[roomId]) } } : {}));
}

export function removeRoomLocally(roomId: string) {
  setState((s) => {
    const rooms = { ...s.rooms };
    const timelines = { ...s.timelines };
    delete rooms[roomId];
    delete timelines[roomId];
    return { rooms, timelines };
  });
  if (getState().currentRoomId === roomId) navigate(null);
}

export const myUserId = () => getState().session?.userId ?? '';

/* ── Navigation (Hash-Routing: #/room/<id>) ─────────────────────────────── */

function routeRoom(): string | null {
  const m = /^#\/room\/(.+)$/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
}

export function navigate(roomId: string | null) {
  const hash = roomId ? `#/room/${encodeURIComponent(roomId)}` : '#/';
  if (location.hash !== hash) location.hash = hash;
  else applyRoute();
}

function applyRoute() {
  const roomId = routeRoom();
  if (roomId === getState().currentRoomId) return;
  // Als gelesen markiert wird erst in der Raumansicht, damit sie die Markierung „Neue Nachrichten“ noch setzen kann
  setState({ currentRoomId: roomId });
}

window.addEventListener('hashchange', applyRoute);

/** Beim Öffnen eines Raums: genug Verlauf laden und als gelesen markieren. */
export function onRoomOpened(roomId: string) {
  const tl = getState().timelines[roomId];
  if (tl && !tl.atStart && tl.events.length < 25) void loadOlder(roomId);
  markRead(roomId);
}

/* ── Sitzung ────────────────────────────────────────────────────────────── */

export function savedSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    const s = raw ? (JSON.parse(raw) as Session) : null;
    return s?.accessToken && s.userId ? s : null;
  } catch {
    return null;
  }
}

export async function login(username: string, password: string) {
  const res = await api.login(username, password);
  const session: Session = { userId: res.user_id, accessToken: res.access_token, deviceId: res.device_id };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  await startSession(session);
}

const tabLockName = (session: Session) => `mm-session::${session.userId}::${session.deviceId}`;

export async function startSession(session: Session) {
  // Nur ein Tab je Sitzung: Zwei Tabs würden die Schlüssel der Verschlüsselung gegenseitig überschreiben
  if (!(await acquireTabLock(tabLockName(session)))) {
    setState({ session, tabBlocked: true, connection: 'online' });
    return;
  }
  setAccessToken(session.accessToken);
  setUnauthorizedHandler(() => void logout(true));
  let status: StoreState['status'] = { presence: 'online', message: '' };
  try {
    status = { ...status, ...(JSON.parse(localStorage.getItem(STATUS_KEY) ?? '{}') as Partial<StoreState['status']>) };
  } catch {
    /* ignorieren */
  }
  // Konto-Einstellungen vom letzten Mal, bis der erste Sync die gespeicherten liefert
  const accountPrefs = cachedAccountPrefs(session.userId);
  setState({ session, status, accountPrefs, connection: 'connecting', currentRoomId: routeRoom(), tabBlocked: false });
  // Verschlüsselung lädt parallel; die erste Synchronisation wartet auf sie
  if (session.deviceId) {
    void startCrypto(session.userId, session.deviceId).then((result) => {
      if (result !== 'store-lost' || getState().session !== session) return;
      toast('Die Schlüssel dieses Geräts fehlen (Browserdaten gelöscht?). Bitte melde dich neu an.', 'error', 10_000);
      void logout();
    });
  }
  const me = await api.me();
  setState({ me });
  // „Nicht stören“ gilt für alle Geräte: maßgeblich ist, was das Backend dazu gespeichert hat
  if (typeof me.dnd === 'boolean' && me.dnd !== (status.presence === 'busy')) {
    status = { ...status, presence: me.dnd ? 'busy' : 'online' };
    setState({ status });
    localStorage.setItem(STATUS_KEY, JSON.stringify(status));
  }
  if (status.presence === 'busy') void publishPresence(status);
  void loadEmoji();
  void loadColors();
  void loadOwnProfile();
  mx.mediaConfig()
    .then((c) => setState({ uploadLimit: c['m.upload.size'] ?? null }))
    .catch(() => undefined);
  if (me.push_public_key) void refreshPushRegistration(me.push_public_key);
  startSync();
}

let loggingOut = false;
export async function logout(expired = false) {
  if (loggingOut) return;
  loggingOut = true;
  try {
    stopSync();
    for (const fn of logoutHooks) await Promise.resolve(fn()).catch(() => undefined);
    if (!expired) {
      if (await pushActive()) await disablePush();
      await mx.logout().catch(() => undefined);
    }
    // Das Gerät gibt es danach nicht mehr: seine Schlüssel werden gelöscht
    await stopCrypto(true);
    releaseTabLock();
    localStorage.removeItem(SESSION_KEY);
    setAccessToken(null);
    clearMediaCache();
    setState({ ...initialState(), prefs: getState().prefs, connection: 'online' });
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    if (expired) toast('Die Sitzung ist abgelaufen – bitte neu anmelden', 'error', 8000);
  } finally {
    loggingOut = false;
  }
}

const logoutHooks: (() => unknown)[] = [];
export function onLogout(fn: () => unknown) {
  logoutHooks.push(fn);
}

/** Ein anderer Tab hat die Sitzung übernommen: hier alles anhalten. */
onTabLockLost(() => {
  stopSync();
  for (const fn of logoutHooks) void Promise.resolve(fn()).catch(() => undefined);
  void stopCrypto(false);
  setState({ tabBlocked: true });
});

/** Nachträglich entschlüsselte Events (Schlüssel kam später) in die Zeitleiste übernehmen. */
onLateDecryption((roomId, ev) => {
  setState((s) => (s.timelines[roomId] ? { timelines: { ...s.timelines, [roomId]: T.applyDecrypted(s.timelines[roomId], ev) } } : {}));
});

/** Selbst gewählte Namensfarben aller Benutzer; wird während der Synchronisierung alle paar Minuten erneuert. */
let colorsLoadedAt = 0;
const COLOR_REFRESH_MS = 3 * 60_000;

export async function loadColors() {
  colorsLoadedAt = Date.now();
  try {
    setState({ colors: await api.colors.list() });
  } catch {
    /* Farben sind optional – ohne sie gilt die berechnete Farbe */
  }
}

/** Eigene Namensfarbe setzen (null: wieder automatisch). */
export async function setMyColor(hue: number | null) {
  const res = await api.colors.setMine(hue);
  const me = myUserId();
  setState((s) => {
    const colors = { ...s.colors };
    if (res.hue === null) delete colors[me];
    else colors[me] = res.hue;
    return { colors };
  });
}

export async function loadEmoji() {
  try {
    const emoji = await api.emoji.list();
    setState({ emoji, emojiMap: new Map(emoji.map((e) => [e.shortcode.toLowerCase(), e])) });
  } catch {
    /* Emojis sind optional */
  }
}

export async function loadOwnProfile() {
  const userId = myUserId();
  try {
    const p = await mx.getProfile(userId);
    setState({ profile: { displayName: p.displayname || userId, avatar: p.avatar_url || undefined } });
  } catch {
    setState({ profile: { displayName: userId } });
  }
}

/* ── Konto-Einstellungen ────────────────────────────────────────────────── */

/** Zuletzt gespeicherter Inhalt der Account-Daten: Felder, die diese Fassung nicht kennt, bleiben erhalten. */
let settingsContent: Json = {};

function parseAccountPrefs(content: Json): AccountPrefs {
  return { dmReceipts: content.dm_receipts !== false };
}

function cachedAccountPrefs(userId: string): AccountPrefs {
  try {
    const cached = JSON.parse(localStorage.getItem(ACCOUNT_PREFS_KEY) ?? '{}') as Json;
    if (cached.user === userId && cached.content && typeof cached.content === 'object') {
      settingsContent = cached.content as Json;
      return parseAccountPrefs(settingsContent);
    }
  } catch {
    /* ignorieren */
  }
  settingsContent = {};
  return DEFAULT_ACCOUNT_PREFS;
}

function rememberSettings(userId: string, content: Json) {
  settingsContent = content;
  try {
    localStorage.setItem(ACCOUNT_PREFS_KEY, JSON.stringify({ user: userId, content }));
  } catch {
    /* privater Modus */
  }
}

/** Konto-Einstellungen ändern: Sie gelten sofort und kommen über die Account-Daten auf die anderen Geräte. */
export async function setAccountPrefs(patch: Partial<AccountPrefs>) {
  const me = myUserId();
  const before = getState().accountPrefs;
  const next = { ...before, ...patch };
  setState({ accountPrefs: next });
  const content: Json = { ...settingsContent, dm_receipts: next.dmReceipts };
  try {
    await mx.setAccountData(me, SETTINGS_EVENT, content);
    rememberSettings(me, content);
  } catch (err) {
    setState({ accountPrefs: before });
    throw err;
  }
}

export function setStatus(status: StoreState['status']) {
  ownStatusChangedAt = Date.now();
  const wasBusy = getState().status.presence === 'busy';
  setState({ status });
  localStorage.setItem(STATUS_KEY, JSON.stringify(status));
  void publishPresence(status);
  void mx.setAccountData(myUserId(), STATUS_EVENT, status).catch(() => undefined);
  const busy = status.presence === 'busy';
  if (busy !== wasBusy) {
    void api.setDnd(busy).catch(() => toast('„Nicht stören“ konnte nicht für Push-Benachrichtigungen übernommen werden', 'error'));
  }
  restartSync();
}

async function publishPresence(status: StoreState['status']) {
  const me = myUserId();
  if (status.presence !== 'busy') {
    await mx.setPresence(me, status.presence, status.message).catch(() => undefined);
    return;
  }
  try {
    await mx.setPresence(me, BUSY_PRESENCE, status.message);
  } catch (err) {
    // Synapse ohne MSC3026 lehnt den Zustand ab: dann für andere „online“, Benachrichtigungen bleiben trotzdem aus
    if (err instanceof ApiError && err.status === 400) await mx.setPresence(me, 'online', status.message).catch(() => undefined);
  }
}

/** Für /sync: „Nicht stören“ überschreibt Synapse beim Synchronisieren nicht, daher dort „online“. */
const syncPresence = (p: PresenceState) => (p === 'busy' ? 'online' : p);

function parsePresence(value: unknown): PresenceState {
  if (value === BUSY_PRESENCE || value === 'busy') return 'busy';
  return value === 'online' || value === 'unavailable' ? value : 'offline';
}

/* ── Synchronisation ────────────────────────────────────────────────────── */

const SYNC_FILTER = JSON.stringify({
  room: {
    timeline: { limit: 20, lazy_load_members: false },
    state: { lazy_load_members: false },
    ephemeral: { types: ['m.typing', 'm.receipt'] },
  },
  presence: { types: ['m.presence'] },
  account_data: { types: ['m.direct', 'm.push_rules', STATUS_EVENT, SETTINGS_EVENT] },
});

let syncRunning = false;
let syncAbort: AbortController | null = null;
let nextBatch: string | undefined;
let syncGeneration = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Synapse beendet „Nicht stören“, wenn ein Gerät länger als eine Stunde nicht synchronisiert (etwa im
 * Ruhezustand); danach meldet die nächste Synchronisierung „online“. Solange der Status gilt, wird er
 * deshalb regelmäßig erneuert.
 */
let busyTimer: ReturnType<typeof setInterval> | undefined;
function startBusyRefresh() {
  clearInterval(busyTimer);
  busyTimer = setInterval(() => {
    const { session, status } = getState();
    if (session && status.presence === 'busy') void publishPresence(status);
  }, 20 * 60_000);
}

const PRESENCE_STATES: readonly PresenceState[] = ['online', 'busy', 'unavailable', 'offline'];

/**
 * Status übernehmen, den ein anderes Gerät in den Account-Daten gespeichert hat. Kurz nach einer Änderung auf
 * diesem Gerät kann eine Meldung noch die ältere Fassung enthalten: Dann wird nach Ablauf der Frist gezielt
 * nachgesehen, was gespeichert ist.
 */
let ownStatusChangedAt = 0;
let statusRecheck: ReturnType<typeof setTimeout> | undefined;
function adoptStatus(content: unknown) {
  const wait = ownStatusChangedAt + 10_000 - Date.now();
  if (wait > 0) {
    clearTimeout(statusRecheck);
    statusRecheck = setTimeout(() => {
      if (getState().session) mx.getAccountData(myUserId(), STATUS_EVENT).then(adoptStatus, () => undefined);
    }, wait + 500);
    return;
  }
  if (!content || typeof content !== 'object') return;
  const { presence, message } = content as { presence?: unknown; message?: unknown };
  if (!PRESENCE_STATES.includes(presence as PresenceState)) return;
  const status = { presence: presence as PresenceState, message: typeof message === 'string' ? message.slice(0, 200) : '' };
  const cur = getState().status;
  if (status.presence === cur.presence && status.message === cur.message) return;
  setState({ status });
  localStorage.setItem(STATUS_KEY, JSON.stringify(status));
  // Jedes Gerät meldet seine Anwesenheit selbst; Synapse fasst sie pro Konto zusammen
  void publishPresence(status);
}

export function startSync() {
  if (syncRunning) return;
  syncRunning = true;
  startBusyRefresh();
  nextBatch = undefined;
  const generation = ++syncGeneration;
  void syncLoop(generation);
}

export function stopSync() {
  clearInterval(busyTimer);
  clearTimeout(statusRecheck);
  syncRunning = false;
  syncGeneration += 1;
  syncAbort?.abort();
}

/** Laufende Long-Poll-Anfrage abbrechen, damit z. B. ein neuer Anwesenheitsstatus sofort gilt. */
export function restartSync() {
  syncAbort?.abort();
}

async function syncLoop(generation: number) {
  let backoff = 1000;
  while (syncRunning && generation === syncGeneration) {
    syncAbort = new AbortController();
    try {
      const res = await mx.sync(
        {
          since: nextBatch,
          timeout: nextBatch ? 30_000 : 0,
          filter: SYNC_FILTER,
          setPresence: syncPresence(getState().status.presence),
        },
        syncAbort.signal,
      );
      if (!syncRunning || generation !== syncGeneration) return;
      await prepareSync(res);
      if (!syncRunning || generation !== syncGeneration) return;
      processSync(res, !nextBatch);
      nextBatch = res.next_batch;
      backoff = 1000;
      if (getState().connection !== 'online') setState({ connection: 'online' });
      if (!getState().me) {
        api.me().then((me) => setState({ me })).catch(() => undefined);
        void loadEmoji();
      }
      if (Date.now() - colorsLoadedAt > COLOR_REFRESH_MS) void loadColors();
    } catch (err) {
      if (!syncRunning || generation !== syncGeneration) return;
      if ((err as Error).name === 'AbortError') continue;
      if (err instanceof ApiError && err.status === 401) return;
      console.warn('Synchronisation fehlgeschlagen', err);
      setState({ connection: 'offline' });
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
}

/* ── To-Device-Nachrichten (Signalisierung für Sprachkanäle) ────────────── */

type ToDeviceHandler = (ev: ToDeviceEvent) => void;
const toDeviceHandlers = new Set<ToDeviceHandler>();
export function onToDevice(fn: ToDeviceHandler) {
  toDeviceHandlers.add(fn);
  return () => toDeviceHandlers.delete(fn);
}

type SyncListener = (res: SyncResponse) => void;
const syncListeners = new Set<SyncListener>();
export function onSync(fn: SyncListener) {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

/* ── Verarbeitung einer Sync-Antwort ────────────────────────────────────── */

const ACTIVITY_TYPES = new Set(['m.room.message', 'm.room.encrypted', 'm.sticker', 'm.room.create', ...POLL_START_TYPES]);
/** Nachrichten zählen als Aktivität, außerdem der eigene Beitritt (neue Räume erscheinen oben). */
const isActivity = (ev: MatrixEvent, me: string) =>
  (ACTIVITY_TYPES.has(ev.type) && !T.isEdit(ev) && !T.isHiddenEncrypted(ev)) ||
  (ev.type === 'm.room.member' &&
    ev.state_key === me &&
    ev.content.membership === 'join' &&
    (ev.unsigned?.prev_content as Json | undefined)?.membership !== 'join');

/** Öffentliche Lesebestätigungen aller und die eigene private (die nur das eigene Konto erhält). */
const RECEIPT_TYPES = ['m.read', 'm.read.private'] as const;

function mergeReceipts(cur: RoomData['receipts'], content: Json): RoomData['receipts'] {
  let next = cur;
  for (const [eventId, types] of Object.entries(content)) {
    for (const type of RECEIPT_TYPES) {
      const read = (types as Json)?.[type] as Record<string, { ts?: number; thread_id?: string }> | undefined;
      if (!read) continue;
      for (const [userId, r] of Object.entries(read)) {
        if (r.thread_id && r.thread_id !== 'main') continue;
        const ts = r.ts ?? 0;
        if (!next[userId] || next[userId].ts <= ts) {
          if (next === cur) next = { ...cur };
          next[userId] = { eventId, ts };
        }
      }
    }
  }
  return next;
}

/** Events nach dem gelesenen (alle, wenn es nicht darunter ist). */
function eventsAfter(events: MatrixEvent[], eventId: string | undefined) {
  const i = eventId ? events.findIndex((e) => e.event_id === eventId) : -1;
  return i >= 0 ? events.slice(i + 1) : events;
}

function directSet(map: Record<string, string[]>): Set<string> {
  const out = new Set<string>();
  for (const ids of Object.values(map)) if (Array.isArray(ids)) ids.forEach((id) => out.add(id));
  return out;
}

export function processSync(res: SyncResponse, initial: boolean) {
  const s = getState();
  const me = s.session?.userId ?? '';
  let { rooms, timelines, directMap, presence, muted, accountPrefs } = s;
  rooms = { ...rooms };
  timelines = { ...timelines };
  const incoming: { roomId: string; ev: MatrixEvent }[] = [];
  const autoJoin: string[] = [];
  const newInvites: string[] = [];
  const removed: { roomId: string; reason?: string; name: string }[] = [];

  for (const ev of res.account_data?.events ?? []) {
    if (ev.type === 'm.direct' && ev.content && typeof ev.content === 'object') directMap = ev.content as Record<string, string[]>;
    if (ev.type === 'm.push_rules') muted = mutedRooms(ev.content);
    if (ev.type === STATUS_EVENT) adoptStatus(ev.content);
    if (ev.type === SETTINGS_EVENT && ev.content && typeof ev.content === 'object') {
      rememberSettings(me, ev.content);
      accountPrefs = parseAccountPrefs(ev.content);
    }
  }

  for (const [roomId, jr] of Object.entries(res.rooms?.join ?? {})) {
    const prev = rooms[roomId];
    const room: RoomData = prev ? { ...prev, membership: 'join', invite: undefined } : newRoom(roomId);
    if (prev?.membership === 'invite') room.state = {};
    const tlEvents = jr.timeline?.events ?? [];
    room.state = applyState(room.state, [
      ...(jr.state?.events ?? []),
      ...tlEvents.filter((e) => e.state_key !== undefined),
    ]);
    if (jr.summary) {
      if (jr.summary['m.heroes']) room.heroes = jr.summary['m.heroes'];
      if (jr.summary['m.joined_member_count'] !== undefined) room.joinedCount = jr.summary['m.joined_member_count'];
      if (jr.summary['m.invited_member_count'] !== undefined) room.invitedCount = jr.summary['m.invited_member_count'];
    }
    for (const ev of jr.ephemeral?.events ?? []) {
      if (ev.type === 'm.typing') {
        const ids = Array.isArray(ev.content.user_ids) ? (ev.content.user_ids as string[]) : [];
        room.typing = ids.filter((id) => id !== me);
      } else if (ev.type === 'm.receipt') {
        room.receipts = mergeReceipts(room.receipts, ev.content);
      }
    }
    for (const ev of jr.account_data?.events ?? []) {
      if (ev.type === 'm.fully_read' && typeof ev.content.event_id === 'string') room.fullyRead = ev.content.event_id;
    }
    if (jr.unread_notifications) {
      room.unread = jr.unread_notifications.notification_count ?? 0;
      room.highlight = jr.unread_notifications.highlight_count ?? 0;
      // In verschlüsselten Räumen sieht der Server keine Erwähnungen: hier selbst zählen
      if (room.state['m.room.encryption']?.[''] && room.unread > 0) {
        const fresh = initial ? eventsAfter(tlEvents, room.receipts[me]?.eventId) : tlEvents;
        const mentions = fresh.filter(
          (ev) => ev.sender !== me && ev.type === 'm.room.message' && !T.isEdit(ev) && mentionsUser(ev.content, me, s.profile.displayName),
        ).length;
        room.highlight = Math.min(room.unread, (initial ? 0 : (prev?.highlight ?? 0)) + mentions);
      }
    }
    if (tlEvents.length || jr.timeline?.limited || !timelines[roomId]) {
      timelines[roomId] = T.appendLive(
        timelines[roomId] ?? T.emptyTimeline(),
        tlEvents,
        !!jr.timeline?.limited,
        jr.timeline?.prev_batch,
      );
    }
    for (let i = tlEvents.length - 1; i >= 0; i--) {
      if (isActivity(tlEvents[i], me)) {
        room.lastTs = Math.max(room.lastTs, tlEvents[i].origin_server_ts);
        break;
      }
    }
    if (!room.lastTs) room.lastTs = tlEvents[tlEvents.length - 1]?.origin_server_ts ?? 0;
    // Eigene Echos zählen nicht als ungelesen; die Leseposition folgt dem eigenen letzten Event
    const ownLast = [...tlEvents].reverse().find((e) => e.sender === me);
    if (ownLast && tlEvents[tlEvents.length - 1] === ownLast) {
      room.receipts = { ...room.receipts, [me]: { eventId: ownLast.event_id, ts: ownLast.origin_server_ts } };
    }
    if (!initial) {
      for (const ev of tlEvents) {
        if (ev.sender !== me && (ev.type === 'm.room.message' || ev.type === 'm.room.encrypted' || isPollStart(ev)) && !T.isEdit(ev) && !T.isHiddenEncrypted(ev)) {
          incoming.push({ roomId, ev });
        }
      }
    }
    rooms[roomId] = room;
  }

  for (const [roomId, ir] of Object.entries(res.rooms?.invite ?? {})) {
    const events = ir.invite_state?.events ?? [];
    const own = events.find((e) => e.type === 'm.room.member' && e.state_key === me);
    const prev = rooms[roomId];
    const room: RoomData = {
      ...(prev ?? newRoom(roomId, 'invite')),
      membership: 'invite',
      state: applyState({}, events),
      invite: {
        sender: own?.sender ?? '',
        autoJoin: !!own?.content?.[AUTO_JOIN_FLAG],
        isDirect: !!own?.content?.is_direct,
      },
    };
    if (!prev) room.lastTs = Date.now();
    rooms[roomId] = room;
    if (room.invite!.autoJoin || room.invite!.isDirect) autoJoin.push(roomId);
    else if (!prev && !initial) newInvites.push(roomId);
  }

  for (const [roomId, lr] of Object.entries(res.rooms?.leave ?? {})) {
    const prev = rooms[roomId];
    if (!prev) continue;
    const ownLeave = [...(lr.timeline?.events ?? []), ...(lr.state?.events ?? [])]
      .reverse()
      .find((e) => e.type === 'm.room.member' && e.state_key === me);
    let reason: string | undefined;
    if (ownLeave && ownLeave.sender !== me) {
      reason = ownLeave.content.membership === 'ban' ? 'gesperrt' : 'entfernt';
    }
    removed.push({ roomId, reason, name: roomName(prev, me, directSet(directMap)) });
    delete rooms[roomId];
    delete timelines[roomId];
  }

  if (res.presence?.events?.length) {
    presence = { ...presence };
    for (const ev of res.presence.events) {
      const c = ev.content;
      presence[ev.sender] = {
        presence: parsePresence(c.presence),
        statusMsg: typeof c.status_msg === 'string' ? c.status_msg : undefined,
        lastActiveAgo: typeof c.last_active_ago === 'number' ? c.last_active_ago : undefined,
        currentlyActive: !!c.currently_active,
        receivedAt: Date.now(),
      };
    }
  }

  const direct = directMap === s.directMap ? s.direct : directSet(directMap);
  setState({ rooms, timelines, directMap, direct, presence, muted, accountPrefs, initialSyncDone: true });
  afterSync(rooms);

  for (const ev of res.to_device?.events ?? []) toDeviceHandlers.forEach((fn) => fn(ev));
  syncListeners.forEach((fn) => fn(res));

  for (const roomId of autoJoin) void acceptInvite(roomId, true);
  for (const { roomId, reason, name } of removed) {
    if (reason) toast(`Du wurdest aus „${name}“ ${reason}.`, 'info', 7000);
    if (getState().currentRoomId === roomId) navigate(null);
  }
  if (!initial) {
    for (const roomId of newInvites) {
      const room = getState().rooms[roomId];
      const inviter = room?.invite?.sender ?? '';
      notifyIncoming(roomId, `${memberName(room, inviter)} hat dich eingeladen`, roomName(room, me, direct));
    }
    for (const { roomId, ev } of incoming) notifyMessage(roomId, ev);
  }
}

/* ── Einladungen ────────────────────────────────────────────────────────── */

export async function acceptInvite(roomId: string, automatic = false) {
  const room = getState().rooms[roomId];
  try {
    await mx.join(roomId);
    if (room?.invite?.isDirect && room.invite.sender) await addDirectRoom(room.invite.sender, roomId);
    if (!automatic) navigate(roomId);
  } catch (err) {
    if (!automatic) throw err;
    console.warn('Automatisches Beitreten fehlgeschlagen', err);
  }
}

export async function addDirectRoom(userId: string, roomId: string) {
  const current = getState().directMap;
  if (current[userId]?.includes(roomId)) return;
  const next = { ...current, [userId]: [...(current[userId] ?? []), roomId] };
  setState({ directMap: next, direct: directSet(next) });
  await mx.setAccountData(myUserId(), 'm.direct', next);
}

/* ── Benachrichtigungen ─────────────────────────────────────────────────── */

function messagePreview(ev: MatrixEvent): string {
  if (ev.type === 'm.room.encrypted') return 'Verschlüsselte Nachricht';
  const c = ev.content;
  const poll = isPollStart(ev) ? parsePoll(c) : null;
  if (poll) return `hat eine Umfrage gestartet: ${poll.question}`;
  switch (c.msgtype) {
    case 'm.image':
      return 'hat ein Bild gesendet';
    case 'm.video':
      return 'hat ein Video gesendet';
    case 'm.audio':
      return 'hat eine Audiodatei gesendet';
    case 'm.file':
      return `hat eine Datei gesendet: ${String(c.filename ?? c.body ?? '')}`;
    default:
      return stripMarkdown(String(c.body ?? '')).slice(0, 160);
  }
}

function notifyMessage(roomId: string, ev: MatrixEvent) {
  const s = getState();
  const room = s.rooms[roomId];
  if (!room || T.isRedacted(ev)) return;
  const me = s.session?.userId ?? '';
  const sender = memberName(room, ev.sender);
  const name = roomName(room, me, s.direct);
  const isDm = s.direct.has(roomId);
  const text = messagePreview(ev);
  const body = isDm ? text : `${sender}: ${text}`;
  const mention = mentionsUser(ev.content ?? {}, me, s.profile.displayName);
  notifyIncoming(roomId, body, isDm ? sender : name, mention);
}

function notifyIncoming(roomId: string, body: string, title: string, mention = false) {
  const s = getState();
  // „Nicht stören“: keine Töne und keine Benachrichtigungen; stumme Räume melden sich nur bei Erwähnungen
  if (s.status.presence === 'busy') return;
  if (s.muted.has(roomId) && !mention) return;
  const visible = document.visibilityState === 'visible' && document.hasFocus();
  if (visible && s.currentRoomId === roomId) return;
  if (s.prefs.sound) playChime();
  if (!s.prefs.notifications) return;
  // Ist Web-Push aktiv, zeigt der Service Worker die Benachrichtigung bei verborgenem Tab
  if (!IS_DEMO && document.visibilityState === 'hidden' && pushRegistered) return;
  if (visible) return;
  showDesktopNotification(title, body, roomId, () => navigate(roomId));
}

let pushRegistered = false;
export function setPushRegistered(v: boolean) {
  pushRegistered = v;
}
void pushActive().then(setPushRegistered).catch(() => undefined);

/* ── Lesebestätigungen ──────────────────────────────────────────────────── */

const lastReadSent: Record<string, string> = {};

/**
 * Letztes echtes Event der Zeitleiste als gelesen melden (nur bei sichtbarem Fenster). Sind Lesebestätigungen im
 * Raum abgeschaltet, geht sie als private Bestätigung raus: Ungelesen-Zähler stimmen, andere sehen nichts.
 */
export function markRead(roomId: string) {
  if (document.visibilityState !== 'visible') return;
  const s = getState();
  const tl = s.timelines[roomId];
  const room = s.rooms[roomId];
  if (!tl || !room || room.membership !== 'join') return;
  const last = [...tl.events].reverse().find((e) => !e.local && !e.event_id.startsWith('~'));
  if (!last) return;
  const me = s.session?.userId ?? '';
  // Nur zählen, was dieses Gerät wirklich gesendet hat: receipts[me] wird beim Sync auch lokal
  // auf das eigene letzte Event gesetzt (z. B. den eigenen Beitritt), ohne dass der Server davon weiß.
  const already = lastReadSent[roomId] === last.event_id;
  if (already && room.unread === 0 && room.highlight === 0) return;
  lastReadSent[roomId] = last.event_id;
  updateRoom(roomId, (r) => ({
    ...r,
    unread: 0,
    highlight: 0,
    fullyRead: last.event_id,
    receipts: { ...r.receipts, [me]: { eventId: last.event_id, ts: Date.now() } },
  }));
  const visible = receiptsActive(room, s.direct, s.accountPrefs.dmReceipts);
  if (!already) mx.readMarkers(roomId, last.event_id, visible).catch(() => delete lastReadSent[roomId]);
}

/* ── Verlauf nachladen ──────────────────────────────────────────────────── */

export async function loadOlder(roomId: string) {
  const s = getState();
  const tl = s.timelines[roomId];
  if (!tl || tl.atStart || s.loadingHistory[roomId]) return;
  setState((st) => ({ loadingHistory: { ...st.loadingHistory, [roomId]: true } }));
  try {
    const res = await mx.messages(roomId, tl.start ?? undefined, s.me?.settings.page_size ?? 40);
    const chunk = await decryptEvents(roomId, res.chunk ?? []);
    updateTimeline(roomId, (cur) => T.prependHistory(cur, chunk, res.end));
  } catch (err) {
    console.warn('Verlauf konnte nicht geladen werden', err);
  } finally {
    setState((st) => ({ loadingHistory: { ...st.loadingHistory, [roomId]: false } }));
  }
}

/* ── Anmeldung wiederherstellen (beim Seitenstart) ──────────────────────── */

export async function resumeSession(): Promise<boolean> {
  const session = savedSession();
  if (!session) return false;
  try {
    await startSession(session);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      localStorage.removeItem(SESSION_KEY);
      setState({ session: null });
      return false;
    }
    // Server nicht erreichbar: Sitzung behalten, Synchronisation versucht es weiter
    setState({ connection: 'offline' });
    startSync();
    return true;
  }
}
