/**
 * Wiederherstellungsschlüssel für die Schlüsselsicherung, kodiert wie in der Matrix-Spezifikation:
 * Kopfbytes 0x8B 0x01, 32 Byte Schlüssel, ein Prüfbyte (XOR über alles), Base58 (Bitcoin-Alphabet),
 * in Vierergruppen. Tippfehler fallen durch das Prüfbyte auf.
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const HEADER = [0x8b, 0x01];
const KEY_LENGTH = 32;

export class RecoveryKeyError extends Error {}

function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = ALPHABET[0] + out;
  }
  return out;
}

function base58Decode(text: string): Uint8Array {
  let n = 0n;
  for (const ch of text) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new RecoveryKeyError(`Ungültiges Zeichen „${ch}“`);
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const ch of text) {
    if (ch !== ALPHABET[0]) break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/** 32-Byte-Schlüssel → lesbarer Wiederherstellungsschlüssel („EsT2 9xQa …“). */
export function encodeRecoveryKey(key: Uint8Array): string {
  if (key.length !== KEY_LENGTH) throw new RecoveryKeyError('Schlüssel hat die falsche Länge');
  const buf = new Uint8Array(HEADER.length + KEY_LENGTH + 1);
  buf.set(HEADER, 0);
  buf.set(key, HEADER.length);
  let parity = 0;
  for (let i = 0; i < buf.length - 1; i++) parity ^= buf[i];
  buf[buf.length - 1] = parity;
  return base58Encode(buf).match(/.{1,4}/g)!.join(' ');
}

/** Wiederherstellungsschlüssel → 32-Byte-Schlüssel; Leerzeichen und Zeilenumbrüche sind egal. */
export function decodeRecoveryKey(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  if (!clean) throw new RecoveryKeyError('Bitte den Wiederherstellungsschlüssel eingeben');
  const buf = base58Decode(clean);
  if (buf.length !== HEADER.length + KEY_LENGTH + 1 || buf[0] !== HEADER[0] || buf[1] !== HEADER[1]) {
    throw new RecoveryKeyError('Das ist kein gültiger Wiederherstellungsschlüssel');
  }
  let parity = 0;
  for (const b of buf) parity ^= b;
  if (parity !== 0) throw new RecoveryKeyError('Der Schlüssel enthält einen Tippfehler');
  return buf.slice(HEADER.length, HEADER.length + KEY_LENGTH);
}

/* ── Base64 (ohne Auffüllzeichen, wie in Matrix üblich) ─────────────────── */

export function bytesToBase64(bytes: Uint8Array, url = false): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/=+$/, '');
  return url ? b64.replace(/\+/g, '-').replace(/\//g, '_') : b64;
}

export function base64ToBytes(text: string): Uint8Array {
  let b64 = text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
