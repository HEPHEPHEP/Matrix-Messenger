/** Zentraler Zustand der Oberfläche (zustand). Abläufe und Serverzugriffe stehen in lib/client.ts. */
import type { MediaSource } from './lib/attachments';
import { create } from 'zustand';
import type { RoomData } from './lib/room';
import type { Timeline } from './lib/timeline';
import type { CustomEmoji, MeResponse, Presence, PresenceState } from './lib/types';

export interface Session {
  userId: string;
  accessToken: string;
  deviceId: string;
}

export interface Prefs {
  theme: 'system' | 'light' | 'dark';
  markdown: boolean;
  enterToSend: boolean;
  notifications: boolean;
  sound: boolean;
  compact: boolean;
  showReceipts: boolean;
  /** Letzte Nachricht unter dem Raumnamen in der Seitenleiste */
  roomPreview: boolean;
  /** Namen in Unterhaltungen in der Farbe der Person (sonst in Textfarbe) */
  coloredNames: boolean;
  /** Benutzer-ID (@name) hinter dem Namen anzeigen */
  showUserId: boolean;
  /** … samt Server (:example.org) */
  showServer: boolean;
  /** Seitenleiste auf Symbole eingeklappt */
  sidebarCollapsed: boolean;
  /** Chat neben einem geteilten Bildschirm aufgeklappt */
  stageChat: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  markdown: true,
  enterToSend: true,
  notifications: true,
  sound: true,
  compact: true,
  showReceipts: true,
  roomPreview: true,
  coloredNames: true,
  showUserId: false,
  showServer: false,
  sidebarCollapsed: false,
  stageChat: true,
};

/** Einstellungen des Kontos (Account-Daten): Sie gelten auf allen Geräten. */
export interface AccountPrefs {
  /** Lesebestätigungen in Direktnachrichten senden und anzeigen */
  dmReceipts: boolean;
}

export const DEFAULT_ACCOUNT_PREFS: AccountPrefs = { dmReceipts: true };

/** Fassung der gespeicherten Einstellungen. Bis Fassung 1 wurden alle Werte gespeichert, auch unveränderte Vorgaben. */
const PREFS_VERSION = 2;

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown> | unknown;
}

export type Modal =
  | { kind: 'createRoom'; voice?: boolean }
  | { kind: 'browseRooms' }
  | { kind: 'startChat' }
  | { kind: 'settings'; tab?: 'profile' | 'account' | 'appearance' | 'notifications' | 'privacy' | 'security' }
  | { kind: 'admin'; tab?: 'users' | 'settings' | 'ldap' | 'emoji' }
  | { kind: 'roomSettings'; roomId: string }
  | { kind: 'invite'; roomId: string }
  | { kind: 'forward'; roomId: string; eventId: string }
  | { kind: 'profile'; userId: string; roomId?: string }
  | { kind: 'confirm'; options: ConfirmOptions }
  | { kind: 'lightbox'; src: MediaSource; name: string; mimetype?: string }
  | { kind: 'recoveryKey'; mode: 'setup' | 'restore' }
  | { kind: 'quickSwitch' }
  | { kind: 'createPoll'; roomId: string };

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'success';
}

export interface CallState {
  roomId: string;
  sessionId: string;
  muted: boolean;
  deafened: boolean;
  connecting: boolean;
  /** Lautstärkepegel 0..1 je Teilnehmer (userId, eigene Sitzung unter "me") */
  levels: Record<string, number>;
  /** Verbindungsstatus je Gegenstelle (Sitzungs-ID) */
  peers: Record<string, 'connecting' | 'connected' | 'failed'>;
  /** Eigene Bildschirmfreigabe läuft */
  sharing: boolean;
  /** Bildschirme je Gegenstelle (Sitzungs-ID; die eigene Freigabe unter "me") */
  screens: Record<string, MediaStream>;
  error?: string;
}

