/**
 * Dateien der Demo: Hochgeladenes liegt in IndexedDB (nur in diesem Browser), die Beispieldateien
 * (Dienstplan, Protokoll, Tabelle) werden bei Bedarf im Browser erzeugt.
 */

const DB_NAME = 'mm-demo-media';
const STORE = 'files';

export interface StoredFile {
  blob: Blob;
  name: string;
}

const memory = new Map<string, StoredFile>();
let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function putFile(id: string, blob: Blob, name: string) {
  memory.set(id, { blob, name });
  try {
    await run('readwrite', (s) => s.put({ blob, name }, id));
  } catch {
    /* ohne IndexedDB bleibt die Datei bis zum Neuladen im Speicher */
  }
}

export async function getFile(id: string): Promise<StoredFile | undefined> {
  const cached = memory.get(id);
  if (cached) return cached;
  if (id.startsWith('seed-')) {
    const generated = await generateSeedFile(id);
    if (generated) memory.set(id, generated);
    return generated;
  }
  try {
    const entry = await run<StoredFile | undefined>('readonly', (s) => s.get(id));
    if (entry) memory.set(id, entry);
    return entry;
  } catch {
    return undefined;
  }
}

export async function deleteFile(id: string) {
  memory.delete(id);
  try {
    await run('readwrite', (s) => s.delete(id));
  } catch {
    /* ignorieren */
  }
}

export async function clearFiles() {
  memory.clear();
  try {
    await run('readwrite', (s) => s.clear());
  } catch {
    /* ignorieren */
  }
}

/* ── Beispieldateien ────────────────────────────────────────────────────── */

export const SEED_FILES = {
  dienstplan: { id: 'seed-dienstplan', name: 'Dienstplan.png', mimetype: 'image/png', w: 960, h: 540 },
  protokoll: { id: 'seed-kalibrierprotokoll', name: 'Kalibrierprotokoll_Photometer.pdf', mimetype: 'application/pdf' },
  urlaub: { id: 'seed-urlaubsplanung', name: 'Urlaubsplanung.csv', mimetype: 'text/csv' },
} as const;

async function generateSeedFile(id: string): Promise<StoredFile | undefined> {
  switch (id) {
    case SEED_FILES.dienstplan.id:
      return { blob: await drawSchedule(), name: SEED_FILES.dienstplan.name };
    case SEED_FILES.protokoll.id:
      return { blob: protocolPdf(), name: SEED_FILES.protokoll.name };
    case SEED_FILES.urlaub.id:
      return { blob: vacationCsv(), name: SEED_FILES.urlaub.name };
  }
  return undefined;
}

/** Ein einfaches, gültiges PDF mit einer Textseite (Standardschrift, WinAnsi-Kodierung). */
function buildPdf(title: string, lines: string[]): Blob {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const ops: string[] = [`BT /F2 18 Tf 56 770 Td (${esc(title)}) Tj ET`];
  let y = 736;
  for (const line of lines) {
    if (line) ops.push(`BT /F1 11 Tf 56 ${y} Td (${esc(line)}) Tj ET`);
    y -= 18;
  }
  const stream = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Alle Zeichen liegen in Latin-1 – ein Zeichen entspricht einem Byte
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return new Blob([bytes], { type: 'application/pdf' });
}

export function protocolPdf(): Blob {
  return buildPdf('Kalibrierprotokoll Photometer', [
    'Praxis am Musterplatz - Labor',
    '',
    'Gerät: Photometer, Inventar-Nr. L-0417',
    'Durchgeführt von: Sophie Wagner',
    '',
    'Prüfpunkt               Sollwert      Messwert     Ergebnis',
    'Leerwert                0,000         0,002        in Ordnung',
    'Standard 1 (niedrig)    0,250         0,248        in Ordnung',
    'Standard 2 (mittel)     0,500         0,503        in Ordnung',
    'Standard 3 (hoch)       1,000         0,996        in Ordnung',
    '',
    'Temperatur Messkammer: 37,0 °C',
    'Ergebnis: Kalibrierung bestanden, nächste Prüfung in 3 Monaten.',
    '',
    'Dies ist ein erfundenes Beispieldokument aus der Demo des Matrix Messengers.',
  ]);
}

