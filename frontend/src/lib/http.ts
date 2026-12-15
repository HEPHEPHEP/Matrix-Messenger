/**
 * HTTP-Zugriff auf Synapse (Matrix Client-Server-API) und das eigene Backend (/api).
 *
 * Der Client spricht für Chat, Räume, Profile und Medien direkt mit Synapse; das Backend wird nur für
 * Anmeldung, Verwaltung, Richtlinien, eigene Emojis und Push gebraucht.
 */
import type {
  AdminSettings,
  AdminUser,
  CustomEmoji,
  Json,
  LoginResponse,
  MeResponse,
  MessagesResponse,
  PublicRoom,
  Role,
  SyncResponse,
  UserDirectoryEntry,
} from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public errcode?: string,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}

const CS = '/_matrix/client/v3';
const CS1 = '/_matrix/client/v1';
const enc = encodeURIComponent;

let accessToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

const ERRCODE_MESSAGES: Record<string, string> = {
  M_FORBIDDEN: 'Dafür fehlt die Berechtigung',
  M_LIMIT_EXCEEDED: 'Zu viele Anfragen – bitte kurz warten',
  M_NOT_FOUND: 'Nicht gefunden',
  M_TOO_LARGE: 'Die Datei ist zu groß',
  M_UNKNOWN_TOKEN: 'Sitzung abgelaufen – bitte neu anmelden',
  M_ROOM_IN_USE: 'Diese Raumadresse ist schon vergeben',
  M_USER_IN_USE: 'Dieser Benutzername ist bereits vergeben',
  M_WEAK_PASSWORD: 'Das Passwort ist zu schwach',
};

interface CallOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  auth?: boolean;
  retries?: number;
  raw?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function buildUrl(path: string, query?: CallOptions['query']) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

