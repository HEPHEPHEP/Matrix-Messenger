import { Fragment, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadEmoji } from '../../lib/client';
import { formatShort } from '../../lib/format';
import { api } from '../../lib/http';
import type { AdminSettings, AdminUser, Role } from '../../lib/types';
import { confirmAction, errorToast, setState, toast, useStore } from '../../store';
import { Avatar, ModalFrame, Spinner, Tabs, Toggle } from '../common';
import { Icon } from '../Icon';

type Tab = 'users' | 'settings' | 'ldap' | 'emoji';

const ROLE_LABEL: Record<Role, string> = { user: 'Benutzer', moderator: 'Moderator', admin: 'Administrator' };

export function AdminModal({ tab: initial }: { tab?: Tab }) {
  const role = useStore((s) => s.me?.role ?? 'user');
  const isAdmin = role === 'admin';
  const [tab, setTab] = useState<Tab>(isAdmin ? initial ?? 'users' : 'emoji');
  const tabs: [Tab, string][] = isAdmin
    ? [
        ['users', 'Benutzer'],
        ['settings', 'Einstellungen'],
        ['ldap', 'Active Directory'],
        ['emoji', 'Emojis'],
      ]
    : [['emoji', 'Emojis']];
  return (
    <ModalFrame title={isAdmin ? 'Verwaltung' : 'Emojis verwalten'} wide className="tabbed-modal">
      {tabs.length > 1 && (
        <Tabs tabs={tabs} active={tab} onSelect={setTab} />
      )}
      <div className="tab-panel" role="tabpanel">
        {tab === 'users' && isAdmin && <UsersTab />}
        {tab === 'settings' && isAdmin && <SettingsTab />}
        {tab === 'ldap' && isAdmin && <LdapTab />}
        {tab === 'emoji' && <EmojiTab />}
      </div>
    </ModalFrame>
  );
}

/* ── Benutzer ───────────────────────────────────────────────────────────── */

