/** Formatierung für die Anzeige (deutsch). */

const time = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const dayLong = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const dayLongYear = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const weekdayShort = new Intl.DateTimeFormat('de-DE', { weekday: 'short' });
const dateShort = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
const full = new Intl.DateTimeFormat('de-DE', { dateStyle: 'full', timeStyle: 'short' });

const startOfDay = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export const formatTime = (ts: number) => time.format(ts);
export const formatFull = (ts: number) => full.format(ts);

export function formatDay(ts: number, now = Date.now()) {
  const diff = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Gestern';
  return new Date(ts).getFullYear() === new Date(now).getFullYear() ? dayLong.format(ts) : dayLongYear.format(ts);
}

export function formatShort(ts: number, now = Date.now()) {
  if (!ts) return '';
  const diff = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
  if (diff === 0) return time.format(ts);
  if (diff === 1) return 'Gestern';
  if (diff < 7) return weekdayShort.format(ts).replace('.', '');
  return dateShort.format(ts);
}

export function formatAgo(ms: number) {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  const h = Math.round(min / 60);
  if (h < 24) return `vor ${h} Std.`;
  const d = Math.round(h / 24);
  return d === 1 ? 'vor einem Tag' : `vor ${d} Tagen`;
}

export const sameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b);

const TITLES = /^(dr|prof|med|dent|dipl|ing|mag|msc|bsc)$/i;

/** Initialen für Avatare: „Dr. Anna Becker“ → „AB“, „@max.mustermann:server“ → „MM“. */
export function initials(name: string) {
  let clean = name.trim();
  if (/^[@#!]/.test(clean)) clean = clean.slice(1).split(':')[0];
  const all = clean.split(/[\s._-]+/).filter(Boolean);
  const named = all.filter((p) => !TITLES.test(p));
  const parts = named.length ? named : all;
  const letters = parts.length > 1 ? [...parts[0]][0] + [...parts[parts.length - 1]][0] : [...(parts[0] ?? clean)].slice(0, 2).join('');
  return letters.toUpperCase();
}

/** Stabile Farbe je Benutzer/Raum (für Avatare und Namen). */
export function hueFor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}
