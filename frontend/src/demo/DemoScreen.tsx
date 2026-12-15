/**
 * Demo: Bildschirmfreigabe der simulierten Teilnehmer. Es gibt keine echten Verbindungen, also wird
 * ein plausibler Bildschirm im Browser gezeichnet – je nach Person eine Folie oder der Dienstplan,
 * mit wanderndem Mauszeiger.
 */
import { useEffect, useRef } from 'react';

const W = 1280;
const H = 720;

function hash(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';

function frame(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#20232b';
  ctx.fillRect(0, 0, W, H);
  // Fensterleiste
  ctx.fillStyle = '#2d313c';
  ctx.fillRect(0, 0, W, 38);
  ['#f06469', '#e2a028', '#45c08a'].forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(22 + i * 22, 19, 6, 0, Math.PI * 2);
    ctx.fill();
  });
}

function cursor(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 22);
  ctx.lineTo(6, 17);
  ctx.lineTo(10, 26);
  ctx.lineTo(14, 24);
  ctx.lineTo(10, 15);
  ctx.lineTo(17, 15);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Folie „Team-Update“ mit wachsendem Balkendiagramm */
function slide(ctx: CanvasRenderingContext2D, t: number) {
  frame(ctx);
  ctx.fillStyle = '#9aa1b2';
  ctx.font = `15px ${FONT}`;
  ctx.fillText('Team-Update Dezember.pptx – Präsentation', 96, 24);
  const x0 = 110;
  const y0 = 70;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x0, y0, W - 2 * x0, H - y0 - 40);
  ctx.fillStyle = '#4f6ef7';
  ctx.fillRect(x0, y0, W - 2 * x0, 10);
  ctx.fillStyle = '#1c2030';
  ctx.font = `600 40px ${FONT}`;
  ctx.fillText('Team-Update Dezember', x0 + 56, y0 + 86);
  ctx.font = `22px ${FONT}`;
  ctx.fillStyle = '#586075';
  const bullets = [
    'Neue Kollegin startet am 2. Januar',
    'Abrechnung Q4: fast alles erledigt',
    'Urlaubswünsche bis Freitag eintragen',
    'Fortbildung Notfallmanagement im Februar',
  ];
  bullets.forEach((b, i) => {
    ctx.fillStyle = '#4f6ef7';
    ctx.beginPath();
    ctx.arc(x0 + 64, y0 + 148 + i * 52, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3a4152';
    ctx.fillText(b, x0 + 84, y0 + 156 + i * 52);
  });
  // Diagramm: Termine je Woche
  const cx = 760;
  const base = y0 + 440;
  ctx.fillStyle = '#586075';
  ctx.font = `600 18px ${FONT}`;
  ctx.fillText('Termine je Woche', cx, y0 + 140);
  const values = [182, 205, 196, 231, 214];
  const grow = Math.min(1, (t % 14_000) / 2_500);
  values.forEach((v, i) => {
    const h = v * grow;
    ctx.fillStyle = i === values.length - 1 ? '#4f6ef7' : '#b8c4fb';
    ctx.fillRect(cx + i * 58, base - h, 40, h);
    ctx.fillStyle = '#8a91a3';
    ctx.font = `14px ${FONT}`;
    ctx.fillText(`KW ${47 + i}`, cx + i * 58 + 1, base + 22);
  });
  ctx.fillStyle = '#8a91a3';
  ctx.font = `14px ${FONT}`;
  ctx.fillText('Folie 3 von 8', W - x0 - 120, H - 58);
  // Zeiger wandert über die Stichpunkte und das Diagramm
  const p = (t / 9_000) % 1;
  const tx = p < 0.5 ? x0 + 120 + p * 2 * 360 : 780 + (p - 0.5) * 2 * 240;
  const ty = p < 0.5 ? y0 + 150 + Math.sin(p * Math.PI * 4) * 70 + 70 : base - 120 + Math.cos(p * 9) * 40;
  cursor(ctx, tx, ty);
}

/** Dienstplan als Tabelle mit markierter Zelle */
function roster(ctx: CanvasRenderingContext2D, t: number) {
  frame(ctx);
  ctx.fillStyle = '#9aa1b2';
  ctx.font = `15px ${FONT}`;
  ctx.fillText('Dienstplan KW 51.xlsx', 96, 24);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(40, 60, W - 80, H - 100);
  const names = ['Dr. Anna Becker', 'Dr. Jonas Weber', 'Lea Schmidt', 'Sophie Wagner', 'Mehmet Yilmaz', 'Tim Hoffmann', 'Petra Krause'];
  const days = ['Mo 15.12.', 'Di 16.12.', 'Mi 17.12.', 'Do 18.12.', 'Fr 19.12.'];
  const shifts = ['Früh', 'Spät', 'Frei', 'Früh', 'Spät', 'Urlaub', 'Früh'];
  const colors: Record<string, string> = { Früh: '#dfe6fe', Spät: '#fde9c8', Frei: '#eceff6', Urlaub: '#d5f2e3' };
  const left = 70;
  const top = 90;
  const col = 200;
  const row = 64;
  ctx.font = `600 18px ${FONT}`;
  ctx.fillStyle = '#1c2030';
  ctx.fillText('Dienstplan KW 51', left, top + 8);
  days.forEach((d, i) => {
    ctx.fillStyle = '#586075';
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText(d, left + 230 + i * col, top + 56);
  });
  const hl = Math.floor(t / 2_200);
  names.forEach((n, r) => {
    const y = top + 76 + r * row;
    ctx.fillStyle = '#3a4152';
    ctx.font = `16px ${FONT}`;
    ctx.fillText(n, left, y + 38);
    days.forEach((_, c) => {
      const s = shifts[(r * 3 + c * 2) % shifts.length];
      const x = left + 222 + c * col;
      ctx.fillStyle = colors[s];
      ctx.fillRect(x, y + 10, col - 20, row - 18);
      ctx.fillStyle = '#3a4152';
      ctx.font = `15px ${FONT}`;
      ctx.fillText(s, x + 14, y + 39);
      if ((hl % (names.length * days.length)) === r * days.length + c) {
        ctx.strokeStyle = '#4f6ef7';
        ctx.lineWidth = 3;
        ctx.strokeRect(x - 2, y + 8, col - 16, row - 14);
      }
    });
  });
  const cell = hl % (names.length * days.length);
  const cr = Math.floor(cell / days.length);
  const cc = cell % days.length;
  cursor(ctx, left + 222 + cc * col + 120 + Math.sin(t / 400) * 6, top + 76 + cr * row + 40);
}

export default function DemoScreen({ seed, name }: { seed: string; name: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const draw = hash(seed) % 2 === 0 ? slide : roster;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = performance.now();
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      // Etwa zwölf Bilder pro Sekunde reichen für einen geteilten Bildschirm
      if (now - last > 80) {
        last = now;
        draw(ctx, now - start + 3_000);
      }
      if (!still) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [seed]);
  return <canvas ref={ref} width={W} height={H} role="img" aria-label={`Bildschirm von ${name} (Demo)`} />;
}
