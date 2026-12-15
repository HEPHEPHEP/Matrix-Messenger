// Baut die Produktseite für mm.pliete.it: website/src → website/dist
//   - Platzhalter SITE_DOMAIN und ASSET_VERSION ersetzen (die Version ändert sich nur mit Stylesheet oder Skript)
//   - robots.txt und sitemap.xml schreiben
//   - prüfen, dass keine Seite gegen die strenge Content-Security-Policy des Servers verstößt
//     (Inline-Skripte, style-Attribute, Event-Handler) und dass alle lokalen Verweise ein Ziel haben
// Die Live-Demo (/demo/) wird getrennt gebaut und ausgeliefert, siehe deploy/deploy-demo.sh.
//   node website/build.mjs                         (Domain: mm.pliete.it)
//   SITE_DOMAIN=chat.example.org node website/build.mjs
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = import.meta.dirname;
const src = join(root, 'src');
const dist = join(root, 'dist');
const DOMAIN = process.env.SITE_DOMAIN ?? 'mm.pliete.it';
if (!/^[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/.test(DOMAIN)) throw new Error(`Ungültige Domain: ${DOMAIN}`);

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const sha = (data) => createHash('sha256').update(data).digest('hex');
const rel = (f) => relative(dist, f).split(sep).join('/');

// 1. Kopieren (nur den Inhalt leeren: unter Windows lässt sich ein geöffneter Ordner nicht löschen)
mkdirSync(dist, { recursive: true });
for (const name of readdirSync(dist)) rmSync(join(dist, name), { recursive: true, force: true });
cpSync(src, dist, { recursive: true });

// 2. Platzhalter
const assetVersion = sha(Buffer.concat(['assets/site.css', 'assets/site.js'].map((f) => readFileSync(join(src, f))))).slice(0, 10);
const pages = walk(dist).filter((f) => f.endsWith('.html'));
for (const f of pages) {
  const s = readFileSync(f, 'utf8').replaceAll('SITE_DOMAIN', DOMAIN).replaceAll('ASSET_VERSION', assetVersion);
  if (/SITE_DOMAIN|ASSET_VERSION/.test(s)) throw new Error(`Platzhalter nicht ersetzt: ${rel(f)}`);
  writeFileSync(f, s);
}
const today = new Date().toISOString().slice(0, 10);
writeFileSync(join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: https://${DOMAIN}/sitemap.xml\n`);
writeFileSync(
  join(dist, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://${DOMAIN}/</loc><lastmod>${today}</lastmod></url>
</urlset>
`,
);

// 3. Prüfungen
const problems = [];
const external = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i; // https:, mailto:, data:, //host
for (const f of pages) {
  const html = readFileSync(f, 'utf8');
  const name = rel(f);
  // Content-Security-Policy
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\bsrc=/.test(m[1]) && !/type=["']application\/ld\+json["']/.test(m[1])) problems.push(`${name}: Inline-Skript`);
  }
  if (/<[a-z][^>]*\sstyle=/i.test(html)) problems.push(`${name}: style-Attribut`);
  if (/<style\b/i.test(html)) problems.push(`${name}: <style>-Element`);
  if (/<[a-z][^>]*\son[a-z]+=/i.test(html)) problems.push(`${name}: Inline-Event-Handler`);
  if (/javascript:/i.test(html)) problems.push(`${name}: javascript:-Verweis`);
  // JSON-LD muss gültig sein
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      JSON.parse(m[1]);
    } catch (err) {
      problems.push(`${name}: JSON-LD ungültig (${err.message})`);
    }
  }
  // Externe Links in neuem Fenster nur mit rel="noopener"
  for (const m of html.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) {
    if (!/rel="[^"]*noopener/.test(m[0])) problems.push(`${name}: target="_blank" ohne rel="noopener": ${m[0].slice(0, 80)}`);
  }
  // Sprungziele und Symbole
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/\shref="#([^"]*)"/g)) {
    if (m[1] && !ids.has(m[1])) problems.push(`${name}: Sprungziel #${m[1]} fehlt`);
  }
  for (const m of html.matchAll(/\sdata-copy="([^"]+)"/g)) if (!ids.has(m[1])) problems.push(`${name}: data-copy-Ziel #${m[1]} fehlt`);
  for (const m of html.matchAll(/aria-(?:controls|labelledby)="([^"]+)"/g)) {
    for (const id of m[1].split(/\s+/)) if (!ids.has(id)) problems.push(`${name}: aria-Verweis #${id} fehlt`);
  }
  // Lokale Dateien
  const refs = [];
  for (const m of html.matchAll(/\s(?:href|src|data-zoom)="([^"]*)"/g)) refs.push(m[1]);
  for (const m of html.matchAll(/\s(?:srcset|imagesrcset)="([^"]*)"/g)) refs.push(...m[1].split(',').map((p) => p.trim().split(/\s+/)[0]));
  for (const ref of refs) {
    if (!ref || ref.startsWith('#') || external.test(ref)) continue;
    const path = decodeURIComponent(ref.split(/[?#]/)[0]);
    if (/^\/?demo\//.test(path) || path === '/demo') continue; // Live-Demo, eigener Build
    const target = path.startsWith('/') ? join(dist, path) : resolve(dirname(f), path);
    const ok = path === '' || path === './' || path === '/' || existsSync(target) && (statSync(target).isFile() || existsSync(join(target, 'index.html')));
    if (!ok) problems.push(`${name}: Ziel fehlt: ${ref}`);
  }
}
if (problems.length) throw new Error('Die Seite hat Fehler:\n  ' + problems.join('\n  '));

// 4. Übersicht
const all = walk(dist);
const kb = (n) => `${Math.round(n / 1024).toLocaleString('de-DE')} KB`;
console.log(`Produktseite für ${DOMAIN} gebaut (Asset-Version ${assetVersion}): ${all.length} Dateien, ${kb(all.reduce((n, f) => n + statSync(f).size, 0))}`);