export interface StoreState {
  session: Session | null;
  me: MeResponse | null;
  profile: { displayName: string; avatar?: string };
  status: { presence: PresenceState; message: string };
  connection: 'connecting' | 'online' | 'offline';
  initialSyncDone: boolean;
  rooms: Record<string, RoomData>;
  timelines: Record<string, Timeline>;
  direct: Set<string>;
  directMap: Record<string, string[]>;
  presence: Record<string, Presence>;
  /** Stummgeschaltete Räume (aus den Push-Regeln des Kontos) */
  muted: Set<string>;
  emoji: CustomEmoji[];
  emojiMap: Map<string, CustomEmoji>;
  /** Selbst gewählte Farbtöne (0–359) je Benutzer; ohne Eintrag gilt ein aus der ID berechneter */
  colors: Record<string, number>;
  currentRoomId: string | null;
  rightPanel: 'members' | 'search' | null;
  modal: Modal | null;
  toasts: Toast[];
  drafts: Record<string, string>;
  replyTo: Record<string, string | undefined>;
  editing: Record<string, string | undefined>;
  loadingHistory: Record<string, boolean>;
  prefs: Prefs;
  accountPrefs: AccountPrefs;
  call: CallState | null;
  uploadLimit: number | null;
  /** Ende-zu-Ende-Verschlüsselung auf diesem Gerät */
  crypto: CryptoState;
  /** Der Messenger läuft schon in einem anderen Tab dieses Browsers */
  tabBlocked: boolean;
}

export interface CryptoState {
  status: 'off' | 'loading' | 'ready' | 'failed';
  /** Schlüsselsicherung: unknown (noch nicht geprüft), none (keine), locked (vorhanden, aber auf diesem Gerät nicht entsperrt), active */
  backup: 'unknown' | 'none' | 'locked' | 'active';
  backupVersion?: string;
  /** Fingerabdruck (Ed25519) dieses Geräts */
  fingerprint?: string;
}

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem('mm.prefs');
    const theme = localStorage.getItem('mm.theme') as Prefs['theme'] | null;
    const saved = (raw ? JSON.parse(raw) : {}) as Partial<Prefs> & { v?: number };
    // Ältere Fassungen speicherten „kompakt: aus“ auch ohne Zutun – die kompakte Darstellung ist jetzt Standard
    if (saved.v !== PREFS_VERSION) delete saved.compact;
    delete saved.v;
    return { ...DEFAULT_PREFS, ...saved, ...(theme ? { theme } : {}) };
  } catch {
    return DEFAULT_PREFS;
  }
}

export const initialState = (): StoreState => ({
  session: null,
  me: null,
  profile: { displayName: '' },
  status: { presence: 'online', message: '' },
  connection: 'connecting',
  initialSyncDone: false,
  rooms: {},
  timelines: {},
  direct: new Set(),
  directMap: {},
  presence: {},
  muted: new Set(),
  emoji: [],
  emojiMap: new Map(),
  colors: {},
  currentRoomId: null,
  rightPanel: null,
  modal: null,
  toasts: [],
  drafts: {},
  replyTo: {},
  editing: {},
  loadingHistory: {},
  prefs: loadPrefs(),
  accountPrefs: DEFAULT_ACCOUNT_PREFS,
  call: null,
  uploadLimit: null,
  crypto: { status: 'off', backup: 'unknown' },
  tabBlocked: false,
});

export const useStore = create<StoreState>()(() => initialState());

export const getState = useStore.getState;
export const setState = useStore.setState;

/* ── Kleine, oft gebrauchte Aktionen ────────────────────────────────────── */

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4500) {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

export function errorToast(err: unknown, prefix?: string) {
  const msg = err instanceof Error ? err.message : String(err);
  toast(prefix ? `${prefix}: ${msg}` : msg, 'error', 6000);
}

export function openModal(modal: Modal) {
  setState({ modal });
}

export function closeModal() {
  setState({ modal: null });
}

export function confirmAction(options: ConfirmOptions) {
  setState({ modal: { kind: 'confirm', options } });
}

export function setPrefs(patch: Partial<Prefs>) {
  setState((s) => {
    const prefs = { ...s.prefs, ...patch };
    try {
      localStorage.setItem('mm.prefs', JSON.stringify({ ...prefs, v: PREFS_VERSION }));
      localStorage.setItem('mm.theme', prefs.theme);
    } catch {
      /* privater Modus */
    }
    return { prefs };
  });
}

export function setDraft(roomId: string, text: string) {
  setState((s) => ({ drafts: { ...s.drafts, [roomId]: text } }));
}
