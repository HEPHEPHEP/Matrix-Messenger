/** Kleine, wiederverwendbare Bausteine: Avatar, Anwesenheit, Dialograhmen, schwebende Fenster, Ladeanzeige. */
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { hueFor, initials } from '../lib/format';
import { useMedia } from '../lib/media';
import type { PresenceState } from '../lib/types';
import { closeModal, useStore } from '../store';
import { Icon } from './Icon';

export function Avatar({
  mxc,
  name,
  id,
  size = 36,
  presence,
  square = false,
}: {
  mxc?: string;
  name: string;
  id: string;
  size?: number;
  presence?: PresenceState;
  square?: boolean;
}) {
  const px = Math.max(48, size * 2);
  const { url } = useMedia(mxc, { width: px, height: px, method: 'crop' });
  const hue = useHue(id);
  return (
    <span
      className={`avatar${square ? ' avatar-square' : ''}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4), ['--hue' as string]: hue }}
      aria-hidden="true"
    >
      {url ? <img src={url} alt="" draggable={false} /> : <span className="avatar-initials">{initials(name || id)}</span>}
      {presence && presence !== 'offline' && <span className={`presence-dot presence-${presence}`} />}
    </span>
  );
}

/** Trifft die Media-Query zu? Aktualisiert sich bei Größenänderungen. */
export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/** Breite Ansicht (Seitenleiste und Raum nebeneinander) – ab hier lässt sich die Seitenleiste einklappen */
export const WIDE_LAYOUT = '(min-width: 821px)';

/** Ist die Seitenleiste gerade auf Symbole eingeklappt? */
export function useSidebarCollapsed() {
  const pref = useStore((s) => s.prefs.sidebarCollapsed);
  return useMediaQuery(WIDE_LAYOUT) && pref;
}

/** Farbton einer Person: selbst gewählt (Profil) oder aus der ID berechnet. */
export function useHue(id: string) {
  const custom = useStore((s) => s.colors[id]);
  return custom ?? hueFor(id);
}

/** Benutzer-ID zur Anzeige: „@name“ oder mit Server „@name:example.org“. */
export function displayUserId(userId: string, withServer: boolean) {
  if (withServer) return userId;
  const colon = userId.indexOf(':');
  return colon > 0 ? userId.slice(0, colon) : userId;
}

export function usePresence(userId: string | undefined) {
  return useStore((s) => (userId ? s.presence[userId] : undefined));
}

export function presenceLabel(p?: { presence: string; currentlyActive?: boolean }) {
  if (!p) return 'Offline';
  if (p.presence === 'online') return 'Online';
  if (p.presence === 'busy') return 'Nicht stören';
  if (p.presence === 'unavailable') return 'Abwesend';
  return 'Offline';
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} role="status" aria-label="Lädt" />;
}

/** Dialog mit Titel, Schließen-Knopf, Escape und Fokus auf das erste Eingabefeld. */
export function ModalFrame({
  title,
  children,
  footer,
  wide = false,
  onClose = closeModal,
  className = '',
}: {
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  onClose?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]):not([disabled]), textarea, select');
    (first ?? ref.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className={`modal${wide ? ' modal-wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Schließen" title="Schließen">
            <Icon name="x" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </div>
  );
}

/**
 * Schwebendes Fenster an einem Element: darüber (sonst darunter), rechtsbündig, im Fenster gehalten.
 * Schließt bei einem Klick daneben und mit Escape; ein Klick auf `ignore` (der auslösende Knopf) zählt nicht als „daneben“.
 * Mit `focus` bekommt es beim Öffnen den Fokus und gibt ihn beim Schließen zurück.
 */
/** Reiterleiste für Dialoge; der aktive Reiter wird ins Bild gescrollt (auf schmalen Bildschirmen scrollt die Leiste). */
export function Tabs<T extends string>({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly (readonly [T, string])[];
  active: T;
  onSelect: (id: T) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    const el = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !el) return;
    const l = list.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < l.left) list.scrollLeft -= l.left - r.left + 16;
    else if (r.right > l.right) list.scrollLeft += r.right - l.right + 16;
  }, [active]);
  return (
    <div className="tabs" role="tablist" ref={ref}>
      {tabs.map(([id, label]) => (
        <button key={id} role="tab" aria-selected={active === id} className={active === id ? 'active' : ''} onClick={() => onSelect(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Popover({
  anchor,
  ignore,
  onClose,
  label,
  focus = false,
  className = '',
  children,
}: {
  anchor: DOMRect;
  ignore?: Element | null;
  onClose: () => void;
  label?: string;
  focus?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: -9999, top: -9999 });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const ignoreRef = useRef(ignore);
  ignoreRef.current = ignore;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let top = anchor.top - h - 8;
      if (top < 8) top = Math.min(window.innerHeight - h - 8, anchor.bottom + 8);
      const left = Math.min(Math.max(8, anchor.right - w), window.innerWidth - w - 8);
      setPos({ left, top: Math.max(8, top) });
    };
    place();
    // Wächst der Inhalt (z. B. neue Einträge), bleibt das Fenster trotzdem am Element
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchor]);

  const focusRef = useRef(focus);
  useEffect(() => {
    const prev = focusRef.current ? (document.activeElement as HTMLElement | null) : null;
    if (focusRef.current && !ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !ignoreRef.current?.contains(t)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
    };
    const t = setTimeout(() => document.addEventListener('mousedown', onDown));
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      // Fokus zurück, wenn er im Fenster lag (sonst hat ihn der Klick daneben schon woanders hingesetzt)
      if (prev && (!document.activeElement || document.activeElement === document.body)) prev.focus?.({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      ref={ref}
      className={`popover ${className}`}
      style={{ left: pos.left, top: pos.top }}
      role={label ? 'dialog' : undefined}
      aria-label={label}
      tabIndex={-1}
    >
      {children}
    </div>,
    document.body,
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`toggle-row${disabled ? ' disabled' : ''}`}>
      <span className="toggle-text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-switch" aria-hidden="true" />
    </label>
  );
}

export function EmptyState({ icon, title, children }: { icon: Parameters<typeof Icon>[0]['name']; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name={icon} size={28} />
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
