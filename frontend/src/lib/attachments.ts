/**
 * Dateien für verschlüsselte Räume (Matrix-Spezifikation „Sending encrypted attachments“, Fassung v2):
 * AES-256-CTR mit zufälligem Schlüssel und IV, dazu der SHA-256 des Geheimtexts. Der Server bekommt nur den
 * Geheimtext; Schlüssel, IV und Prüfsumme stehen im (seinerseits verschlüsselten) Nachrichteninhalt.
 */
import { base64ToBytes, bytesToBase64 } from './recoverykey';
import type { Json } from './types';

export interface EncryptedFile {
  url: string;
  key: { kty: 'oct'; key_ops: string[]; alg: 'A256CTR'; k: string; ext: true };
  iv: string;
  hashes: { sha256: string };
  v: 'v2';
  mimetype?: string;
}

/** Medienquelle einer Nachricht: mxc-Adresse (unverschlüsselt) oder verschlüsselte Datei. */
export type MediaSource = string | EncryptedFile;

export function isEncryptedFile(v: unknown): v is EncryptedFile {
  if (!v || typeof v !== 'object') return false;
  const f = v as Json;
  return typeof f.url === 'string' && typeof f.iv === 'string' && !!f.key && typeof (f.key as Json).k === 'string' && !!f.hashes;
}

const mimeOf = (info: unknown) => {
  const t = (info as Json | undefined)?.mimetype;
  return typeof t === 'string' ? t : undefined;
};

/** Quelle der Datei einer Nachricht (content.file in verschlüsselten Räumen, sonst content.url). */
export function mediaSourceOf(content: Json): MediaSource | undefined {
  if (isEncryptedFile(content.file)) return { ...content.file, mimetype: content.file.mimetype ?? mimeOf(content.info) };
  return typeof content.url === 'string' ? content.url : undefined;
}

/** Eigenes Vorschaubild einer verschlüsselten Datei (unverschlüsselte bekommen es vom Server). */
export function thumbnailSourceOf(content: Json): EncryptedFile | undefined {
  const info = (content.info ?? {}) as Json;
  if (!isEncryptedFile(info.thumbnail_file)) return undefined;
  return { ...info.thumbnail_file, mimetype: info.thumbnail_file.mimetype ?? mimeOf(info.thumbnail_info) };
}

/** Schlüssel für Zwischenspeicher und React (eindeutig je Datei). */
export const sourceKey = (src: MediaSource) => (typeof src === 'string' ? src : `enc:${src.url}`);

const buffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export async function encryptAttachment(data: ArrayBuffer): Promise<{ data: ArrayBuffer; file: Omit<EncryptedFile, 'url'> }> {
  const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, true, ['encrypt', 'decrypt']);
  // Obere 64 Bit zufällig, untere 64 Bit Zähler ab 0 (so verlangt es die Spezifikation)
  const iv = new Uint8Array(16);
  crypto.getRandomValues(iv.subarray(0, 8));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-CTR', counter: iv, length: 64 }, key, data);
  const digest = await crypto.subtle.digest('SHA-256', ciphertext);
  const jwk = await crypto.subtle.exportKey('jwk', key);
  return {
    data: ciphertext,
    file: {
      key: { kty: 'oct', key_ops: ['encrypt', 'decrypt'], alg: 'A256CTR', k: jwk.k!, ext: true },
      iv: bytesToBase64(iv),
      hashes: { sha256: bytesToBase64(new Uint8Array(digest)) },
      v: 'v2',
    },
  };
}

export class AttachmentError extends Error {}

export async function decryptAttachment(data: ArrayBuffer, file: EncryptedFile): Promise<ArrayBuffer> {
  const expected = file.hashes?.sha256;
  if (!expected) throw new AttachmentError('Prüfsumme fehlt');
  const digest = bytesToBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
  if (digest !== expected.replace(/=+$/, '')) throw new AttachmentError('Die Datei wurde verändert oder ist beschädigt');
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'oct', k: file.key.k, alg: 'A256CTR', ext: true, key_ops: ['encrypt', 'decrypt'] },
    { name: 'AES-CTR' },
    false,
    ['encrypt', 'decrypt'],
  );
  const iv = base64ToBytes(file.iv);
  // Fassung v1 (alte Clients) zählte mit allen 128 Bit
  const length = (file as { v?: string }).v === 'v1' ? 128 : 64;
  return crypto.subtle.decrypt({ name: 'AES-CTR', counter: buffer(iv), length }, key, data);
}

/** Verkleinertes Vorschaubild für verschlüsselte Bilder (null, wenn das Original klein genug ist). */
export async function makeThumbnail(file: Blob, max = 800): Promise<{ blob: Blob; w: number; h: number } | null> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 400_000) {
      bmp.close();
      return null;
    }
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')?.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
    return blob ? { blob, w, h } : null;
  } catch {
    return null;
  }
}