export function vacationCsv(): Blob {
  const rows = [
    'Name;Von;Bis;Arbeitstage;Vertretung',
    'Dr. Anna Becker;;;;Dr. Jonas Weber',
    'Dr. Jonas Weber;;;;Dr. Anna Becker',
    'Lea Schmidt;;;;Sophie Wagner',
    'Sophie Wagner;;;;Lea Schmidt',
    'Tim Hoffmann;;;;',
    'Max Mustermann;;;;',
  ];
  return new Blob(['﻿' + rows.join('\r\n') + '\r\n'], { type: 'text/csv' });
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

async function drawSchedule(): Promise<Blob> {
  const { w, h } = SEED_FILES.dienstplan;
  const offscreen = typeof OffscreenCanvas !== 'undefined';
  const canvas: OffscreenCanvas | HTMLCanvasElement = offscreen
    ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d') as Ctx;
  const font = (size: number, weight = 400) => `${weight} ${size}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#0f766e';
  ctx.fillRect(0, 0, w, 78);
  ctx.fillStyle = '#ffffff';
  ctx.font = font(28, 700);
  ctx.fillText('Dienstplan – nächste Woche', 36, 48);
  ctx.font = font(15);
  ctx.fillText('Praxis am Musterplatz', 36, 68);

  const days = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'];
  const people: [string, string[]][] = [
    ['Lea Schmidt', ['Früh', 'Spät', 'Früh', 'Frei', 'Früh']],
    ['Sophie Wagner', ['Spät', 'Früh', 'Früh', 'Früh', 'Frei']],
    ['Tim Hoffmann', ['Schule', 'Früh', 'Spät', 'Schule', 'Spät']],
    ['Max Mustermann', ['Früh', 'Früh', 'Spät', 'Früh', 'Früh']],
    ['Dr. Anna Becker', ['Früh', 'Früh', 'Spät', 'Früh', 'Frei']],
    ['Dr. Jonas Weber', ['Spät', 'Spät', 'Früh', 'Spät', 'Früh']],
  ];
  const colors: Record<string, [string, string]> = {
    Früh: ['#dbeafe', '#1e40af'],
    Spät: ['#ffedd5', '#9a3412'],
    Frei: ['#f1f5f9', '#64748b'],
    Schule: ['#dcfce7', '#166534'],
  };
  const x0 = 36;
  const y0 = 104;
  const nameW = 200;
  const colW = (w - x0 * 2 - nameW) / days.length;
  const rowH = 54;

  ctx.font = font(15, 600);
  ctx.fillStyle = '#334155';
  days.forEach((d, i) => ctx.fillText(d, x0 + nameW + i * colW + 14, y0 + 24));
  people.forEach(([name, shifts], r) => {
    const y = y0 + 40 + r * rowH;
    ctx.fillStyle = r % 2 ? '#ffffff' : '#f8fafc';
    ctx.fillRect(x0, y, w - x0 * 2, rowH);
    ctx.fillStyle = '#0f172a';
    ctx.font = font(16, 600);
    ctx.fillText(name, x0 + 12, y + 33);
    shifts.forEach((shift, i) => {
      const [bg, fg] = colors[shift];
      const x = x0 + nameW + i * colW + 8;
      ctx.fillStyle = bg;
      roundRect(ctx, x, y + 9, colW - 16, rowH - 18, 8);
      ctx.fill();
      ctx.fillStyle = fg;
      ctx.font = font(15, 600);
      ctx.fillText(shift, x + 12, y + 33);
    });
  });
  ctx.strokeStyle = '#e2e8f0';
  ctx.strokeRect(x0, y0 + 40, w - x0 * 2, people.length * rowH);

  ctx.font = font(14);
  ctx.fillStyle = '#475569';
  ctx.fillText('Früh 7:30–13:00 · Spät 13:00–18:30 · Schule = Berufsschule', x0, h - 28);
  ctx.textAlign = 'right';
  ctx.fillText('Beispieldaten', w - x0, h - 28);

  if (canvas instanceof HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Bild nicht erzeugt'))), 'image/png'),
    );
  }
  return canvas.convertToBlob({ type: 'image/png' });
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