function UsersTab() {
  const me = useStore((s) => s.session?.userId ?? '');
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [total, setTotal] = useState(0);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.admin.users(search.trim());
      setUsers(res.users);
      setTotal(res.total);
    } catch (err) {
      errorToast(err, 'Benutzer konnten nicht geladen werden');
      setUsers([]);
    }
  }, [search]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  const run = async (userId: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(userId);
    try {
      await fn();
      toast(ok, 'success');
      await load();
    } catch (err) {
      errorToast(err);
    } finally {
      setBusy(null);
    }
  };

  const changeRole = (u: AdminUser, role: Role) =>
    run(u.user_id, async () => {
      const res = await api.admin.setRole(u.user_id, role);
      if (u.user_id === me) setState((s) => (s.me ? { me: { ...s.me, role: res.role } } : {}));
    }, `Rolle von ${u.displayname || u.user_id} geändert`);

  const resetPassword = (u: AdminUser) => {
    if (newPassword.length < 8) return toast('Das Passwort muss mindestens 8 Zeichen lang sein', 'error');
    void run(u.user_id, () => api.admin.resetPassword(u.user_id, newPassword), 'Passwort zurückgesetzt – alle Geräte wurden abgemeldet').then(() => {
      setResetFor(null);
      setNewPassword('');
    });
  };

  const deactivate = (u: AdminUser) =>
    confirmAction({
      title: 'Konto deaktivieren',
      message: `${u.displayname || u.user_id} wird abgemeldet und kann sich nicht mehr anmelden. Das lässt sich nicht rückgängig machen.`,
      confirmLabel: 'Deaktivieren',
      danger: true,
      onConfirm: async () => {
        await api.admin.deactivate(u.user_id);
        toast('Konto deaktiviert', 'success');
        setState({ modal: { kind: 'admin', tab: 'users' } });
      },
    });

  return (
    <div className="form">
      <div className="toolbar-row">
        <div className="search-input grow">
          <Icon name="search" size={16} />
          <input type="search" placeholder="Benutzer suchen" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn btn-primary" onClick={() => setCreating((c) => !c)}>
          <Icon name="userPlus" size={16} /> Neuer Benutzer
        </button>
      </div>
      {creating && <CreateUser onDone={() => { setCreating(false); void load(); }} />}
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Benutzer</th>
              <th>Rolle</th>
              <th>Anmeldung</th>
              <th>Zuletzt</th>
              <th aria-label="Aktionen" />
            </tr>
          </thead>
          <tbody>
            {users === null && (
              <tr><td colSpan={5} className="center"><Spinner /></td></tr>
            )}
            {users?.map((u) => (
              <Fragment key={u.user_id}>
              <tr className={u.deactivated ? 'inactive' : ''}>
                <td>
                  <span className="user-cell">
                    <Avatar mxc={u.avatar_url || undefined} name={u.displayname || u.user_id} id={u.user_id} size={30} />
                    <span>
                      <strong>{u.displayname || u.user_id}</strong>
                      <small>{u.user_id}{u.deactivated ? ' · deaktiviert' : ''}</small>
                    </span>
                  </span>
                </td>
                <td>
                  <select value={u.manual_role} disabled={u.deactivated || busy === u.user_id} onChange={(e) => void changeRole(u, e.target.value as Role)} aria-label="Rolle">
                    {(['user', 'moderator', 'admin'] as Role[]).map((r) => (
                      <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                    ))}
                  </select>
                  {u.ldap_role && u.ldap_role !== 'user' && <small className="muted block">AD-Gruppe: {ROLE_LABEL[u.ldap_role]}</small>}
                </td>
                <td>{u.auth_method === 'ldap' ? 'Active Directory' : 'Lokal'}</td>
                <td>{u.last_login ? formatShort(u.last_login * 1000) : '–'}</td>
                <td className="actions-cell">
                  {!u.deactivated && u.auth_method !== 'ldap' && (
                    <button className="icon-btn" title="Passwort zurücksetzen" aria-label="Passwort zurücksetzen" disabled={busy === u.user_id} onClick={() => { setResetFor(resetFor === u.user_id ? null : u.user_id); setNewPassword(''); }}>
                      <Icon name="key" size={16} />
                    </button>
                  )}
                  {!u.deactivated && u.user_id !== me && (
                    <button className="icon-btn danger" title="Deaktivieren" aria-label="Deaktivieren" disabled={busy === u.user_id} onClick={() => deactivate(u)}>
                      <Icon name="ban" size={16} />
                    </button>
                  )}
                </td>
              </tr>
              {resetFor === u.user_id && (
                <tr className="inline-row">
                  <td colSpan={5}>
                    <form className="input-with-btn" onSubmit={(e) => { e.preventDefault(); resetPassword(u); }}>
                      <input type="password" autoFocus autoComplete="new-password" placeholder={`Neues Passwort für ${u.displayname || u.user_id} (mind. 8 Zeichen)`} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
                      <button className="btn btn-primary" disabled={busy === u.user_id || newPassword.length < 8}>Setzen</button>
                      <button type="button" className="btn btn-ghost" onClick={() => setResetFor(null)}>Abbrechen</button>
                    </form>
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {users && <p className="muted small">{total} {total === 1 ? 'Konto' : 'Konten'} insgesamt</p>}
    </div>
  );
}

function CreateUser({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { user_id } = await api.admin.createUser({ username, password, display_name: displayName, role });
      toast(`${user_id} angelegt`, 'success');
      onDone();
    } catch (err) {
      errorToast(err, 'Benutzer nicht angelegt');
      setBusy(false);
    }
  };
  return (
    <form className="inline-card form" onSubmit={submit}>
      <div className="field-row">
        <label className="field">
          <span>Benutzername</span>
          <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder="z. B. lea.schmidt" autoCapitalize="none" />
        </label>
        <label className="field">
          <span>Anzeigename</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="z. B. Lea Schmidt" />
        </label>
      </div>
      <div className="field-row">
        <label className="field">
          <span>Startpasswort</span>
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="mindestens 8 Zeichen" />
        </label>
        <label className="field">
          <span>Rolle</span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {(['user', 'moderator', 'admin'] as Role[]).map((r) => (
              <option key={r} value={r}>{ROLE_LABEL[r]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onDone}>Abbrechen</button>
        <button className="btn btn-primary" disabled={busy || !username.trim() || password.length < 8}>
          {busy ? <Spinner size={16} /> : 'Anlegen'}
        </button>
      </div>
    </form>
  );
}

/* ── Allgemeine Einstellungen ───────────────────────────────────────────── */

function useAdminSettings() {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  useEffect(() => {
    api.admin.settings().then(setSettings).catch((err) => errorToast(err, 'Einstellungen nicht geladen'));
  }, []);
  const save = async (patch: Record<string, unknown>, ok = 'Gespeichert') => {
    try {
      const next = await api.admin.saveSettings(patch);
      setSettings(next);
      setState((s) => (s.me ? { me: { ...s.me, settings: { allow_room_creation: next.allow_room_creation, deleted_display: next.deleted_display, page_size: next.page_size } } } : {}));
      toast(ok, 'success');
      return true;
    } catch (err) {
      errorToast(err);
      return false;
    }
  };
  return { settings, save };
}

function SettingsTab() {
  const { settings, save } = useAdminSettings();
  const [pageSize, setPageSize] = useState<number | null>(null);
  if (!settings) return <div className="center"><Spinner /></div>;
  return (
    <div className="form">
      <Toggle
        checked={settings.allow_room_creation}
        onChange={(v) => void save({ allow_room_creation: v })}
        label="Benutzer dürfen Räume anlegen"
        hint="Sonst können nur Moderatoren und Administratoren neue Gruppen und Sprachkanäle erstellen"
      />
      <Toggle
        checked={settings.deleted_display === 'placeholder'}
        onChange={(v) => void save({ deleted_display: v ? 'placeholder' : 'hide' })}
        label="Gelöschte Nachrichten als Hinweis anzeigen"
        hint="Sonst werden gelöschte Nachrichten ganz ausgeblendet"
      />
      <form
        className="input-with-btn labeled"
        onSubmit={(e) => {
          e.preventDefault();
          if (pageSize) void save({ page_size: pageSize });
        }}
      >
        <label className="field">
          <span>Nachrichten pro Nachladen</span>
          <input type="number" min={10} max={200} value={pageSize ?? settings.page_size} onChange={(e) => setPageSize(Number(e.target.value))} />
        </label>
        <button className="btn" disabled={!pageSize || pageSize === settings.page_size}>Speichern</button>
      </form>
    </div>
  );
}

/* ── Active Directory ───────────────────────────────────────────────────── */

function LdapTab() {
  const { settings, save } = useAdminSettings();
  const [form, setForm] = useState<Record<string, string>>({});
  const [password, setPassword] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!settings) return;
    const l = settings.ldap;
    setForm({ server: l.server, domain: l.domain, base_dn: l.base_dn, bind_user: l.bind_user, admin_group: l.admin_group, moderator_group: l.moderator_group });
  }, [settings]);

  if (!settings) return <div className="center"><Spinner /></div>;

  const field = (key: string, label: string, placeholder: string) => (
    <label className="field">
      <span>{label}</span>
      <input value={form[key] ?? ''} placeholder={placeholder} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} autoCapitalize="none" spellCheck={false} />
    </label>
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await save({ ldap: { ...form, ...(password ? { bind_password: password } : {}) } }, 'Active-Directory-Einstellungen gespeichert');
    if (ok) setPassword('');
  };

  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      setResult(await api.admin.testLdap());
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <p className="muted">
        Ist ein Server eingetragen, melden sich Benutzer mit ihrem Firmenkonto an. Konten werden beim ersten Anmelden angelegt; die Rolle ergibt sich aus den Gruppen.
        {settings.ldap.enabled ? ' Status: aktiv.' : ' Status: nicht eingerichtet.'}
      </p>
      <div className="field-row">
        {field('server', 'Server', 'ldaps://dc01.firma.local')}
        {field('domain', 'Domäne (NetBIOS)', 'FIRMA')}
      </div>
      {field('base_dn', 'Basis-DN', 'DC=firma,DC=local')}
      <div className="field-row">
        {field('bind_user', 'Dienstkonto (optional)', 'svc-matrix')}
        <label className="field">
          <span>Passwort des Dienstkontos</span>
          <input type="password" autoComplete="new-password" value={password} placeholder={settings.ldap.has_bind_password ? '•••••••• (gespeichert)' : ''} onChange={(e) => setPassword(e.target.value)} />
        </label>
      </div>
      <div className="field-row">
        {field('admin_group', 'Gruppe für Administratoren', 'matrix-admins')}
        {field('moderator_group', 'Gruppe für Moderatoren', 'matrix-moderators')}
      </div>
      {result && <div className={`notice ${result.ok ? 'notice-success' : 'notice-error'}`}>{result.message}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={() => void test()} disabled={testing}>
          {testing ? <Spinner size={16} /> : 'Verbindung testen'}
        </button>
        <button className="btn btn-primary">Speichern</button>
      </div>
    </form>
  );
}

/* ── Eigene Emojis ──────────────────────────────────────────────────────── */

function EmojiTab() {
  const emoji = useStore((s) => s.emoji);
  const me = useStore((s) => s.session?.userId ?? '');
  const role = useStore((s) => s.me?.role ?? 'user');
  const [shortcode, setShortcode] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const upload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    try {
      await api.emoji.upload(shortcode, file);
      await loadEmoji();
      setShortcode('');
      setFile(null);
      toast('Emoji hinzugefügt', 'success');
    } catch (err) {
      errorToast(err, 'Emoji nicht hinzugefügt');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api.emoji.remove(id);
      await loadEmoji();
    } catch (err) {
      errorToast(err);
    }
  };

  return (
    <div className="form">
      <form className="emoji-upload" onSubmit={upload}>
        <button type="button" className="emoji-drop" onClick={() => fileRef.current?.click()}>
          {preview ? <img src={preview} alt="" /> : <Icon name="image" size={24} />}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/gif,image/webp,image/jpeg"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            e.target.value = '';
            setFile(f);
            if (f && !shortcode) setShortcode(f.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_+-]/g, '_').slice(0, 32));
          }}
        />
        <label className="field grow">
          <span>Kürzel</span>
          <input value={shortcode} onChange={(e) => setShortcode(e.target.value)} placeholder="z. B. daumen_hoch" />
        </label>
        <button className="btn btn-primary" disabled={busy || !file || shortcode.replace(/:/g, '').length < 2}>
          {busy ? <Spinner size={16} /> : 'Hinzufügen'}
        </button>
      </form>
      <p className="muted small">PNG, GIF, WebP oder JPEG, höchstens 1 MB und 512 × 512 Pixel. Im Chat mit :kürzel: verwenden.</p>
      <ul className="emoji-admin-list">
        {emoji.map((e) => (
          <li key={e.id}>
            <img src={e.url} alt="" />
            <code>:{e.shortcode}:</code>
            {(role === 'admin' || e.uploaded_by === me) && (
              <button className="icon-btn danger" onClick={() => void remove(e.id)} title="Löschen" aria-label={`:${e.shortcode}: löschen`}>
                <Icon name="trash" size={15} />
              </button>
            )}
          </li>
        ))}
        {!emoji.length && <li className="muted">Noch keine eigenen Emojis.</li>}
      </ul>
    </div>
  );
}

