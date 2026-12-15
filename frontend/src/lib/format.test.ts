import { describe, expect, it } from 'vitest';
import { formatShort, initials, sameDay } from './format';

describe('initials', () => {
  it('nimmt Vor- und Nachnamen', () => {
    expect(initials('Max Mustermann')).toBe('MM');
    expect(initials('lea')).toBe('LE');
  });

  it('überspringt Titel', () => {
    expect(initials('Dr. Anna Becker')).toBe('AB');
    expect(initials('Prof. Dr. med. Jonas Weber')).toBe('JW');
  });

  it('nutzt bei Matrix-IDs nur den lokalen Teil', () => {
    expect(initials('@max.mustermann:demo.local')).toBe('MM');
    expect(initials('#praxisteam:demo.local')).toBe('PR');
  });

  it('kommt mit Emoji und Umlauten zurecht', () => {
    expect(initials('Ömer Çelik')).toBe('ÖÇ');
    expect(initials('🎉 Party')).toBe('🎉P');
  });
});

describe('Datumsformat', () => {
  it('sameDay', () => {
    const a = new Date(2026, 11, 14, 8, 0).getTime();
    const b = new Date(2026, 11, 14, 23, 59).getTime();
    const c = new Date(2026, 11, 15, 0, 1).getTime();
    expect(sameDay(a, b)).toBe(true);
    expect(sameDay(b, c)).toBe(false);
  });

  it('formatShort: Uhrzeit heute, „Gestern“, sonst Datum', () => {
    const now = new Date(2026, 11, 14, 12, 0).getTime();
    expect(formatShort(new Date(2026, 11, 14, 9, 5).getTime(), now)).toBe('09:05');
    expect(formatShort(new Date(2026, 11, 13, 9, 5).getTime(), now)).toBe('Gestern');
  });
});
