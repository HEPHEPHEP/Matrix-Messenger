/**
 * Umfragen nach MSC3381 (Matrix-Umfragen). Gesendet wird die Form mit „org.matrix.msc3381“-Präfix, die auch
 * Element und andere Clients verwenden; gelesen werden zusätzlich die endgültigen Typen „m.poll.*“.
 *
 * Eine Umfrage ist ein Start-Event; Stimmen und das Ende verweisen per „m.reference“ darauf. Es zählt die letzte
 * Stimme jeder Person vor dem Ende. Beenden kann nur, wer die Umfrage gestartet hat.
 */
import type { Json, MatrixEvent } from './types';

const U = 'org.matrix.msc3381.poll';
export const POLL_START = `${U}.start`;
export const POLL_RESPONSE = `${U}.response`;
export const POLL_END = `${U}.end`;
const TEXT = 'org.matrix.msc1767.text';

export const POLL_START_TYPES = new Set([POLL_START, 'm.poll.start']);
const RESPONSE_TYPES = new Set([POLL_RESPONSE, 'm.poll.response']);
const END_TYPES = new Set([POLL_END, 'm.poll.end']);

export const MAX_ANSWERS = 20;

export interface PollAnswer {
  id: string;
  text: string;
}

export interface Poll {
  question: string;
  /** Ergebnisse erst nach dem Ende sichtbar */
  undisclosed: boolean;
  maxSelections: number;
  answers: PollAnswer[];
}

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Text aus der unstabilen Form ("org.matrix.msc1767.text") oder der stabilen ("m.text": [{ body }]). */
function textOf(v: unknown): string {
  if (!isObj(v)) return '';
  if (typeof v[TEXT] === 'string') return v[TEXT] as string;
  const blocks = v['m.text'];
  if (Array.isArray(blocks)) {
    const plain = blocks.find((b) => isObj(b) && typeof b.body === 'string' && (!b.mimetype || b.mimetype === 'text/plain'));
    if (plain) return String((plain as Json).body);
  }
  if (typeof v.body === 'string') return v.body;
  return '';
}

export const isPollStart = (ev: MatrixEvent) => POLL_START_TYPES.has(ev.type);

/** Stimme oder Ende einer Umfrage (Beziehung auf das Start-Event). */
export function isPollRelation(ev: MatrixEvent) {
  if (!RESPONSE_TYPES.has(ev.type) && !END_TYPES.has(ev.type)) return false;
  const rel = ev.content?.['m.relates_to'];
  return isObj(rel) && rel.rel_type === 'm.reference' && typeof rel.event_id === 'string';
}

export function parsePoll(content: Json): Poll | null {
  const unstable = content[POLL_START];
  const stable = content['m.poll'];
  const raw = isObj(unstable) ? unstable : isObj(stable) ? stable : null;
  if (!raw) return null;
  const question = textOf(raw.question).trim();
  const list = Array.isArray(raw.answers) ? raw.answers : [];
  const answers: PollAnswer[] = [];
  const seen = new Set<string>();
  for (const a of list.slice(0, MAX_ANSWERS)) {
    if (!isObj(a)) continue;
    const id = typeof a.id === 'string' ? a.id : typeof a['m.id'] === 'string' ? (a['m.id'] as string) : '';
    const text = textOf(a).trim();
    if (!id || !text || seen.has(id)) continue;
    seen.add(id);
    answers.push({ id, text });
  }
  if (!question || answers.length < 1) return null;
  const kind = String(raw.kind ?? '');
  const max = Number(raw.max_selections);
  return {
    question,
    undisclosed: kind.endsWith('undisclosed'),
    maxSelections: Number.isInteger(max) && max >= 1 ? Math.min(max, answers.length) : 1,
    answers,
  };
}

/** Kurztext für Vorschauen und Benachrichtigungen. */
export function pollSummary(content: Json): string | null {
  const poll = parsePoll(content);
  return poll ? `Umfrage: ${poll.question}` : null;
}

/* ── Inhalte bauen ──────────────────────────────────────────────────────── */

export function pollStartContent(question: string, answers: string[], opts: { multiple?: boolean; undisclosed?: boolean } = {}): Json {
  const list = answers.map((text, i) => ({ id: `a${i + 1}`, [TEXT]: text }));
  const fallback = `${question}\n${answers.map((a, i) => `${i + 1}. ${a}`).join('\n')}`;
  return {
    [POLL_START]: {
      question: { [TEXT]: question },
      kind: opts.undisclosed ? `${U}.undisclosed` : `${U}.disclosed`,
      max_selections: opts.multiple ? answers.length : 1,
      answers: list,
    },
    [TEXT]: fallback,
    body: fallback,
  };
}

export function pollResponseContent(startId: string, answerIds: string[]): Json {
  return {
    'm.relates_to': { rel_type: 'm.reference', event_id: startId },
    [POLL_RESPONSE]: { answers: answerIds },
  };
}

export function pollEndContent(startId: string, question: string): Json {
  const text = `Die Umfrage „${question}“ ist beendet.`;
  return {
    'm.relates_to': { rel_type: 'm.reference', event_id: startId },
    [POLL_END]: {},
    [TEXT]: text,
    body: text,
  };
}

/* ── Auswertung ─────────────────────────────────────────────────────────── */

export interface PollResult {
  /** Stimmen je Antwort-ID */
  votes: Record<string, string[]>;
  /** Anzahl der Personen mit gültiger Stimme */
  voters: number;
  mine: string[];
  ended: boolean;
  endTs?: number;
  /** Antwort-IDs mit den meisten Stimmen (nur wenn es Stimmen gibt) */
  winners: string[];
}

function answersOf(ev: MatrixEvent): unknown {
  const unstable = ev.content[POLL_RESPONSE];
  if (isObj(unstable)) return unstable.answers;
  const stable = ev.content['m.selections'];
  return stable;
}

export function tallyPoll(start: MatrixEvent, poll: Poll, related: MatrixEvent[], me: string): PollResult {
  const ends = related.filter((e) => END_TYPES.has(e.type) && e.sender === start.sender);
  const endTs = ends.length ? Math.min(...ends.map((e) => e.origin_server_ts)) : undefined;
  const valid = new Set(poll.answers.map((a) => a.id));
  // Letzte Stimme je Person vor dem Ende; eine leere oder ungültige Stimme nimmt die frühere zurück
  const latest = new Map<string, MatrixEvent>();
  for (const ev of related) {
    if (!RESPONSE_TYPES.has(ev.type)) continue;
    if (endTs !== undefined && ev.origin_server_ts > endTs) continue;
    const cur = latest.get(ev.sender);
    if (!cur || ev.origin_server_ts >= cur.origin_server_ts) latest.set(ev.sender, ev);
  }
  const votes: Record<string, string[]> = Object.fromEntries(poll.answers.map((a) => [a.id, [] as string[]]));
  let voters = 0;
  let mine: string[] = [];
  for (const [sender, ev] of latest) {
    const raw = answersOf(ev);
    const picked = Array.isArray(raw) ? [...new Set(raw.filter((a): a is string => typeof a === 'string' && valid.has(a)))] : [];
    const chosen = picked.slice(0, poll.maxSelections);
    if (!chosen.length) continue;
    voters += 1;
    for (const id of chosen) votes[id].push(sender);
    if (sender === me) mine = chosen;
  }
  const top = Math.max(0, ...Object.values(votes).map((v) => v.length));
  const winners = top > 0 ? Object.keys(votes).filter((id) => votes[id].length === top) : [];
  return { votes, voters, mine, ended: endTs !== undefined, endTs, winners };
}
