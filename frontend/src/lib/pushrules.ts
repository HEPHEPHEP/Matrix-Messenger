/** Benachrichtigungsregeln: stummgeschaltete Räume (m.push_rules) und Erwähnungen. */
import type { Json } from './types';

/** Regel ohne Benachrichtigung: leere Aktionen oder das veraltete „dont_notify“. */
function silent(actions: unknown): boolean {
  return Array.isArray(actions) && actions.every((a) => a === 'dont_notify');
}

/**
 * Stummgeschaltete Räume aus den Push-Regeln des Kontos.
 * Dieser Messenger legt dafür eine Raumregel ohne Aktionen an – Erwähnungen benachrichtigen weiterhin.
 * Andere Clients (z. B. Element) schalten über eine Override-Regel mit Raumbedingung ganz stumm; auch die zählt.
 */
export function mutedRooms(content: unknown): Set<string> {
  const out = new Set<string>();
  const global = ((content as Json | undefined)?.global ?? {}) as Json;
  for (const rule of (Array.isArray(global.room) ? global.room : []) as Json[]) {
    if (rule && rule.enabled !== false && typeof rule.rule_id === 'string' && silent(rule.actions)) out.add(rule.rule_id);
  }
  for (const rule of (Array.isArray(global.override) ? global.override : []) as Json[]) {
    if (!rule || rule.enabled === false || typeof rule.rule_id !== 'string' || !silent(rule.actions)) continue;
    const conds = (Array.isArray(rule.conditions) ? rule.conditions : []) as Json[];
    if (conds.length === 1 && conds[0]?.kind === 'event_match' && conds[0]?.key === 'room_id' && conds[0]?.pattern === rule.rule_id) {
      out.add(rule.rule_id);
    }
  }
  return out;
}

/**
 * Erwähnt die Nachricht diese Person? Wie die Push-Regeln von Synapse: Hat die Nachricht „m.mentions“,
 * zählt nur diese Liste; nur ältere Clients ohne „m.mentions“ werden am Anzeigenamen im Text erkannt.
 */
export function mentionsUser(content: Json, me: string, myName: string): boolean {
  const m = content['m.mentions'];
  if (m && typeof m === 'object') return Array.isArray((m as Json).user_ids) && ((m as Json).user_ids as unknown[]).includes(me);
  const body = String(content.body ?? '');
  if (!myName || myName.length <= 2) return false;
  return new RegExp(`(^|\\W)${myName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`, 'i').test(body);
}
