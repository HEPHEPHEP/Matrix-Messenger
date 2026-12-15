/**
 * Einstieg der Demo: lädt den simulierten Server (oder legt die Beispieldaten an), leitet die Anfragen
 * des Messengers an /_matrix und /api auf ihn um, meldet automatisch an und startet die Simulation.
 * Es verlässt keine Anfrage den Browser.
 */
import { deleteAllCryptoStores, stopCrypto } from '../lib/crypto';
import { ApiError, setUploadTransport } from '../lib/http';
import { holdLock } from '../lib/tablock';
import { setState } from '../store';
import * as files from './media';
import { seed } from './seed';
import { CALL_MEMBER, type DemoData, DemoServer, emptyData, ME, randomId, SERVER, STORAGE_KEY, UPLOAD_LIMIT, VERSION } from './server';
import { startSimulation } from './sim';

const RESEED_AFTER_MS = 14 * 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let server: DemoServer | null = null;

function loadStored(): DemoData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as DemoData;
    if (d.version !== VERSION || !d.users?.[ME] || Date.now() - d.createdAt > RESEED_AFTER_MS) return null;
    return d;
  } catch {
    return null;
  }
}

async function open(): Promise<DemoServer> {
  const stored = loadStored();
  if (stored) {
    const s = new DemoServer(stored);
    // Flüchtiges vom letzten Besuch aufräumen
    for (const room of Object.values(stored.rooms)) {
      room.typing = {};
      const own = room.state[CALL_MEMBER]?.[ME]?.content;
      if (!room.deleted && own && Object.keys(own).length) {
        s.addEvent(room, { type: CALL_MEMBER, state_key: ME, sender: ME, content: {} });
      }
    }
    return s;
  }
  // Erster Besuch oder Beispieldaten älter als zwei Wochen: neu anlegen (auch die Schlüssel des alten Geräts)
  await files.clearFiles();
  await deleteAllCryptoStores();
  for (const key of ['mm.session', 'mm.status']) localStorage.removeItem(key);
  const s = new DemoServer(emptyData());
  s.quiet = true;
  seed(s);
  s.quiet = false;
  s.saveNow();
  return s;
}

function patchFetch(s: DemoServer) {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : input instanceof URL ? input.href : String(input), location.href);
    const local = url.origin === location.origin && (url.pathname.startsWith('/_matrix/') || url.pathname.startsWith('/api/'));
    if (!local) return realFetch(input, init);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers ?? request?.headers);
    let body: unknown = init?.body;
    if (body === undefined && request && method !== 'GET' && method !== 'HEAD') body = await request.text();
    const signal = init?.signal ?? request?.signal ?? undefined;
    if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
    // Etwas Netzwerkverzögerung, damit sich die Demo wie ein echter Server anfühlt
    if (!url.pathname.endsWith('/sync') && !url.pathname.includes('/media/')) await sleep(40 + Math.random() * 110);
    return s.handle(method, url, headers, body, signal);
  };
}

function installUploads() {
  setUploadTransport(async (file, filename, onProgress, signal) => {
    if (file.size > UPLOAD_LIMIT) throw new ApiError(413, 'Die Datei ist zu groß (in der Demo höchstens 15 MB)', 'M_TOO_LARGE');
    const steps = Math.min(14, Math.max(4, Math.round(file.size / 250_000)));
    for (let i = 1; i <= steps; i++) {
      if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
      await sleep(60 + Math.random() * 90);
      onProgress?.(i / steps);
    }
    const id = randomId(24);
    await files.putFile(id, file, filename);
    return `mxc://${SERVER}/${id}`;
  });
}

/** Ohne vorherige Abmeldung ist man in der Demo direkt als Max Mustermann angemeldet. */
function ensureSession(s: DemoServer) {
  if (s.d.loggedOut) return;
  const session = s.d.session ?? s.issueSession();
  const wanted = { userId: ME, accessToken: session.token, deviceId: session.deviceId };
  let current: { accessToken?: string } | null = null;
  try {
    current = JSON.parse(localStorage.getItem('mm.session') ?? 'null') as { accessToken?: string } | null;
  } catch {
    /* neu schreiben */
  }
  if (current?.accessToken !== session.token) localStorage.setItem('mm.session', JSON.stringify(wanted));
}

export async function install() {
  // Die Demo läuft nur in einem Tab: Zwei simulierte Server würden sich den gespeicherten Stand überschreiben
  let stop = () => {};
  const owner = await holdLock('mm-demo', () => {
    server?.stopPersisting();
    stop();
    setState({ tabBlocked: true });
  });
  const s = await open();
  server = s;
  patchFetch(s);
  installUploads();
  if (!owner) {
    // Der Messenger zeigt „In einem anderen Tab geöffnet“; dieser Tab verändert nichts
    s.stopPersisting();
    setState({ tabBlocked: true });
    return;
  }
  ensureSession(s);
  // Hinweistöne sind in der Demo zunächst aus
  if (!localStorage.getItem('mm.prefs')) localStorage.setItem('mm.prefs', JSON.stringify({ sound: false }));
  window.addEventListener('pagehide', () => s.saveNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') s.saveNow();
  });
  stop = startSimulation(s);
}

/** Alle Änderungen verwerfen und mit frischen Beispieldaten neu starten. */
export async function resetDemo() {
  server?.stopPersisting();
  await stopCrypto(true);
  await deleteAllCryptoStores();
  const keep = new Set(['mm.theme', 'mm.prefs']);
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('mm.') && !keep.has(key)) localStorage.removeItem(key);
  }
  await files.clearFiles();
  location.replace(location.pathname);
}
