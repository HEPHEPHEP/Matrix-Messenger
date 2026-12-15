/** Raumzustand und abgeleitete Werte (Name, Mitglieder, Rechte, Sprachkanal). */
import type { Json, MatrixEvent, PowerLevels, StrippedState } from './types';

export const VOICE_MARKER = 'io.matrix.room.type';
export const CALL_MEMBER = 'de.pliete.call.member';
export const AUTO_JOIN_FLAG = 'de.pliete.auto_join';

export type StateEvent = MatrixEvent | StrippedState;

export interface RoomData {
  id: string;
  membership: 'join' | 'invite';
  state: Record<string, Record<string, StateEvent>>;
  unread: number;
  highlight: number;
  lastTs: number;
  typing: string[];
  receipts: Record<string, { eventId: string; ts: number }>;
  fullyRead?: string;
  heroes?: string[];
  joinedCount?: number;
  invitedCount?: number;
  invite?: { sender: string; autoJoin: boolean; isDirect: boolean };
}

export const newRoom = (id: string, membership: RoomData['membership'] = 'join'): RoomData => ({
  id,
  membership,
  state: {},
  unread: 0,
  highlight: 0,
  lastTs: 0,
  typing: [],
  receipts: {},
});

export function applyState(state: RoomData['state'], events: StateEvent[]): RoomData['state'] {
  if (!events.length) return state;
  const next = { ...state };
  const touched = new Set<string>();
  for (const ev of events) {
    if (ev.state_key === undefined) continue;
    if (!touched.has(ev.type)) {
      next[ev.type] = { ...(next[ev.type] ?? {}) };
      touched.add(ev.type);
    }
    next[ev.type][ev.state_key] = ev;
  }
  return next;
}

export function stateContent<T extends Json = Json>(room: RoomData | undefined, type: string, key = ''): T | undefined {
  return room?.state[type]?.[key]?.content as T | undefined;
}

/* ── Mitglieder ─────────────────────────────────────────────────────────── */

export interface Member {
  userId: string;
  name: string;
  avatar?: string;
  membership: string;
  level: number;
}

export function memberContent(room: RoomData | undefined, userId: string) {
  return stateContent<{ membership?: string; displayname?: string; avatar_url?: string } & Json>(room, 'm.room.member', userId);
}

export function memberName(room: RoomData | undefined, userId: string): string {
  const name = memberContent(room, userId)?.displayname;
  return typeof name === 'string' && name.trim() ? name : localpart(userId);
}

export function memberAvatar(room: RoomData | undefined, userId: string): string | undefined {
  const url = memberContent(room, userId)?.avatar_url;
  return typeof url === 'string' && url.startsWith('mxc://') ? url : undefined;
}

export const localpart = (userId: string) => userId.replace(/^@/, '').split(':')[0];

export function members(room: RoomData | undefined, include: string[] = ['join', 'invite']): Member[] {
  const all = room?.state['m.room.member'] ?? {};
  const pl = powerLevels(room);
  return Object.entries(all)
    .map(([userId, ev]) => ({
      userId,
      name: memberName(room, userId),
      avatar: memberAvatar(room, userId),
      membership: String(ev.content.membership ?? 'leave'),
      level: levelOf(pl, userId),
    }))
    .filter((m) => include.includes(m.membership))
    .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, 'de'));
}

export function joinedIds(room: RoomData | undefined): string[] {
  const all = room?.state['m.room.member'] ?? {};
  return Object.keys(all).filter((id) => all[id].content.membership === 'join');
}

/* ── Name, Bild, Direktnachrichten ──────────────────────────────────────── */

export function dmPartner(room: RoomData | undefined, me: string, direct: Set<string>): string | undefined {
  if (!room || !direct.has(room.id)) return undefined;
  const all = room.state['m.room.member'] ?? {};
  const others = Object.keys(all).filter(
    (id) => id !== me && ['join', 'invite', 'leave'].includes(String(all[id].content.membership)),
  );
  const active = others.filter((id) => ['join', 'invite'].includes(String(all[id].content.membership)));
  return active[0] ?? others[0] ?? (room.invite && room.invite.sender !== me ? room.invite.sender : undefined);
}

export function isSelfChat(room: RoomData | undefined, me: string, direct: Set<string>): boolean {
  return !!room && direct.has(room.id) && !dmPartner(room, me, direct) && joinedIds(room).every((id) => id === me);
}

