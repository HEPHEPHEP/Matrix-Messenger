/** Desktop-Benachrichtigungen, Hinweiston und Web-Push-Anmeldung. */
import { api } from './http';

export const IS_DEMO = import.meta.env.MODE === 'demo';

export const notificationsSupported = () => typeof window !== 'undefined' && 'Notification' in window;

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  if (Notification.permission !== 'default') return Notification.permission;
  return Notification.requestPermission();
}

let audioCtx: AudioContext | null = null;
let lastSound = 0;

/** Kurzer, unaufdringlicher Zweiklang. */
export function playChime() {
  const now = Date.now();
  if (now - lastSound < 1500) return;
  lastSound = now;
  try {
    audioCtx ??= new AudioContext();
    const ctx = audioCtx;
    const t = ctx.currentTime;
    for (const [i, freq] of [880, 1318.5].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.08, t + i * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t + i * 0.09);
      osc.stop(t + i * 0.09 + 0.4);
    }
  } catch {
    /* Audio nicht verfügbar */
  }
}

export function showDesktopNotification(title: string, body: string, tag: string, onClick: () => void) {
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, tag, icon: `${import.meta.env.BASE_URL}icon-192.png` });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    /* z. B. Android-Chrome erlaubt nur Benachrichtigungen über den Service Worker */
  }
}

/* ── Web Push ───────────────────────────────────────────────────────────── */

export const pushSupported = () =>
  !IS_DEMO && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} (${os})` : browser;
}

async function registration() {
  return navigator.serviceWorker.getRegistration();
}

export async function pushActive(): Promise<boolean> {
  if (!pushSupported()) return false;
  const reg = await registration();
  return !!(await reg?.pushManager.getSubscription());
}

export async function enablePush(publicKey: string) {
  if (!pushSupported()) throw new Error('Dieser Browser unterstützt keine Push-Benachrichtigungen');
  if (!publicKey) throw new Error('Push ist auf dem Server nicht eingerichtet');
  if ((await requestNotificationPermission()) !== 'granted') throw new Error('Benachrichtigungen wurden im Browser nicht erlaubt');
  const reg = (await registration()) ?? (await navigator.serviceWorker.ready);
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    const current = sub.options.applicationServerKey;
    const wanted = keyBytes(publicKey);
    const same = current && new Uint8Array(current).every((b, i) => b === wanted[i]);
    if (!same) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api.push.subscribe(sub.toJSON(), deviceName());
}

export async function disablePush() {
  if (!pushSupported()) return;
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  await api.push.unsubscribe(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe().catch(() => undefined);
}

/** Nach dem Anmelden: ein vorhandenes Abo für die neue Sitzung erneut anmelden (Pusher gelten je Sitzung). */
export async function refreshPushRegistration(publicKey: string) {
  if (!pushSupported() || !publicKey || Notification.permission !== 'granted') return;
  const sub = await (await registration())?.pushManager.getSubscription();
  if (sub) await api.push.subscribe(sub.toJSON(), deviceName()).catch(() => undefined);
}
