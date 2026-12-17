import { describe, expect, it } from 'vitest';
import {
  POLL_END,
  POLL_RESPONSE,
  POLL_START,
  parsePoll,
  pollEndContent,
  pollResponseContent,
  pollStartContent,
  tallyPoll,
} from './polls';
import * as T from './timeline';
import type { Json, MatrixEvent } from './types';

let clock = 1_000;
const ev = (id: string, type: string, sender: string, content: Json, ts?: number): MatrixEvent => ({
  event_id: id,
  type,
  sender,
  origin_server_ts: ts ?? (clock += 1_000),
  content,
});
const start = (id = '$p', multiple = false) =>
  ev(id, POLL_START, '@a', pollStartContent('Wann feiern wir?', ['Freitag', 'Samstag', 'Sonntag'], { multiple }));
const vote = (id: string, sender: string, answers: string[], ts?: number) => ev(id, POLL_RESPONSE, sender, pollResponseContent('$p', answers), ts);
const end = (id: string, sender: string, ts?: number) => ev(id, POLL_END, sender, pollEndContent('$p', 'Wann feiern wir?'), ts);

describe('parsePoll', () => {
  it('liest die eigene (unstabile) Form', () => {
    const poll = parsePoll(start().content)!;
    expect(poll.question).toBe('Wann feiern wir?');
    expect(poll.answers.map((a) => a.text)).toEqual(['Freitag', 'Samstag', 'Sonntag']);
    expect(poll.maxSelections).toBe(1);
    expect(poll.undisclosed).toBe(false);
  });

  it('liest die stabile Form m.poll', () => {
    const poll = parsePoll({
      'm.poll': {
        kind: 'm.undisclosed',
        max_selections: 2,
        question: { 'm.text': [{ body: 'Farbe?' }] },
        answers: [
          { 'm.id': 'r', 'm.text': [{ body: 'Rot' }] },
          { 'm.id': 'b', 'm.text': [{ mimetype: 'text/html', body: '<b>Blau</b>' }, { body: 'Blau' }] },
        ],
      },
    })!;
    expect(poll).toEqual({ question: 'Farbe?', undisclosed: true, maxSelections: 2, answers: [{ id: 'r', text: 'Rot' }, { id: 'b', text: 'Blau' }] });
  });

  it('verwirft Umfragen ohne Frage oder Antworten', () => {
    expect(parsePoll({ [POLL_START]: { question: { body: '' }, answers: [] } })).toBeNull();
    expect(parsePoll({ body: 'kein poll' })).toBeNull();
  });
});

describe('tallyPoll', () => {
  const s = start();
  const poll = parsePoll(s.content)!;

  it('zählt die letzte Stimme je Person', () => {
    const r = tallyPoll(s, poll, [vote('$1', '@b', ['a1']), vote('$2', '@c', ['a2']), vote('$3', '@b', ['a2'])], '@b');
    expect(r.votes).toEqual({ a1: [], a2: ['@b', '@c'], a3: [] });
    expect(r.voters).toBe(2);
    expect(r.mine).toEqual(['a2']);
    expect(r.winners).toEqual(['a2']);
  });

  it('nimmt eine Stimme mit leerer oder ungültiger Auswahl zurück', () => {
    const r = tallyPoll(s, poll, [vote('$1', '@b', ['a1']), vote('$2', '@b', []), vote('$3', '@c', ['x9'])], '@b');
    expect(r.voters).toBe(0);
    expect(r.mine).toEqual([]);
    expect(r.winners).toEqual([]);
  });

  it('kürzt auf die erlaubte Anzahl', () => {
    const r = tallyPoll(s, poll, [vote('$1', '@b', ['a3', 'a1'])], '@x');
    expect(r.votes.a3).toEqual(['@b']);
    expect(r.votes.a1).toEqual([]);
    const multi = start('$p', true);
    const r2 = tallyPoll(multi, parsePoll(multi.content)!, [vote('$1', '@b', ['a3', 'a1', 'a1'])], '@x');
    expect(r2.votes).toEqual({ a1: ['@b'], a2: [], a3: ['@b'] });
  });

  it('ignoriert Stimmen nach dem Ende und ein Ende von anderen', () => {
    const r = tallyPoll(s, poll, [vote('$1', '@b', ['a1'], 10), end('$e1', '@b', 15), end('$e2', '@a', 20), vote('$2', '@c', ['a2'], 30)], '@a');
    expect(r.ended).toBe(true);
    expect(r.endTs).toBe(20);
    expect(r.votes).toEqual({ a1: ['@b'], a2: [], a3: [] });
    expect(tallyPoll(s, poll, [end('$e', '@b')], '@a').ended).toBe(false);
  });
});

describe('Umfragen in der Zeitleiste', () => {
  it('führt Stimmen als Beziehungen statt als Nachrichten', () => {
    let tl = T.appendLive(T.emptyTimeline(), [start(), vote('$1', '@b', ['a1'])], false);
    expect(tl.events.map((e) => e.event_id)).toEqual(['$p']);
    expect(Object.keys(tl.relations.polls.$p)).toEqual(['$1']);
    // Löschen einer Stimme
    tl = T.appendLive(tl, [{ ...ev('$r', 'm.room.redaction', '@b', {}), redacts: '$1' }], false);
    expect(tl.relations.polls.$p).toEqual({});
  });

  it('blendet verschlüsselte Stimmen aus und übernimmt sie nach dem Entschlüsseln', () => {
    const encrypted = ev('$1', 'm.room.encrypted', '@b', { algorithm: 'm.megolm.v1.aes-sha2', 'm.relates_to': { rel_type: 'm.reference', event_id: '$p' } });
    let tl = T.appendLive(T.emptyTimeline(), [start(), encrypted], false);
    expect(tl.events.map((e) => e.event_id)).toEqual(['$p']);
    tl = T.applyDecrypted(tl, { ...encrypted, type: POLL_RESPONSE, content: pollResponseContent('$p', ['a2']) });
    expect(tl.events.map((e) => e.event_id)).toEqual(['$p']);
    expect(tl.relations.polls.$p.$1.content[POLL_RESPONSE]).toEqual({ answers: ['a2'] });
  });

  it('ersetzt die eigene vorläufige Stimme durch das Server-Echo', () => {
    let tl = T.appendLive(T.emptyTimeline(), [start()], false);
    tl = T.addOptimisticRelation(tl, { ...vote('~t1', '@me', ['a1']), unsigned: { transaction_id: 't1' } });
    tl = T.appendLive(tl, [{ ...vote('$v', '@me', ['a1']), unsigned: { transaction_id: 't1' } }], false);
    expect(Object.keys(tl.relations.polls.$p)).toEqual(['$v']);
  });
});
