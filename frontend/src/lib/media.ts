/**
 * Medien mit Anmeldung laden (Synapse liefert Medien nur noch authentifiziert aus) und als
 * Blob-URL bereitstellen. Früher stand das Zugangstoken in jeder Bild-URL.
 *
 * Dateien aus verschlüsselten Räumen liegen auf dem Server nur verschlüsselt: Sie werden hier geladen, geprüft
 * und entschlüsselt. Vorschaubilder des Servers gibt es für sie nicht.
 */
import { useEffect, useState } from 'react';
import { type EncryptedFile, type MediaSource, decryptAttachment, sourceKey } from './attachments';
import { mx } from './http';

export interface Thumb {
  width: number;
  height: number;
  method?: 'crop' | 'scale';
}

const cache = new Map<string, Promise<string>>();
const resolved = new Map<string, string>();
const MAX_ENTRIES = 400;

const keyOf = (src: MediaSource, thumb?: Thumb) =>
  typeof src === 'string' && thumb ? `${src}#${thumb.width}x${thumb.height}${thumb.method ?? 'scale'}` : sourceKey(src);

/** Nur Bild-, Video- und Audioformate werden mit ihrem Typ bereitgestellt; alles andere als Download. */
function safeType(mimetype: string | undefined) {
  const t = (mimetype ?? '').toLowerCase().split(';')[0].trim();
  if (/^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|ogg|quicktime)|audio\/[a-z0-9.+-]+)$/.test(t)) return t;
  return 'application/octet-stream';
}

async function loadEncrypted(file: EncryptedFile): Promise<Blob> {
  const blob = await mx.media(file.url);
  const data = await decryptAttachment(await blob.arrayBuffer(), file);
  return new Blob([data], { type: safeType(file.mimetype) });
}

function load(src: MediaSource, thumb?: Thumb): Promise<Blob> {
  if (typeof src !== 'string') return loadEncrypted(src);
  return mx.media(src, thumb).catch((err) => {
    // Vorschaubilder gibt es nicht für jedes Format – dann das Original laden
    if (thumb) return mx.media(src);
    throw err;
  });
}

export function mediaUrl(src: MediaSource, thumb?: Thumb): Promise<string> {
  const key = keyOf(src, thumb);
  let p = cache.get(key);
  if (!p) {
    p = load(src, thumb).then((blob) => {
      const url = URL.createObjectURL(blob);
      resolved.set(key, url);
      return url;
    });
    p.catch(() => cache.delete(key));
    cache.set(key, p);
    if (cache.size > MAX_ENTRIES) {
      const oldest = cache.keys().next().value as string;
      cache.delete(oldest);
      // Die URL wird nicht widerrufen: sie kann noch angezeigt werden
      resolved.delete(oldest);
    }
  }
  return p;
}

/** React-Hook: Blob-URL für eine Medienquelle (undefined, solange sie lädt oder fehlt). */
export function useMedia(src: MediaSource | undefined, thumb?: Thumb): { url?: string; error: boolean } {
  const key = src ? keyOf(src, thumb) : '';
  const [state, setState] = useState<{ key: string; url?: string; error: boolean }>(() => ({
    key,
    url: key ? resolved.get(key) : undefined,
    error: false,
  }));
  useEffect(() => {
    if (!src) return;
    const known = resolved.get(key);
    if (known) {
      setState({ key, url: known, error: false });
      return;
    }
    let alive = true;
    setState({ key, url: undefined, error: false });
    mediaUrl(src, thumb).then(
      (url) => alive && setState({ key, url, error: false }),
      () => alive && setState({ key, url: undefined, error: true }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? { url: state.url, error: state.error } : { url: resolved.get(key), error: false };
}

export async function downloadMedia(src: MediaSource, filename: string) {
  const url = await mediaUrl(src);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  document.body.append(a);
  a.click();
  a.remove();
}

export function clearMediaCache() {
  for (const url of resolved.values()) URL.revokeObjectURL(url);
  resolved.clear();
  cache.clear();
}

/** Abmessungen eines Bildes vor dem Hochladen ermitteln. */
export async function imageSize(file: Blob): Promise<{ w: number; h: number } | null> {
  try {
    const bmp = await createImageBitmap(file);
    const size = { w: bmp.width, h: bmp.height };
    bmp.close();
    return size;
  } catch {
    return null;
  }
}
