/**
 * Zeitleiste eines Raums als unveränderliche Datenstruktur (reine Funktionen, getestet).
 *
 * Bearbeitungen, Reaktionen und Löschungen werden als Beziehungen geführt und beim Anzeigen
 * angewendet – auch für Nachrichten, die erst später nachgeladen werden. Früher gingen
 * Bearbeitungen nach dem Neuladen verloren und fremde Änderungen kamen nie live an.
 */
import { isPollRelation } from './polls';
import type { Json, LocalEvent, MatrixEvent } from './types';

export interface ReactionGroup {
  key: string;
  senders: string[];
  /** Reaktions-Event des eigenen Benutzers (zum Zurücknehmen) */
  mine?: string;
}

interface RelationRef {
  kind: 'edit' | 'reaction' | 'poll';
  target: string;
  sender: string;
  key?: string;
  ts: number;
}

export interface Relations {
  edits: Record<string, MatrixEvent[]>;
  reactions: Record<string, Record<string, Record<string, string>>>; // Ziel → Schlüssel → Absender → Event-ID
  /** Umfrage → Stimmen und Ende (Event-ID → Event) */
  polls: Record<string, Record<string, MatrixEvent>>;
  index: Record<string, RelationRef>;
}

export interface Timeline {
  events: LocalEvent[];
  /** Token für ältere Nachrichten (null = noch keins bekannt) */
  start: string | null;
  atStart: boolean;
  relations: Relations;
}

export const emptyTimeline = (): Timeline => ({
  events: [],
  start: null,
  atStart: false,
  relations: { edits: {}, reactions: {}, polls: {}, index: {} },
});

export function relationOf(ev: MatrixEvent): { relType?: string; target?: string; key?: string } {
  const rel = ev.content?.['m.relates_to'] as Json | undefined;
  if (!rel || typeof rel !== 'object') return {};
  return {
    relType: typeof rel.rel_type === 'string' ? rel.rel_type : undefined,
    target: typeof rel.event_id === 'string' ? rel.event_id : undefined,
    key: typeof rel.key === 'string' ? rel.key : undefined,
  };
}

export const isEdit = (ev: MatrixEvent) => relationOf(ev).relType === 'm.replace' && !!relationOf(ev).target;
export const isReaction = (ev: MatrixEvent) =>
  ev.type === 'm.reaction' && relationOf(ev).relType === 'm.annotation' && !!relationOf(ev).key;
/** Beziehung, die nicht als eigene Nachricht erscheint: Bearbeitung, Reaktion, Stimme oder Ende einer Umfrage. */
const isRelationEvent = (ev: MatrixEvent) => isEdit(ev) || isReaction(ev) || isPollRelation(ev);
/** Reaktion oder Umfrage-Stimme, die (noch) verschlüsselt ist: wird nicht als Nachricht angezeigt. */
export const isHiddenEncrypted = (ev: MatrixEvent) =>
  ev.type === 'm.room.encrypted' && ['m.annotation', 'm.reference'].includes(relationOf(ev).relType ?? '');
export const redactsOf = (ev: MatrixEvent): string | undefined =>
  ev.redacts ?? (typeof ev.content?.redacts === 'string' ? ev.content.redacts : undefined);
export const isRedacted = (ev: MatrixEvent) => !!ev.unsigned?.redacted_because;

/* ── Beziehungen ────────────────────────────────────────────────────────── */

function addRelation(rel: Relations, ev: MatrixEvent): Relations {
  const { relType, target, key } = relationOf(ev);
  if (!target || isRedacted(ev)) return rel;
  // Das Server-Echo ersetzt eine optimistisch eingetragene Beziehung (~Transaktions-ID)
  const txn = ev.unsigned?.transaction_id;
  const index = { ...rel.index };
  if (txn) delete index[`~${txn}`];
  if (relType === 'm.replace') {
    const existing = (rel.edits[target] ?? []).filter(
      (e) => e.event_id !== ev.event_id && !(txn && e.event_id === `~${txn}`),
    );
    const edits = [...existing, ev].sort((a, b) => a.origin_server_ts - b.origin_server_ts);
    index[ev.event_id] = { kind: 'edit', target, sender: ev.sender, ts: ev.origin_server_ts };
    return { ...rel, edits: { ...rel.edits, [target]: edits }, index };
  }
  if (isPollRelation(ev)) {
    const byId = { ...(rel.polls[target] ?? {}) };
    if (txn) delete byId[`~${txn}`];
    byId[ev.event_id] = ev;
    index[ev.event_id] = { kind: 'poll', target, sender: ev.sender, ts: ev.origin_server_ts };
    return { ...rel, polls: { ...rel.polls, [target]: byId }, index };
  }
  if (ev.type === 'm.reaction' && relType === 'm.annotation' && key) {
    const byKey = rel.reactions[target] ?? {};
    const bySender = { ...(byKey[key] ?? {}), [ev.sender]: ev.event_id };
    index[ev.event_id] = { kind: 'reaction', target, key, sender: ev.sender, ts: ev.origin_server_ts };
    return { ...rel, reactions: { ...rel.reactions, [target]: { ...byKey, [key]: bySender } }, index };
  }
  return rel;
}

