import { describe, expect, it } from 'vitest';
import { mentionsUser, mutedRooms } from './pushrules';

describe('mutedRooms', () => {
  it('liest Raumregeln ohne Aktionen als stumm', () => {
    const rules = {
      global: {
        room: [
          { rule_id: '!a:x', actions: [], enabled: true },
          { rule_id: '!b:x', actions: ['dont_notify'] },
          { rule_id: '!c:x', actions: ['notify'] },
          { rule_id: '!d:x', actions: [], enabled: false },
        ],
      },
    };
    expect([...mutedRooms(rules)].sort()).toEqual(['!a:x', '!b:x']);
  });

  it('erkennt Override-Regeln mit Raumbedingung (andere Clients)', () => {
    const rules = {
      global: {
        override: [
          { rule_id: '!e:x', actions: [], conditions: [{ kind: 'event_match', key: 'room_id', pattern: '!e:x' }] },
          { rule_id: '.m.rule.master', actions: [], enabled: false, conditions: [] },
          { rule_id: '!f:x', actions: [], conditions: [{ kind: 'event_match', key: 'room_id', pattern: '!g:x' }] },
        ],
      },
    };
    expect([...mutedRooms(rules)]).toEqual(['!e:x']);
  });

  it('verträgt fehlende oder kaputte Daten', () => {
    expect(mutedRooms(undefined).size).toBe(0);
    expect(mutedRooms({ global: { room: 'x', override: [null] } }).size).toBe(0);
  });
});

describe('mentionsUser', () => {
  it('nutzt m.mentions, wenn vorhanden', () => {
    expect(mentionsUser({ body: 'Max?', 'm.mentions': { user_ids: ['@max:x'] } }, '@max:x', 'Max')).toBe(true);
    expect(mentionsUser({ body: 'Max?', 'm.mentions': {} }, '@max:x', 'Max')).toBe(false);
  });

  it('sucht sonst den Anzeigenamen als ganzes Wort', () => {
    expect(mentionsUser({ body: 'Kann Max Mustermann helfen?' }, '@max:x', 'Max Mustermann')).toBe(true);
    expect(mentionsUser({ body: 'Maximilian kommt' }, '@max:x', 'Max')).toBe(false);
    expect(mentionsUser({ body: 'ab' }, '@ab:x', 'ab')).toBe(false);
  });
});