async function call<T>(method: string, path: string, opts: CallOptions = {}): Promise<T> {
  const { body, query, signal, auth = true, raw = false } = opts;
  let retries = opts.retries ?? 2;
  for (;;) {
    const headers: Record<string, string> = {};
    if (auth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let payload: BodyInit | undefined;
    if (body instanceof FormData || body instanceof Blob) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let resp: Response;
    try {
      resp = await fetch(buildUrl(path, query), { method, headers, body: payload, signal });
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      throw new ApiError(0, 'Keine Verbindung zum Server');
    }
    if (resp.ok) {
      if (raw) return resp as unknown as T;
      const text = await resp.text();
      return (text ? JSON.parse(text) : {}) as T;
    }
    let data: Json = {};
    try {
      data = (await resp.json()) as Json;
    } catch {
      /* kein JSON */
    }
    const errcode = typeof data.errcode === 'string' ? data.errcode : undefined;
    const retryAfter =
      typeof data.retry_after_ms === 'number'
        ? data.retry_after_ms
        : Number(resp.headers.get('Retry-After') || 0) * 1000 || undefined;
    if (resp.status === 429 && retries > 0) {
      retries -= 1;
      await sleep(Math.min(retryAfter ?? 1500, 10_000));
      continue;
    }
    if (
      resp.status === 401 &&
      auth &&
      (errcode === 'M_UNKNOWN_TOKEN' || errcode === 'M_MISSING_TOKEN' || (path.startsWith('/api/') && !errcode))
    ) {
      unauthorizedHandler?.();
    }
    const message =
      (typeof data.error === 'string' && !errcode ? data.error : undefined) ??
      (errcode && ERRCODE_MESSAGES[errcode]) ??
      (typeof data.error === 'string' ? data.error : undefined) ??
      (resp.status === 429 ? ERRCODE_MESSAGES.M_LIMIT_EXCEEDED : undefined) ??
      (resp.status === 502 || resp.status === 503 || resp.status === 504 ? 'Der Server ist gerade nicht erreichbar' : undefined) ??
      `Fehler ${resp.status}`;
    const err = new ApiError(resp.status, message, errcode, retryAfter);
    (err as ApiError & { data?: Json }).data = data;
    throw err;
  }
}

let txnCounter = 0;
export function newTxnId() {
  txnCounter += 1;
  return `mm${Date.now().toString(36)}.${txnCounter}`;
}

/* ── Upload (mit Fortschritt; die Demo ersetzt den Transport) ───────────────── */

export type UploadFn = (
  file: Blob,
  filename: string,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
) => Promise<string>;

const xhrUpload: UploadFn = (file, filename, onProgress, signal) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/_matrix/media/v3/upload?filename=${enc(filename)}`);
    if (accessToken) xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data: Json = {};
      try {
        data = JSON.parse(xhr.responseText) as Json;
      } catch {
        /* leer */
      }
      if (xhr.status >= 200 && xhr.status < 300 && typeof data.content_uri === 'string') resolve(data.content_uri);
      else {
        const code = typeof data.errcode === 'string' ? data.errcode : undefined;
        reject(new ApiError(xhr.status, (code && ERRCODE_MESSAGES[code]) || String(data.error || 'Upload fehlgeschlagen'), code));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'Upload fehlgeschlagen – keine Verbindung'));
    xhr.onabort = () => reject(new DOMException('Abgebrochen', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });

let uploadImpl: UploadFn = xhrUpload;
export function setUploadTransport(fn: UploadFn) {
  uploadImpl = fn;
}

/* ── Matrix ─────────────────────────────────────────────────────────────── */

export interface SyncParams {
  since?: string;
  timeout: number;
  filter: string;
  setPresence?: 'online' | 'unavailable' | 'offline';
}

export const mx = {
  sync: (p: SyncParams, signal?: AbortSignal) =>
    call<SyncResponse>('GET', `${CS}/sync`, {
      query: { since: p.since, timeout: p.timeout, filter: p.filter, set_presence: p.setPresence },
      signal,
      retries: 0,
    }),

  messages: (roomId: string, from: string | undefined, limit: number, filter?: string) =>
    call<MessagesResponse>('GET', `${CS}/rooms/${enc(roomId)}/messages`, {
      query: { from, dir: 'b', limit, filter },
    }),

  send: (roomId: string, type: string, txnId: string, content: Json) =>
    call<{ event_id: string }>('PUT', `${CS}/rooms/${enc(roomId)}/send/${enc(type)}/${enc(txnId)}`, { body: content }),

  redact: (roomId: string, eventId: string, txnId: string, reason?: string) =>
    call<{ event_id: string }>('PUT', `${CS}/rooms/${enc(roomId)}/redact/${enc(eventId)}/${enc(txnId)}`, {
      body: reason ? { reason } : {},
    }),

  getState: <T = Json>(roomId: string, type: string, stateKey = '') =>
    call<T>('GET', `${CS}/rooms/${enc(roomId)}/state/${enc(type)}/${enc(stateKey)}`),

  putState: (roomId: string, type: string, stateKey: string, content: Json) =>
    call<{ event_id: string }>('PUT', `${CS}/rooms/${enc(roomId)}/state/${enc(type)}/${enc(stateKey)}`, {
      body: content,
    }),

  /** Leseposition setzen; eine private Lesebestätigung (m.read.private) sieht nur das eigene Konto. */
  readMarkers: (roomId: string, eventId: string, visible = true) =>
    call('POST', `${CS}/rooms/${enc(roomId)}/read_markers`, {
      body: { 'm.fully_read': eventId, [visible ? 'm.read' : 'm.read.private']: eventId },
    }),

  typing: (roomId: string, userId: string, typing: boolean) =>
    call('PUT', `${CS}/rooms/${enc(roomId)}/typing/${enc(userId)}`, {
      body: typing ? { typing: true, timeout: 20_000 } : { typing: false },
      retries: 0,
    }),

  join: (roomIdOrAlias: string) => call<{ room_id: string }>('POST', `${CS}/join/${enc(roomIdOrAlias)}`, { body: {} }),
  leave: (roomId: string) => call('POST', `${CS}/rooms/${enc(roomId)}/leave`, { body: {} }),
  forget: (roomId: string) => call('POST', `${CS}/rooms/${enc(roomId)}/forget`, { body: {} }),

  /** Einladung als Mitgliedschafts-Zustand – so kann eine Markierung für automatisches Beitreten mitgehen. */
  invite: (roomId: string, userId: string, extra: Json = {}) =>
    call('PUT', `${CS}/rooms/${enc(roomId)}/state/m.room.member/${enc(userId)}`, {
      body: { membership: 'invite', ...extra },
    }),
  kick: (roomId: string, userId: string, reason?: string) =>
    call('POST', `${CS}/rooms/${enc(roomId)}/kick`, { body: { user_id: userId, reason } }),
  ban: (roomId: string, userId: string, reason?: string) =>
    call('POST', `${CS}/rooms/${enc(roomId)}/ban`, { body: { user_id: userId, reason } }),
  unban: (roomId: string, userId: string) =>
    call('POST', `${CS}/rooms/${enc(roomId)}/unban`, { body: { user_id: userId } }),

  createRoom: (body: Json) => call<{ room_id: string }>('POST', `${CS}/createRoom`, { body }),

  publicRooms: (search: string, since?: string) =>
    call<{ chunk: PublicRoom[]; next_batch?: string; total_room_count_estimate?: number }>(
      'POST',
      `${CS}/publicRooms`,
      { body: { limit: 30, since, filter: search ? { generic_search_term: search } : undefined } },
    ),
  getDirectoryVisibility: (roomId: string) =>
    call<{ visibility: 'public' | 'private' }>('GET', `${CS}/directory/list/room/${enc(roomId)}`),
  setDirectoryVisibility: (roomId: string, visibility: 'public' | 'private') =>
    call('PUT', `${CS}/directory/list/room/${enc(roomId)}`, { body: { visibility } }),

  searchUsers: (term: string, limit = 20) =>
    call<{ results: UserDirectoryEntry[]; limited: boolean }>('POST', `${CS}/user_directory/search`, {
      body: { search_term: term, limit },
    }),

  getProfile: (userId: string) =>
    call<{ displayname?: string; avatar_url?: string }>('GET', `${CS}/profile/${enc(userId)}`),
  setDisplayName: (userId: string, displayname: string) =>
    call('PUT', `${CS}/profile/${enc(userId)}/displayname`, { body: { displayname } }),
  setAvatarUrl: (userId: string, avatar_url: string) =>
    call('PUT', `${CS}/profile/${enc(userId)}/avatar_url`, { body: { avatar_url } }),

  setPresence: (userId: string, presence: string, statusMsg: string) =>
    call('PUT', `${CS}/presence/${enc(userId)}/status`, { body: { presence, status_msg: statusMsg } }),

  /** Raum stummschalten: Raumregel ohne Aktionen – Erwähnungen benachrichtigen weiterhin (Override-Regeln). */
  muteRoom: (roomId: string) => call('PUT', `${CS}/pushrules/global/room/${enc(roomId)}`, { body: { actions: [] } }),
  deletePushRule: (kind: 'room' | 'override', ruleId: string) => call('DELETE', `${CS}/pushrules/global/${kind}/${enc(ruleId)}`),

  getAccountData: (userId: string, type: string) => call<Json>('GET', `${CS}/user/${enc(userId)}/account_data/${enc(type)}`),
  setAccountData: (userId: string, type: string, content: Json) =>
    call('PUT', `${CS}/user/${enc(userId)}/account_data/${enc(type)}`, { body: content }),

  /** Passwort ändern (interaktive Authentifizierung mit dem alten Passwort, andere Geräte bleiben angemeldet). */
  async changePassword(userId: string, oldPassword: string, newPassword: string) {
    let session: string | undefined;
    try {
      await call('POST', `${CS}/account/password`, { body: { new_password: newPassword, logout_devices: false } });
      return;
    } catch (err) {
      const data = (err as ApiError & { data?: Json }).data;
      if (!(err instanceof ApiError) || err.status !== 401 || !data || typeof data.session !== 'string') throw err;
      session = data.session;
    }
    try {
      await call('POST', `${CS}/account/password`, {
        body: {
          new_password: newPassword,
          logout_devices: false,
          auth: {
            type: 'm.login.password',
            identifier: { type: 'm.id.user', user: userId },
            password: oldPassword,
            session,
          },
        },
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.errcode === 'M_FORBIDDEN'))
        throw new ApiError(401, 'Das aktuelle Passwort ist falsch');
      throw err;
    }
  },

  logout: () => call('POST', `${CS}/logout`, { body: {}, retries: 0 }),

  turnServer: () =>
    call<{ uris?: string[]; username?: string; password?: string; ttl?: number }>('GET', `${CS}/voip/turnServer`, {
      retries: 0,
    }),

  sendToDevice: (type: string, txnId: string, messages: Record<string, Record<string, Json>>) =>
    call('PUT', `${CS}/sendToDevice/${enc(type)}/${enc(txnId)}`, { body: { messages } }),

  /** Anfragen der Verschlüsselung (Geräteschlüssel, Einmalschlüssel, Schlüsselsicherung) an Synapse. */
  crypto: <T = Json>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, query?: CallOptions['query']) =>
    call<T>(method, `${CS}${path}`, { body, query, retries: 1 }),

  mediaConfig: () => call<{ 'm.upload.size'?: number }>('GET', `${CS1}/media/config`, { retries: 0 }),

  search: (roomId: string, term: string, nextBatch?: string) =>
    call<{
      search_categories: {
        room_events?: {
          results?: { rank: number; result: import('./types').MatrixEvent }[];
          count?: number;
          next_batch?: string;
        };
      };
    }>('POST', `${CS}/search`, {
      query: { next_batch: nextBatch },
      body: {
        search_categories: {
          room_events: { search_term: term, order_by: 'recent', filter: { rooms: [roomId], limit: 20 } },
        },
      },
    }),

  upload: (file: Blob, filename: string, onProgress?: (f: number) => void, signal?: AbortSignal) =>
    uploadImpl(file, filename, onProgress, signal),

  /** Authentifizierter Mediendownload (Synapse mit enable_authenticated_media). */
  async media(mxc: string, thumb?: { width: number; height: number; method?: 'crop' | 'scale' }): Promise<Blob> {
    const m = /^mxc:\/\/([^/]+)\/([^/?#]+)$/.exec(mxc);
    if (!m) throw new ApiError(400, 'Ungültige Medienadresse');
    const path = thumb
      ? `${CS1}/media/thumbnail/${enc(m[1])}/${enc(m[2])}`
      : `${CS1}/media/download/${enc(m[1])}/${enc(m[2])}`;
    const resp = await call<Response>('GET', path, {
      raw: true,
      query: thumb
        ? { width: thumb.width, height: thumb.height, method: thumb.method ?? 'scale', allow_redirect: true }
        : { allow_redirect: true },
    });
    return resp.blob();
  },
};

/* ── Eigenes Backend ────────────────────────────────────────────────────── */

export interface CreateRoomRequest {
  name: string;
  topic?: string;
  visibility: 'public' | 'private';
  type?: 'voice' | 'text';
  retention_days?: number;
  /** Ende-zu-Ende-Verschlüsselung von Anfang an */
  encrypted?: boolean;
}

export const api = {
  login: (username: string, password: string) =>
    call<LoginResponse>('POST', '/api/auth/login', { body: { username, password }, auth: false, retries: 0 }),
  me: () => call<MeResponse>('GET', '/api/auth/me'),
  setDnd: (enabled: boolean) => call<{ dnd: boolean }>('PUT', '/api/auth/me/dnd', { body: { enabled } }),

  createRoom: (req: CreateRoomRequest) => call<{ room_id: string }>('POST', '/api/rooms', { body: req }),
  deleteRoom: (roomId: string) => call('DELETE', `/api/rooms/${enc(roomId)}`),

  colors: {
    list: () => call<Record<string, number>>('GET', '/api/colors'),
    /** null: wieder automatisch (aus der Benutzer-ID) */
    setMine: (hue: number | null) => call<{ hue: number | null }>('PUT', '/api/colors/me', { body: { hue } }),
  },

  emoji: {
    list: () => call<CustomEmoji[]>('GET', '/api/emoji'),
    upload: (shortcode: string, file: File) => {
      const form = new FormData();
      form.set('shortcode', shortcode);
      form.set('file', file);
      return call<CustomEmoji>('POST', '/api/emoji', { body: form });
    },
    remove: (id: string) => call('DELETE', `/api/emoji/${enc(id)}`),
  },

  push: {
    subscribe: (subscription: PushSubscriptionJSON, deviceName: string) =>
      call('POST', '/api/push/subscribe', { body: { subscription, device_name: deviceName } }),
    unsubscribe: (endpoint: string) => call('POST', '/api/push/unsubscribe', { body: { endpoint } }),
  },

  admin: {
    users: (search = '', from = '0') =>
      call<{ users: AdminUser[]; next: string | null; total: number }>('GET', '/api/admin/users', {
        query: { search, from },
      }),
    createUser: (body: { username: string; password: string; display_name: string; role: Role }) =>
      call<{ user_id: string }>('POST', '/api/admin/users', { body }),
    setRole: (userId: string, role: Role) =>
      call<{ role: Role; manual_role: Role }>('PUT', `/api/admin/users/${enc(userId)}/role`, { body: { role } }),
    deactivate: (userId: string) => call('POST', `/api/admin/users/${enc(userId)}/deactivate`, { body: {} }),
    resetPassword: (userId: string, password: string) =>
      call('POST', `/api/admin/users/${enc(userId)}/password`, { body: { password } }),
    settings: () => call<AdminSettings>('GET', '/api/admin/settings'),
    saveSettings: (body: Json) => call<AdminSettings>('PUT', '/api/admin/settings', { body }),
    testLdap: () => call<{ ok: boolean; message: string }>('POST', '/api/admin/ldap/test', { body: {} }),
  },
};