function removeRelation(rel: Relations, eventId: string): Relations {
  const ref = rel.index[eventId];
  if (!ref) return rel;
  const index = { ...rel.index };
  delete index[eventId];
  if (ref.kind === 'edit') {
    const edits = (rel.edits[ref.target] ?? []).filter((e) => e.event_id !== eventId);
    return { ...rel, index, edits: { ...rel.edits, [ref.target]: edits } };
  }
  if (ref.kind === 'poll') {
    const byId = { ...(rel.polls[ref.target] ?? {}) };
    delete byId[eventId];
    return { ...rel, index, polls: { ...rel.polls, [ref.target]: byId } };
  }
  const byKey = { ...(rel.reactions[ref.target] ?? {}) };
  const bySender = { ...(byKey[ref.key!] ?? {}) };
  if (bySender[ref.sender] === eventId) delete bySender[ref.sender];
  if (Object.keys(bySender).length) byKey[ref.key!] = bySender;
  else delete byKey[ref.key!];
  return { ...rel, index, reactions: { ...rel.reactions, [ref.target]: byKey } };
}

/** Event als gelöscht markieren (Inhalt verwerfen, wie es auch der Server tut). */
export function redactEvent(ev: LocalEvent, because: MatrixEvent): LocalEvent {
  const keep: Json = {};
  if (ev.type === 'm.room.member' && ev.content.membership) keep.membership = ev.content.membership;
  return { ...ev, content: keep, unsigned: { ...ev.unsigned, redacted_because: because } };
}

function applyRedaction(tl: Timeline, redaction: MatrixEvent): Timeline {
  const target = redactsOf(redaction);
  if (!target) return tl;
  if (tl.relations.index[target]) return { ...tl, relations: removeRelation(tl.relations, target) };
  const idx = tl.events.findIndex((e) => e.event_id === target);
  if (idx < 0 || isRedacted(tl.events[idx])) return tl;
  const events = tl.events.slice();
  events[idx] = redactEvent(events[idx], redaction);
  return { ...tl, events };
}

/** Bei Synapse mitgelieferte letzte Bearbeitung übernehmen, falls lokal noch keine bekannt ist. */
function addBundledEdit(rel: Relations, ev: MatrixEvent): Relations {
  const bundled = ev.unsigned?.['m.relations']?.['m.replace'];
  if (!bundled || typeof bundled !== 'object' || !('event_id' in bundled) || rel.edits[ev.event_id]?.length) return rel;
  return addRelation(rel, bundled as MatrixEvent);
}

/* ── Zeitleiste fortschreiben ───────────────────────────────────────────── */

/**
 * Neue Events aus /sync anhängen. Lokale Echos stehen immer am Ende und werden durch das Server-Event
 * ersetzt, sobald es eintrifft. Bei "limited" fehlt ein Stück: dann beginnt die Zeitleiste neu.
 */
