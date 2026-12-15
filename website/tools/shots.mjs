// Erzeugt Screenshots der Live-Demo (dunkles Design) für die Produktseite.
// Steuert einen Edge/Chrome ohne Fenster über das DevTools-Protokoll. Vorher die Demo bauen und ausliefern:
//   cd frontend && npm run build:demo && npm run preview:demo -- --port 4174
//   node website/tools/shots.mjs <Ausgabeordner>
// Danach: python website/tools/images.py <Ausgabeordner> website/src/assets/img
// Umgebung: DEMO_URL (Standard http://localhost:4174/demo/), BROWSER (Pfad zu msedge.exe/chrome.exe)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BASE = process.env.DEMO_URL ?? 'http://localhost:4174/demo/';
const OUT = resolve(process.argv[2] ?? 'shots');
const PORT = 9334;
const exe = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!exe) throw new Error('Kein Edge oder Chrome gefunden (BROWSER setzen).');

mkdirSync(OUT, { recursive: true });
const profile = join(OUT, 'browser-profile');
const browser = spawn(
  exe,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    '--force-color-profile=srgb',
    '--lang=de-DE',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function devtools(path) {
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}${path}`);
      if (r.ok) return await r.json();
    } catch {
      /* Browser startet noch */
    }
    await sleep(200);
  }
  throw new Error('DevTools-Schnittstelle nicht erreichbar');
}

function connect(url) {
  const ws = new WebSocket(url);
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  };
  const ready = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  return {
    ready,
    send(method, params = {}) {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    close: () => ws.close(),
  };
}

let page;
async function evaluate(expression) {
  const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expression, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await evaluate(`!!(${expression})`)) return;
    await sleep(150);
  }
  throw new Error('Zeitüberschreitung beim Warten auf: ' + expression);
}
async function viewport(width, height, deviceScaleFactor, mobile = false) {
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
  await sleep(400);
}
async function load() {
  await page.send('Page.navigate', { url: BASE });
  await waitFor(`document.querySelector('.room-item')`, 60000);
  // Hinweisleiste der Demo und Einblendungen gehören nicht in die Bilder
  await evaluate(`{ const s = document.createElement('style'); s.textContent = '.demo-bar, .toasts { display: none !important; }'; document.head.append(s); }`);
}
const room = (id) => `#/room/${encodeURIComponent(id)}`;
async function go(hash, ready) {
  await evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await waitFor(ready);
}
async function shot(name) {
  await sleep(900);
  const r = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'));
  console.log(`  ${name}.png`);
}

try {
  const targets = await devtools('/json/list');
  const target = targets.find((t) => t.type === 'page');
  page = connect(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Page.enable');
  await page.send('Runtime.enable');

  await viewport(1440, 900, 2);
  // Neues Profil = frische Beispieldaten; dunkles Design wie auf der Produktseite
  await page.send('Page.navigate', { url: BASE });
  await waitFor(`document.readyState === 'complete'`);
  await evaluate(`localStorage.setItem('mm.theme', 'dark')`);
  await load();

  // Gruppenchat mit Mitgliederliste (Anwesenheit, Rollen)
  await go(room('!praxisteam:demo.local'), `document.querySelectorAll('.msg').length > 4`);
  await evaluate(`document.querySelector('button[aria-label="Mitglieder"]').click()`);
  await waitFor(`document.querySelector('.member-row')`);
  await evaluate(`document.querySelector('.timeline')?.scrollTo(0, 1e6)`);
  await shot('chat');

  // Bilder für die Abschnitte mit Text daneben: kleineres Fenster, damit die Oberfläche größer wirkt
  await evaluate(`document.querySelector('button[aria-label="Mitglieder"][aria-pressed="true"]')?.click()`);
  await viewport(1100, 688, 2);

  // Sprachkanal
  await go(room('!teambesprechung:demo.local'), `document.querySelector('.voice-panel')`);
  await shot('voice');

  // Verwaltung (Benutzer und Rollen)
  await go(room('!empfang:demo.local'), `document.querySelectorAll('.msg').length > 2`);
  await evaluate(`document.querySelector('button[aria-label="Verwaltung"]').click()`);
  await waitFor(`document.querySelector('.data-table tbody tr')`);
  await shot('admin');
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(300);

  // Eigener Status mit „Nicht stören“
  await go(room('!dm-anna:demo.local'), `document.querySelectorAll('.msg').length > 1`);
  await evaluate(`document.querySelector('.user-button').click()`);
  await sleep(400);
  await shot('status');
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

  // Smartphone: Raumliste und Unterhaltung
  await viewport(390, 844, 800 / 390, true);
  await go('#/', `document.querySelector('.room-item')`);
  await shot('m-list');
  await go(room('!empfang:demo.local'), `document.querySelectorAll('.msg').length > 2`);
  await shot('m-chat');

  const version = await devtools('/json/version');
  const b = connect(version.webSocketDebuggerUrl);
  await b.ready;
  await b.send('Browser.close').catch(() => {});
} finally {
  page?.close();
  await sleep(800);
  if (browser.exitCode === null) browser.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
