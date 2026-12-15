/** Matrix-Datentypen, soweit der Client sie verwendet. */

export type Json = Record<string, unknown>;

export interface MatrixEvent {
  event_id: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  content: Json;
  state_key?: string;
  redacts?: string;
  room_id?: string;
  unsigned?: {
    age?: number;
    transaction_id?: string;
    prev_content?: Json;
    redacted_because?: MatrixEvent;
    'm.relations'?: { 'm.replace'?: MatrixEvent } & Json;
  } & Json;
  /** Nur im Client: Ergebnis der Entschlüsselung (fehlt bei unverschlüsselten Events). */
  e2e?: E2EInfo;
}

export interface E2EInfo {
  /** ok: entschlüsselt · missing: Schlüssel (noch) nicht vorhanden · error: nicht entschlüsselbar */
  status: 'ok' | 'missing' | 'error';
  /** Megolm-Sitzung, mit der das Event verschlüsselt ist */
  sessionId?: string;
  /** Gerät des Absenders (laut entschlüsselter Nachricht) */
  device?: string;
  /** Hinweis zur Vertrauenswürdigkeit des Absendergeräts oder Grund des Fehlers */
  note?: string;
}

/** Lokales Echo einer gerade gesendeten Nachricht (noch ohne Server-ID). */
export interface LocalEvent extends MatrixEvent {
  local?: {
    txnId: string;
    status: 'sending' | 'sent' | 'failed';
    progress?: number; // Upload-Fortschritt 0..1
    file?: File;
  };
}

export type Membership = 'join' | 'invite' | 'leave' | 'ban' | 'knock';

export interface StrippedState {
  type: string;
  state_key: string;
  sender: string;
  content: Json;
}

export interface PowerLevels {
  users?: Record<string, number>;
  users_default?: number;
  events?: Record<string, number>;
  events_default?: number;
  state_default?: number;
  ban?: number;
  kick?: number;
  redact?: number;
  invite?: number;
  notifications?: { room?: number };
}

export interface SyncRoomJoined {
  state?: { events?: MatrixEvent[] };
  timeline?: { events?: MatrixEvent[]; limited?: boolean; prev_batch?: string };
  ephemeral?: { events?: { type: string; content: Json }[] };
  account_data?: { events?: { type: string; content: Json }[] };
  unread_notifications?: { notification_count?: number; highlight_count?: number };
  summary?: { 'm.heroes'?: string[]; 'm.joined_member_count'?: number; 'm.invited_member_count'?: number };
}

export interface SyncResponse {
  next_batch: string;
  rooms?: {
    join?: Record<string, SyncRoomJoined>;
    invite?: Record<string, { invite_state?: { events?: StrippedState[] } }>;
    leave?: Record<string, { state?: { events?: MatrixEvent[] }; timeline?: { events?: MatrixEvent[] } }>;
  };
  presence?: { events?: { type: string; sender: string; content: Json }[] };
  account_data?: { events?: { type: string; content: Json }[] };
  to_device?: { events?: ToDeviceEvent[] };
  device_lists?: { changed?: string[]; left?: string[] };
  device_one_time_keys_count?: Record<string, number>;
  device_unused_fallback_key_types?: string[];
}

export interface ToDeviceEvent {
  type: string;
  sender: string;
  content: Json;
  /** Nur im Client: kam Ende-zu-Ende-verschlüsselt an (Absendergerät in senderDevice) */
  encrypted?: boolean;
  senderDevice?: string;
}

export interface MessagesResponse {
  chunk: MatrixEvent[];
  start: string;
  end?: string;
  state?: MatrixEvent[];
}

export type PresenceState = 'online' | 'busy' | 'unavailable' | 'offline';

export interface Presence {
  presence: PresenceState;
  statusMsg?: string;
  lastActiveAgo?: number;
  currentlyActive?: boolean;
  receivedAt: number;
}

export interface PublicRoom {
  room_id: string;
  name?: string;
  topic?: string;
  avatar_url?: string;
  num_joined_members: number;
  canonical_alias?: string;
  join_rule?: string;
  room_type?: string;
}

export interface UserDirectoryEntry {
  user_id: string;
  display_name?: string;
  avatar_url?: string;
}

/* ── Backend (/api) ─────────────────────────────────────────── */

export type Role = 'user' | 'moderator' | 'admin';

export interface AppSettings {
  allow_room_creation: boolean;
  deleted_display: 'placeholder' | 'hide';
  page_size: number;
}

export interface MeResponse {
  user_id: string;
  device_id: string | null;
  role: Role;
  auth_method: 'local' | 'ldap';
  settings: AppSettings;
  push_public_key: string;
  ice_servers: string[];
  /** „Nicht stören“: Das Backend stellt dann keine Push-Benachrichtigungen zu (fehlt bei älteren Backends). */
  dnd?: boolean;
}

export interface LoginResponse {
  access_token: string;
  device_id: string;
  user_id: string;
  role: Role;
  auth_method: 'local' | 'ldap';
}

export interface CustomEmoji {
  id: string;
  shortcode: string;
  url: string;
  animated: boolean;
  uploaded_by: string | null;
}

export interface AdminUser {
  user_id: string;
  displayname: string;
  avatar_url: string;
  deactivated: boolean;
  role: Role;
  manual_role: Role;
  ldap_role: Role | null;
  auth_method: 'local' | 'ldap';
  last_login: number | null;
  created: number | null;
}

export interface LdapSettings {
  server: string;
  domain: string;
  base_dn: string;
  bind_user: string;
  admin_group: string;
  moderator_group: string;
  has_bind_password: boolean;
  enabled: boolean;
}

export interface AdminSettings extends AppSettings {
  ldap: LdapSettings;
}
