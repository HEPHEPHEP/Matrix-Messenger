/**
 * Nur ein Tab je Konto: Die Schlüssel der Verschlüsselung liegen in einem gemeinsamen Speicher, den zwei Tabs
 * nicht gleichzeitig fortschreiben dürfen (sonst gehen Olm-Sitzungen kaputt). Ein weiterer Tab zeigt einen
 * Hinweis und kann die Sitzung übernehmen; der bisherige Tab hält dann an.
 */

const TAKEOVER_KEY = 'mm.takeover';
const supported = () => typeof navigator !== 'undefined' && 'locks' in navigator && !!navigator.locks;

/** Dieser Ladevorgang kommt von „Hier verwenden“: alle Sperren übernehmen statt zu warten. */
const takeover = (() => {
  try {
    const flag = sessionStorage.getItem(TAKEOVER_KEY) === '1';
    sessionStorage.removeItem(TAKEOVER_KEY);
    return flag;
  } catch {
    return false;
  }
})();

const held = new Map<string, () => void>();

/**
 * Sperre für die Lebensdauer der Seite halten; `false`, wenn ein anderer Tab sie hat.
 * `onLost` läuft, wenn ein anderer Tab sie später übernimmt.
 */
export function holdLock(name: string, onLost?: () => void): Promise<boolean> {
  if (!supported() || held.has(name)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    navigator.locks
      .request(name, takeover ? { steal: true } : { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise<void>((release) => held.set(name, release));
      })
      .catch(() => {
        // Ein anderer Tab hat übernommen
        if (held.delete(name)) onLost?.();
        else resolve(false);
      });
  });
}

export function releaseLock(name: string) {
  held.get(name)?.();
  held.delete(name);
}

/* ── Sitzung des Messengers ─────────────────────────────────────────────── */

let session: string | null = null;
let lostHandler: (() => void) | null = null;

export function acquireTabLock(name: string): Promise<boolean> {
  session = name;
  return holdLock(name, () => lostHandler?.());
}

export function releaseTabLock() {
  if (session) releaseLock(session);
  session = null;
}

export function onTabLockLost(fn: () => void) {
  lostHandler = fn;
}

/** Sitzung in diesem Tab übernehmen: Seite neu laden und die Sperren dabei an sich ziehen. */
export function takeOverHere() {
  sessionStorage.setItem(TAKEOVER_KEY, '1');
  location.reload();
}