export function appendLive(tl: Timeline, incoming: MatrixEvent[], limited: boolean, prevBatch?: string): Timeline {
  let start = tl.start;
  let atStart = tl.atStart;
  let base = tl.events;
  if (limited) {
    // Bestätigte Echos liegen dann in der Lücke und kommen beim Nachladen wieder
    base = tl.events.filter((e) => e.local && e.local.status !== 'sent');
    start = prevBatch ?? null;
    atStart = false;
  } else if (start === null && prevBatch) {
    start = prevBatch;
  }
  const list: LocalEvent[] = base.filter((e) => !e.local);
  let pending: LocalEvent[] = base.filter((e) => e.local);
  let relations = tl.relations;
  const seen = new Set(list.map((e) => e.event_id));

  for (const ev of incoming) {
    if (seen.has(ev.event_id)) continue;
    const txn = ev.unsigned?.transaction_id;
    pending = pending.filter((p) => p.event_id !== ev.event_id && !(txn && p.local?.txnId === txn));
    if (ev.type === 'm.room.redaction') {
      const target = redactsOf(ev);
      if (!target) continue;
      if (relations.index[target]) relations = removeRelation(relations, target);
      const i = list.findIndex((e) => e.event_id === target);
      if (i >= 0 && !isRedacted(list[i])) list[i] = redactEvent(list[i], ev);
      pending = pending.map((p) => (p.event_id === target && !isRedacted(p) ? redactEvent(p, ev) : p));
      continue;
    }
    if (isRelationEvent(ev)) {
      relations = addRelation(relations, ev);
      continue;
    }
    if (isHiddenEncrypted(ev)) continue;
    seen.add(ev.event_id);
    list.push(ev);
    relations = addBundledEdit(relations, ev);
  }
  return { ...tl, events: [...list, ...pending], relations, start, atStart };
}

/** Ältere Events aus /messages (rückwärts sortiert) vorne einfügen. */
export function prependHistory(tl: Timeline, chunk: MatrixEvent[], end: string | undefined): Timeline {
  let relations = tl.relations;
  const known = new Set(tl.events.map((e) => e.event_id));
  const older: MatrixEvent[] = [];
  const redactions: MatrixEvent[] = [];
  for (const ev of [...chunk].reverse()) {
    if (known.has(ev.event_id)) continue;
    known.add(ev.event_id);
    if (ev.type === 'm.room.redaction') redactions.push(ev);
    else if (isRelationEvent(ev)) relations = addRelation(relations, ev);
    else if (isHiddenEncrypted(ev)) continue;
    else {
      older.push(ev);
      relations = addBundledEdit(relations, ev);
    }
  }
  let next: Timeline = {
    ...tl,
    events: [...older, ...tl.events],
    relations,
    start: end ?? null,
    atStart: !end || chunk.length === 0 || older.some((e) => e.type === 'm.room.create'),
  };
  for (const r of redactions) next = applyRedaction(next, r);
  return next;
}

/**
 * Später entschlüsseltes Event übernehmen (der Schlüssel kam nach der Nachricht): Der Platzhalter wird ersetzt,
 * oder – war es eine Bearbeitung oder Reaktion – die Beziehung entsprechend eingetragen.
 */
export function applyDecrypted(tl: Timeline, ev: MatrixEvent): Timeline {
  if (isRelationEvent(ev)) {
    const events = tl.events.filter((e) => e.event_id !== ev.event_id);
    let relations = tl.relations;
    if (relations.index[ev.event_id]) relations = removeRelation(relations, ev.event_id);
    return { ...tl, events: events.length === tl.events.length ? tl.events : events, relations: addRelation(relations, ev) };
  }
  const idx = tl.events.findIndex((e) => e.event_id === ev.event_id);
  if (idx < 0 || isRedacted(tl.events[idx])) return tl;
  const events = tl.events.slice();
  events[idx] = ev;
  return { ...tl, events, relations: addBundledEdit(tl.relations, ev) };
}

/* ── Lokale Echos ───────────────────────────────────────────────────────── */

export function addLocalEcho(tl: Timeline, ev: LocalEvent): Timeline {
  return { ...tl, events: [...tl.events, ev] };
}

export function patchLocalEcho(tl: Timeline, txnId: string, patch: Omit<Partial<LocalEvent>, 'local'> & { local?: Partial<NonNullable<LocalEvent['local']>> }): Timeline {
  const idx = tl.events.findIndex((e) => e.local?.txnId === txnId);
  if (idx < 0) return tl;
  const events = tl.events.slice();
  const cur = events[idx];
  events[idx] = { ...cur, ...patch, local: { ...cur.local!, ...(patch.local ?? {}) } } as LocalEvent;
  return { ...tl, events };
}

export function removeLocalEcho(tl: Timeline, txnId: string): Timeline {
  return { ...tl, events: tl.events.filter((e) => e.local?.txnId !== txnId) };
}

/** Optimistische Beziehung (Reaktion/Bearbeitung) vor der Serverbestätigung eintragen. */
export function addOptimisticRelation(tl: Timeline, ev: MatrixEvent): Timeline {
  return { ...tl, relations: addRelation(tl.relations, ev) };
}