export function roomName(room: RoomData | undefined, me: string, direct: Set<string>): string {
  if (!room) return 'Unbekannter Raum';
  const name = stateContent(room, 'm.room.name')?.name;
  if (typeof name === 'string' && name.trim()) return name.trim();
  const partner = dmPartner(room, me, direct);
  if (partner) return memberName(room, partner);
  if (isSelfChat(room, me, direct)) return 'Notizen';
  const alias = stateContent(room, 'm.room.canonical_alias')?.alias;
  if (typeof alias === 'string' && alias) return alias;
  const heroes = (room.heroes?.length ? room.heroes : joinedIds(room)).filter((id) => id !== me);
  if (!heroes.length) return room.invite ? memberName(room, room.invite.sender) : 'Leerer Raum';
  const names = heroes.slice(0, 3).map((id) => memberName(room, id));
  const total = Math.max(heroes.length, (room.joinedCount ?? 0) + (room.invitedCount ?? 0) - 1);
  if (total > names.length) return `${names.join(', ')} und ${total - names.length} weitere`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}` : names[0];
}

export function roomAvatar(room: RoomData | undefined, me: string, direct: Set<string>): string | undefined {
  const url = stateContent(room, 'm.room.avatar')?.url;
  if (typeof url === 'string' && url.startsWith('mxc://')) return url;
  const partner = dmPartner(room, me, direct);
  return partner ? memberAvatar(room, partner) : undefined;
}

export function roomTopic(room: RoomData | undefined): string {
  const topic = stateContent(room, 'm.room.topic')?.topic;
  return typeof topic === 'string' ? topic : '';
}

export const isVoiceRoom = (room: RoomData | undefined) => stateContent(room, VOICE_MARKER)?.type === 'voice';
export const isEncrypted = (room: RoomData | undefined) => !!room?.state['m.room.encryption']?.[''];
export const joinRule = (room: RoomData | undefined) => String(stateContent(room, 'm.room.join_rules')?.join_rule ?? 'invite');

export function retentionDays(room: RoomData | undefined): number {
  const ms = stateContent(room, 'm.room.retention')?.max_lifetime;
  return typeof ms === 'number' && ms > 0 ? Math.round(ms / 86_400_000) : 0;
}

/* ── Lesebestätigungen ──────────────────────────────────────────────────── */

/** Raumeinstellung der Admins und Moderatoren: `{ enabled: false }` schaltet Lesebestätigungen für alle Mitglieder ab. */
export const RECEIPTS_STATE = 'de.pliete.receipts';

export const roomReceiptsEnabled = (room: RoomData | undefined) => stateContent(room, RECEIPTS_STATE)?.enabled !== false;

/**
 * Ob in einem Raum Lesebestätigungen gesendet (sonst nur privat) und angezeigt werden: Das legt die
 * Raumeinstellung fest, in Direktnachrichten zusätzlich die eigene Einstellung (wer keine sendet, sieht auch keine).
 */
export function receiptsActive(room: RoomData | undefined, direct: Set<string>, dmReceipts: boolean): boolean {
  return !!room && roomReceiptsEnabled(room) && (dmReceipts || !direct.has(room.id));
}

/* ── Rechte ─────────────────────────────────────────────────────────────── */

export function powerLevels(room: RoomData | undefined): PowerLevels {
  return (stateContent(room, 'm.room.power_levels') as PowerLevels | undefined) ?? {};
}

export function levelOf(pl: PowerLevels, userId: string): number {
  const v = pl.users?.[userId];
  return typeof v === 'number' ? v : pl.users_default ?? 0;
}

export type RoomAction = 'invite' | 'kick' | 'ban' | 'redact';

export function can(room: RoomData | undefined, userId: string, action: RoomAction): boolean {
  const pl = powerLevels(room);
  const need = pl[action] ?? (action === 'invite' ? 0 : 50);
  return levelOf(pl, userId) >= need;
}

export function canSendState(room: RoomData | undefined, userId: string, type: string): boolean {
  const pl = powerLevels(room);
  const need = pl.events?.[type] ?? pl.state_default ?? 50;
  return levelOf(pl, userId) >= need;
}

export function canSendMessage(room: RoomData | undefined, userId: string): boolean {
  const pl = powerLevels(room);
  const need = pl.events?.['m.room.message'] ?? pl.events_default ?? 0;
  return levelOf(pl, userId) >= need;
}

export function roleLabel(level: number): string | null {
  if (level >= 100) return 'Admin';
  if (level >= 50) return 'Moderator';
  return null;
}

/* ── Sprachkanal-Teilnahme ──────────────────────────────────────────────── */

export interface CallMember {
  userId: string;
  deviceId: string;
  sessionId: string;
  joinedTs: number;
  expiresTs: number;
  muted: boolean;
  /** Teilt gerade den Bildschirm */
  screenshare: boolean;
}

export function callMembers(room: RoomData | undefined, now = Date.now()): CallMember[] {
  const all = room?.state[CALL_MEMBER] ?? {};
  const joined = new Set(joinedIds(room));
  const out: CallMember[] = [];
  for (const [userId, ev] of Object.entries(all)) {
    const c = ev.content as Json;
    if (!joined.has(userId) || typeof c.session_id !== 'string' || typeof c.expires_ts !== 'number') continue;
    if (c.expires_ts < now) continue;
    out.push({
      userId,
      deviceId: String(c.device_id ?? ''),
      sessionId: c.session_id,
      joinedTs: Number(c.joined_ts ?? 0),
      expiresTs: c.expires_ts,
      muted: !!c.muted,
      screenshare: c.screenshare === true,
    });
  }
  return out.sort((a, b) => a.joinedTs - b.joinedTs);
}
