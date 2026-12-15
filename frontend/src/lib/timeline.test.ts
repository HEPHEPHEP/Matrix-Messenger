import { describe, expect, it } from 'vitest';
import * as T from './timeline';
import type { Json, LocalEvent, MatrixEvent } from './types';

let clock = 1_000;
const ev = (id: string, sender: string, content: Json, extra: Partial<MatrixEvent> = {}): MatrixEvent => ({
  event_id: id,
  type: 'm.room.message',
  sender,
  origin_server_ts: (clock += 1_000),
  content,
  ...extra,
});
const text = (id: string, sender: string, body: string, extra: Partial<MatrixEvent> = {}) =>
  ev(id, sender, { msgtype: 'm.text', body }, extra);
const edit = (id: string, sender: string, target: string, body: string) =>
  ev(id, sender, {
    msgtype: 'm.text',
    body: `* ${body}`,
    'm.new_content': { msgtype: 'm.text', body },
    'm.relates_to': { rel_type: 'm.replace', event_id: target },
  });
const reaction = (id: string, sender: string, target: string, key: string): MatrixEvent => ({
  ...ev(id, sender, { 'm.relates_to': { rel_type: 'm.annotation', event_id: target, key } }),
  type: 'm.reaction',
});
const redaction = (id: string, sender: string, target: string): MatrixEvent => ({
  ...ev(id, sender, {}),
  type: 'm.room.redaction',
  redacts: target,
});

describe('appendLive', () => {
  it('hängt neue Events an und ignoriert doppelte', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'eins'), text('$2', '@b', 'zwei')], false, 'p1');
    tl = T.appendLive(tl, [text('$2', '@b', 'zwei'), text('$3', '@a', 'drei')], false);
    expect(tl.events.map((e) => e.event_id)).toEqual(['$1', '$2', '$3']);
    expect(tl.start).toBe('p1');
  });

  it('ersetzt das lokale Echo durch das Server-Event (Transaktions-ID)', () => {
    const echo: LocalEvent = { ...text('~t1', '@me', 'hallo'), local: { txnId: 't1', status: 'sending' } };
    let tl = T.addLocalEcho(T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'eins')], false), echo);
    expect(tl.events.at(-1)?.local?.status).toBe('sending');
    tl = T.appendLive(tl, [text('$2', '@b', 'dazwischen'), text('$9', '@me', 'hallo', { unsigned: { transaction_id: 't1' } })], false);
    expect(tl.events.map((e) => e.event_id)).toEqual(['$1', '$2', '$9']);
    expect(tl.events.some((e) => e.local)).toBe(false);
  });

  it('lokale Echos bleiben am Ende, bis der Server sie bestätigt', () => {
    const echo: LocalEvent = { ...text('~t2', '@me', 'unterwegs'), local: { txnId: 't2', status: 'sending' } };
    let tl = T.addLocalEcho(T.emptyTimeline(), echo);
    tl = T.appendLive(tl, [text('$1', '@a', 'neu')], false);
    expect(tl.events.map((e) => e.event_id)).toEqual(['$1', '~t2']);
  });

  it('beginnt bei einer Lücke (limited) neu und merkt sich das Token', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'alt')], false, 'p0');
    tl = T.appendLive(tl, [text('$50', '@a', 'neu')], true, 'p49');
    expect(tl.events.map((e) => e.event_id)).toEqual(['$50']);
    expect(tl.start).toBe('p49');
    expect(tl.atStart).toBe(false);
  });
});

describe('Bearbeitungen', () => {
  it('zeigt die letzte Bearbeitung des ursprünglichen Absenders', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'Tippfeler')], false);
    tl = T.appendLive(tl, [edit('$2', '@a', '$1', 'Tippfehler'), edit('$3', '@b', '$1', 'fremd'), edit('$4', '@a', '$1', 'Tippfehler!')], false);
    const shown = T.displayContent(tl, tl.events[0]);
    expect(shown.edited).toBe(true);
    expect(shown.content.body).toBe('Tippfehler!');
    expect(tl.events).toHaveLength(1);
  });

  it('behält den Antwort-Bezug der ursprünglichen Nachricht', () => {
    const reply = ev('$r', '@a', { msgtype: 'm.text', body: 'Antwort', 'm.relates_to': { 'm.in_reply_to': { event_id: '$0' } } });
    let tl = T.appendLive(T.emptyTimeline(), [reply], false);
    tl = T.appendLive(tl, [edit('$e', '@a', '$r', 'Antwort (korrigiert)')], false);
    expect(T.displayContent(tl, tl.events[0]).content['m.relates_to']).toEqual({ 'm.in_reply_to': { event_id: '$0' } });
  });

  it('wendet Bearbeitungen auch auf später nachgeladene Nachrichten an', () => {
    let tl = T.appendLive(T.emptyTimeline(), [edit('$2', '@a', '$1', 'neu')], false, 'p1');
    tl = T.prependHistory(tl, [text('$1', '@a', 'alt')], 'p0');
    expect(T.displayContent(tl, tl.events[0]).content.body).toBe('neu');
  });

  it('übernimmt die vom Server mitgelieferte Bearbeitung', () => {
    const original = text('$1', '@a', 'alt', { unsigned: { 'm.relations': { 'm.replace': edit('$2', '@a', '$1', 'gebündelt') } } });
    const tl = T.appendLive(T.emptyTimeline(), [original], false);
    expect(T.displayContent(tl, tl.events[0]).content.body).toBe('gebündelt');
  });
});