export function dropRelation(tl: Timeline, eventId: string): Timeline {
  return { ...tl, relations: removeRelation(tl.relations, eventId) };
}

export function redactLocally(tl: Timeline, targetId: string, because: MatrixEvent): Timeline {
  return applyRedaction(tl, { ...because, redacts: targetId });
}

/* ── Auswertung für die Anzeige ─────────────────────────────────────────── */

/** Aktueller Inhalt unter Berücksichtigung von Bearbeitungen (nur durch den ursprünglichen Absender). */
const displayCache = new WeakMap<MatrixEvent[], WeakMap<MatrixEvent, { content: Json; edited: boolean; editedTs?: number }>>();

export function displayContent(tl: Timeline, ev: MatrixEvent): { content: Json; edited: boolean; editedTs?: number } {
  const all = tl.relations.edits[ev.event_id];
  if (!all?.length) return { content: ev.content, edited: false };
  let perEvent = displayCache.get(all);
  const cached = perEvent?.get(ev);
  if (cached) return cached;
  const result = computeDisplay(all, ev);
  if (!perEvent) displayCache.set(all, (perEvent = new WeakMap()));
  perEvent.set(ev, result);
  return result;
}

function computeDisplay(all: MatrixEvent[], ev: MatrixEvent): { content: Json; edited: boolean; editedTs?: number } {
  // Nur lesbare Bearbeitungen zählen (eine noch verschlüsselte hat keinen neuen Inhalt)
  const edits = all.filter((e) => e.sender === ev.sender && !!e.content?.['m.new_content'] && typeof e.content['m.new_content'] === 'object');
  const last = edits[edits.length - 1];
  const newContent = last?.content?.['m.new_content'];
  if (!last || !newContent || typeof newContent !== 'object') return { content: ev.content, edited: false };
  // Antwort-Bezug bleibt erhalten, auch wenn die Bearbeitung ihn nicht wiederholt
  const relates = ev.content['m.relates_to'];
  return {
    content: { ...(newContent as Json), ...(relates ? { 'm.relates_to': relates } : {}) },
    edited: true,
    editedTs: last.origin_server_ts,
  };
}

export function reactionsFor(tl: Timeline, eventId: string, me: string): ReactionGroup[] {
  const byKey = tl.relations.reactions[eventId];
  if (!byKey) return [];
  return Object.entries(byKey)
    .map(([key, bySender]) => ({ key, senders: Object.keys(bySender), mine: bySender[me] }))
    .filter((g) => g.senders.length > 0);
}

/** Zeitpunkt eines Beziehungs-Events (für Lesebestätigungen, die auf Reaktionen zeigen). */
export function relationTs(tl: Timeline, eventId: string): number | undefined {
  return tl.relations.index[eventId]?.ts;
}

/**
 * Stelle einer Lesebestätigung in der Zeitleiste: das Event selbst oder – zeigt sie auf eine Reaktion oder
 * Bearbeitung, die nicht in der Liste steht – das letzte Event bis zu deren Zeitpunkt. -1, wenn sie davor liegt.
 */
export function receiptIndex(tl: Timeline, eventId: string, index?: Map<string, number>): number {
  const at = index ? (index.get(eventId) ?? -1) : tl.events.findIndex((e) => e.event_id === eventId);
  if (at >= 0) return at;
  const ts = relationTs(tl, eventId);
  return ts === undefined ? -1 : tl.events.findLastIndex((e) => e.origin_server_ts <= ts);
}

export interface Reader {
  userId: string;
  /** Zeitpunkt der Lesebestätigung (gilt für das Event, auf dem sie steht) */
  ts: number;
}

/** Wer ein Event gelesen hat: alle, deren Lesebestätigung auf ihm oder einem späteren Event steht. */
export function readersOf(
  tl: Timeline,
  receipts: Record<string, { eventId: string; ts: number }>,
  eventId: string,
  exclude: readonly string[] = [],
): Reader[] {
  const index = new Map(tl.events.map((e, i) => [e.event_id, i]));
  const at = index.get(eventId);
  if (at === undefined) return [];
  const out: Reader[] = [];
  for (const [userId, r] of Object.entries(receipts)) {
    if (!exclude.includes(userId) && receiptIndex(tl, r.eventId, index) >= at) out.push({ userId, ts: r.ts });
  }
  return out;
}