describe('Reaktionen und Löschungen', () => {
  it('fasst Reaktionen je Schlüssel zusammen und erkennt die eigene', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'Hallo')], false);
    tl = T.appendLive(tl, [reaction('$r1', '@b', '$1', '👍'), reaction('$r2', '@me', '$1', '👍'), reaction('$r3', '@b', '$1', '🎉')], false);
    const groups = T.reactionsFor(tl, '$1', '@me');
    expect(groups).toEqual([
      { key: '👍', senders: ['@b', '@me'], mine: '$r2' },
      { key: '🎉', senders: ['@b'], mine: undefined },
    ]);
  });

  it('entfernt zurückgenommene Reaktionen', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'Hallo'), reaction('$r1', '@b', '$1', '👍')], false);
    tl = T.appendLive(tl, [redaction('$x', '@b', '$r1')], false);
    expect(T.reactionsFor(tl, '$1', '@me')).toEqual([]);
  });

  it('leert gelöschte Nachrichten', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$1', '@a', 'geheim')], false);
    tl = T.appendLive(tl, [redaction('$x', '@a', '$1')], false);
    expect(T.isRedacted(tl.events[0])).toBe(true);
    expect(tl.events[0].content).toEqual({});
  });

  it('wendet Löschungen aus dem Verlauf auf ältere Nachrichten an', () => {
    let tl = T.appendLive(T.emptyTimeline(), [text('$2', '@a', 'neu')], false, 'p1');
    // /messages liefert rückwärts: neueste zuerst
    tl = T.prependHistory(tl, [redaction('$x', '@a', '$1'), text('$1', '@a', 'alt')], 'p0');
    expect(tl.events.map((e) => e.event_id)).toEqual(['$1', '$2']);
    expect(T.isRedacted(tl.events[0])).toBe(true);
  });
});

describe('prependHistory', () => {
  it('erkennt den Anfang des Raums', () => {
    const create = { ...ev('$0', '@a', {}), type: 'm.room.create', state_key: '' };
    let tl = T.appendLive(T.emptyTimeline(), [text('$2', '@a', 'neu')], false, 'p1');
    tl = T.prependHistory(tl, [text('$1', '@a', 'alt'), create], 'p0');
    expect(tl.atStart).toBe(true);
    expect(tl.events.map((e) => e.event_id)).toEqual(['$0', '$1', '$2']);
  });

  it('ohne End-Token ist der Anfang erreicht', () => {
    const tl = T.prependHistory(T.emptyTimeline(), [text('$1', '@a', 'alt')], undefined);
    expect(tl.atStart).toBe(true);
    expect(tl.start).toBeNull();
  });
});

describe('readersOf', () => {
  const tl = () =>
    T.appendLive(
      T.emptyTimeline(),
      [text('$1', '@a', 'eins'), text('$2', '@b', 'zwei'), reaction('$r', '@c', '$2', '👍'), text('$3', '@a', 'drei')],
      false,
    );

  it('zählt alle, deren Lesebestätigung auf der Nachricht oder dahinter steht', () => {
    const receipts = {
      '@b': { eventId: '$1', ts: 10 },
      '@c': { eventId: '$2', ts: 20 },
      '@d': { eventId: '$3', ts: 30 },
      '@me': { eventId: '$3', ts: 40 },
    };
    const readers = T.readersOf(tl(), receipts, '$2', ['@me', '@b']);
    expect(readers).toEqual([
      { userId: '@c', ts: 20 },
      { userId: '@d', ts: 30 },
    ]);
    expect(T.readersOf(tl(), receipts, '$1', ['@me']).map((r) => r.userId).sort()).toEqual(['@b', '@c', '@d']);
  });

  it('ordnet Bestätigungen auf Reaktionen deren Zeitpunkt zu', () => {
    const t = tl();
    expect(T.receiptIndex(t, '$r')).toBe(1);
    expect(T.readersOf(t, { '@c': { eventId: '$r', ts: 5 } }, '$2').map((r) => r.userId)).toEqual(['@c']);
    expect(T.readersOf(t, { '@c': { eventId: '$r', ts: 5 } }, '$3')).toEqual([]);
  });

  it('übergeht Bestätigungen vor dem geladenen Verlauf und unbekannte Nachrichten', () => {
    const t = tl();
    expect(T.receiptIndex(t, '$alt')).toBe(-1);
    expect(T.readersOf(t, { '@b': { eventId: '$alt', ts: 1 } }, '$1')).toEqual([]);
    expect(T.readersOf(t, { '@b': { eventId: '$3', ts: 1 } }, '$fehlt')).toEqual([]);
  });
});
