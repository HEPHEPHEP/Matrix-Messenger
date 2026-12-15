import { type FormEvent, useEffect, useRef, useState } from 'react';
import { banMember, kickMember, openDirectChat, setAvatar, setDisplayName, setPowerLevel } from '../../lib/actions';
import { setAccountPrefs, setMyColor, setPushRegistered, setStatus } from '../../lib/client';
import { formatAgo, hueFor } from '../../lib/format';
import { mx } from '../../lib/http';
import {
  disablePush,
  enablePush,
  IS_DEMO,
  notificationsSupported,
  pushActive,
  pushSupported,
  requestNotificationPermission,
} from '../../lib/notify';
import { can, levelOf, memberAvatar, memberName, powerLevels } from '../../lib/room';
import { closeModal, confirmAction, errorToast, type Prefs, setPrefs, toast, useStore } from '../../store';
import { Avatar, displayUserId, ModalFrame, presenceLabel, Spinner, Tabs, Toggle } from '../common';
import { Icon } from '../Icon';
import { ProfileDevices, requestLogout, SecurityTab } from './SecurityModals';

type Tab = 'profile' | 'account' | 'appearance' | 'notifications' | 'privacy' | 'security';

export function SettingsModal({ tab: initial = 'profile' }: { tab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initial);
  const tabs: [Tab, string][] = [
    ['profile', 'Profil'],
    ['account', 'Konto'],
    ['appearance', 'Darstellung'],
    ['notifications', 'Benachrichtigungen'],
    ['privacy', 'Datenschutz'],
    ['security', 'Verschlüsselung'],
  ];
  return (
    <ModalFrame title="Einstellungen" wide className="tabbed-modal">
      <Tabs tabs={tabs} active={tab} onSelect={setTab} />
      <div className="tab-panel" role="tabpanel">
        {tab === 'profile' && <ProfileTab />}
        {tab === 'account' && <AccountTab />}
        {tab === 'appearance' && <AppearanceTab />}
        {tab === 'notifications' && <NotificationsTab />}
        {tab === 'privacy' && <PrivacyTab />}
        {tab === 'security' && <SecurityTab />}
      </div>
    </ModalFrame>
  );
}

function ProfileTab() {
  const profile = useStore((s) => s.profile);
  const me = useStore((s) => s.session?.userId ?? '');
  const status = useStore((s) => s.status);
  const [name, setName] = useState(profile.displayName);
  const [message, setMessage] = useState(status.message);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, 'success');
    } catch (err) {
      errorToast(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="form">
      <div className="settings-avatar">
        <Avatar mxc={profile.avatar} name={profile.displayName || me} id={me} size={80} />
        <div className="settings-avatar-actions">
          <button className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>Bild ändern</button>
          {profile.avatar && (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => setAvatar(null), 'Profilbild entfernt')}>
              Entfernen
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void run(() => setAvatar(f), 'Profilbild geändert');
          }}
        />
      </div>
      <form
        className="input-with-btn labeled"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && name.trim() !== profile.displayName) void run(() => setDisplayName(name.trim()), 'Name geändert');
        }}
      >
        <label className="field">
          <span>Anzeigename</span>
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="btn" disabled={busy || !name.trim() || name.trim() === profile.displayName}>Speichern</button>
      </form>
      <ColorPicker />
      <form
        className="input-with-btn labeled"
        onSubmit={(e) => {
          e.preventDefault();
          setStatus({ ...status, message: message.trim() });
          toast('Status gespeichert', 'success');
        }}
      >
        <label className="field">
          <span>Statusnachricht</span>
          <input value={message} maxLength={80} placeholder="z. B. Im Homeoffice" onChange={(e) => setMessage(e.target.value)} />
        </label>
        <button className="btn" disabled={message.trim() === status.message}>Speichern</button>
      </form>
      <dl className="info-list">
        <dt>Benutzer-ID</dt>
        <dd>
          <code>{me}</code>
        </dd>
      </dl>
    </div>
  );
}

/** Wählbare Farbtöne für Namen und Avatare */
const HUES: [number, string][] = [
  [0, 'Rot'],
  [20, 'Orange'],
  [40, 'Gelb'],
  [90, 'Gelbgrün'],
  [140, 'Grün'],
  [170, 'Türkis'],
  [195, 'Petrol'],
  [215, 'Blau'],
  [245, 'Indigo'],
  [270, 'Violett'],
  [295, 'Magenta'],
  [325, 'Pink'],
];

function ColorPicker() {
  const me = useStore((s) => s.session?.userId ?? '');
  const name = useStore((s) => s.profile.displayName) || me;
  const custom = useStore((s) => s.colors[me]);
  const [busy, setBusy] = useState(false);
  const hue = custom ?? hueFor(me);

  const choose = async (next: number | null) => {
    if (next === (custom ?? null)) return;
    setBusy(true);
    try {
      await setMyColor(next);
    } catch (err) {
      errorToast(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <span>Farbe</span>
      <div className="color-picker" role="radiogroup" aria-label="Farbe">
        <button
          type="button"
          role="radio"
          aria-checked={custom === undefined}
          className={`chip${custom === undefined ? ' active' : ''}`}
          disabled={busy}
          onClick={() => void choose(null)}
          title="Farbe wird aus deiner Benutzer-ID berechnet"
        >
          Automatisch
        </button>
        {HUES.map(([h, label]) => (
          <button
            key={h}
            type="button"
            role="radio"
            aria-checked={custom === h}
            aria-label={label}
            title={label}
            className="color-swatch"
            style={{ ['--hue' as string]: h }}
            disabled={busy}
            onClick={() => void choose(h)}
          >
            {custom === h && <Icon name="check" size={14} />}
          </button>
        ))}
      </div>
      <small className="muted">
        Gilt für deinen Namen in Unterhaltungen und dein Avatar ohne Bild – alle anderen sehen sie auch. Vorschau:{' '}
        <span className="msg-sender color-preview" style={{ ['--hue' as string]: hue }}>
          {name}
        </span>
      </small>
    </div>
  );
}

function AccountTab() {
  const me = useStore((s) => s.session?.userId ?? '');
  const info = useStore((s) => s.me);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const roleText = info?.role === 'admin' ? 'Administrator' : info?.role === 'moderator' ? 'Moderator' : 'Benutzer';

  const change = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (next.length < 8) return setError('Das neue Passwort muss mindestens 8 Zeichen lang sein.');
    if (next !== repeat) return setError('Die Passwörter stimmen nicht überein.');
    setBusy(true);
    try {
      await mx.changePassword(me, current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      toast('Passwort geändert – andere Geräte bleiben angemeldet', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passwort nicht geändert');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="form">
      <dl className="info-list">
        <dt>Rolle</dt>
        <dd>{roleText}</dd>
        <dt>Anmeldung</dt>
        <dd>{info?.auth_method === 'ldap' ? 'Firmenkonto (Active Directory)' : 'Lokales Konto'}</dd>
      </dl>
      {info?.auth_method === 'ldap' ? (
        <p className="muted">Das Passwort wird im Active Directory verwaltet und dort geändert.</p>
      ) : (
        <form className="form" onSubmit={change}>
          <h3>Passwort ändern</h3>
          <label className="field">
            <span>Aktuelles Passwort</span>
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <div className="field-row">
            <label className="field">
              <span>Neues Passwort</span>
              <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            </label>
            <label className="field">
              <span>Wiederholen</span>
              <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
            </label>
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions">
            <button className="btn btn-primary" disabled={busy || !current || !next || !repeat}>
              {busy ? <Spinner size={16} /> : 'Passwort ändern'}
            </button>
          </div>
        </form>
      )}
      <div className="danger-zone">
        <button className="btn btn-danger-outline" onClick={() => void requestLogout()}>
          <Icon name="logOut" size={16} /> Abmelden
        </button>
      </div>
    </div>
  );
}

function AppearanceTab() {
  const prefs = useStore((s) => s.prefs);
  const me = useStore((s) => s.session?.userId ?? '');
  const set = (patch: Partial<Prefs>) => setPrefs(patch);
  const themes: [Prefs['theme'], string, 'monitor' | 'sun' | 'moon'][] = [
    ['system', 'System', 'monitor'],
    ['light', 'Hell', 'sun'],
    ['dark', 'Dunkel', 'moon'],
  ];
  return (
    <div className="form">
      <div className="field">
        <span>Farbschema</span>
        <div className="segmented" role="radiogroup">
          {themes.map(([id, label, icon]) => (
            <button key={id} role="radio" aria-checked={prefs.theme === id} className={prefs.theme === id ? 'active' : ''} onClick={() => set({ theme: id })}>
              <Icon name={icon} size={16} /> {label}
            </button>
          ))}
        </div>
      </div>
      <Toggle checked={prefs.compact} onChange={(v) => set({ compact: v })} label="Kompakte Darstellung" hint="Kleinere Abstände und Avatare in Unterhaltungen" />
      <Toggle
        checked={prefs.coloredNames}
        onChange={(v) => set({ coloredNames: v })}
        label="Farbige Namen"
        hint="Namen in Unterhaltungen in der Farbe der Person. Ausgeschaltet stehen alle Namen in Schwarz, im dunklen Design in Weiß."
      />
      <Toggle
        checked={prefs.showUserId}
        onChange={(v) => set({ showUserId: v })}
        label="Benutzer-ID hinter dem Namen"
        hint={`Zeigt klein und grau die ID hinter dem Namen, z. B. „${displayUserId(me, false)}“`}
      />
      <Toggle
        checked={prefs.showServer}
        onChange={(v) => set({ showServer: v })}
        disabled={!prefs.showUserId}
        label="Benutzer-ID mit Server"
        hint={`Hängt den Server an, z. B. „${displayUserId(me, true)}“`}
      />
      <Toggle
        checked={prefs.roomPreview}
        onChange={(v) => set({ roomPreview: v })}
        label="Nachrichtenvorschau in der Seitenleiste"
        hint="Zeigt unter jedem Raum die letzte Nachricht. Ausgeschaltet steht nur der Name da."
      />
      <Toggle checked={prefs.markdown} onChange={(v) => set({ markdown: v })} label="Formatierung (Markdown)" hint="**fett**, *kursiv*, ~~unterstrichen~~, `Code`, > Zitate, Listen" />
      <Toggle checked={prefs.showReceipts} onChange={(v) => set({ showReceipts: v })} label="Lesebestätigungen anzeigen" hint="Kleine Avatare rechts neben der zuletzt gelesenen Nachricht" />
      <Toggle checked={prefs.enterToSend} onChange={(v) => set({ enterToSend: v })} label="Mit Enter senden" hint="Sonst mit Strg+Enter; Umschalt+Enter fügt immer eine neue Zeile ein" />
    </div>
  );
}

function PrivacyTab() {
  const dmReceipts = useStore((s) => s.accountPrefs.dmReceipts);
  const [busy, setBusy] = useState(false);
  const change = async (on: boolean) => {
    setBusy(true);
    try {
      await setAccountPrefs({ dmReceipts: on });
    } catch (err) {
      errorToast(err, 'Nicht gespeichert');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form">
      <Toggle
        checked={dmReceipts}
        disabled={busy}
        onChange={(v) => void change(v)}
        label="Lesebestätigungen in Direktnachrichten"
        hint="Ausgeschaltet sieht dein Gegenüber nicht, ob du eine Nachricht gelesen hast – und du siehst es bei anderen auch nicht. Gilt auf allen deinen Geräten."
      />
      <p className="muted small">In Räumen legen die Admins und Moderatoren des Raums in den Raumeinstellungen fest, ob es Lesebestätigungen gibt.</p>
    </div>
  );
}

function NotificationsTab() {
  const prefs = useStore((s) => s.prefs);
  const key = useStore((s) => s.me?.push_public_key ?? '');
  const [permission, setPermission] = useState(() => (notificationsSupported() ? Notification.permission : 'denied'));
  const [push, setPush] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void pushActive().then(setPush);
  }, []);

  const askPermission = async () => setPermission(await requestNotificationPermission());

  const togglePush = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) await enablePush(key);
      else await disablePush();
      setPush(on);
      setPushRegistered(on);
      setPermission(notificationsSupported() ? Notification.permission : 'denied');
      toast(on ? 'Push-Benachrichtigungen aktiviert' : 'Push-Benachrichtigungen deaktiviert', 'success');
    } catch (err) {
      errorToast(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="form">
      <Toggle
        checked={prefs.notifications}
        onChange={(v) => {
          setPrefs({ notifications: v });
          if (v && permission === 'default') void askPermission();
        }}
        label="Desktop-Benachrichtigungen"
        hint="Bei neuen Nachrichten, während der Messenger im Hintergrund geöffnet ist"
      />
      {prefs.notifications && permission !== 'granted' && (
        <div className="notice">
          {permission === 'denied' ? (
            <>Benachrichtigungen sind im Browser blockiert. Bitte in den Website-Einstellungen erlauben.</>
          ) : (
            <>
              Der Browser muss Benachrichtigungen noch erlauben.{' '}
              <button className="link-btn" onClick={() => void askPermission()}>Jetzt erlauben</button>
            </>
          )}
        </div>
      )}
      <Toggle checked={prefs.sound} onChange={(v) => setPrefs({ sound: v })} label="Hinweiston" hint="Kurzer Ton bei neuen Nachrichten in anderen Räumen" />
      {pushSupported() ? (
        <Toggle
          checked={!!push}
          disabled={busy || push === null || !key}
          onChange={(v) => void togglePush(v)}
          label="Push-Benachrichtigungen"
          hint={key ? 'Auch wenn der Messenger geschlossen ist (auf diesem Gerät)' : 'Auf dem Server nicht eingerichtet'}
        />
      ) : (
        <p className="muted">{IS_DEMO ? 'Push-Benachrichtigungen sind in der Demo nicht verfügbar.' : 'Dieser Browser unterstützt keine Push-Benachrichtigungen.'}</p>
      )}
    </div>
  );
}

/* ── Profilkarte ────────────────────────────────────────────────────────── */

export function ProfileModal({ userId, roomId }: { userId: string; roomId?: string }) {
  const me = useStore((s) => s.session?.userId ?? '');
  const room = useStore((s) => (roomId ? s.rooms[roomId] : undefined));
  const presence = useStore((s) => s.presence[userId]);
  const [profile, setProfile] = useState<{ displayname?: string; avatar_url?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    mx.getProfile(userId).then(setProfile).catch(() => setProfile({}));
  }, [userId]);

  const name = (room && memberName(room, userId)) || profile?.displayname || userId;
  const avatar = (room && memberAvatar(room, userId)) || profile?.avatar_url;
  const pl = powerLevels(room);
  const theirLevel = levelOf(pl, userId);
  const myLevel = levelOf(pl, me);
  const membership = room?.state['m.room.member']?.[userId]?.content.membership;
  const inRoom = membership === 'join' || membership === 'invite';
  const canChangeLevel = !!room && userId !== me && myLevel > theirLevel && myLevel >= Number(pl.events?.['m.room.power_levels'] ?? pl.state_default ?? 50);
  const canKick = !!room && inRoom && userId !== me && can(room, me, 'kick') && myLevel > theirLevel;
  const canBan = !!room && userId !== me && can(room, me, 'ban') && myLevel > theirLevel && membership !== 'ban';

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, 'success');
    } catch (err) {
      errorToast(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame title="Profil">
      <div className="profile-card">
        <Avatar mxc={avatar} name={name} id={userId} size={96} presence={presence?.presence} />
        <h3>{name}</h3>
        <code className="muted">{userId}</code>
        <p className="presence-line">
          <span className={`presence-swatch presence-${presence?.presence ?? 'offline'}`} />
          <span>
            {presenceLabel(presence)}
            {(presence?.presence === 'unavailable' || presence?.presence === 'offline') &&
              presence.lastActiveAgo !== undefined &&
              ` · zuletzt aktiv ${formatAgo(presence.lastActiveAgo + (Date.now() - presence.receivedAt))}`}
          </span>
        </p>
        {presence?.statusMsg && <p className="status-msg">„{presence.statusMsg}“</p>}
        <div className="profile-actions">
          {userId !== me ? (
            <button className="btn btn-primary" disabled={busy} onClick={() => void openDirectChat(userId).catch(errorToast)}>
              <Icon name="message" size={16} /> Nachricht senden
            </button>
          ) : (
            <button className="btn" onClick={() => useStore.setState({ modal: { kind: 'settings', tab: 'profile' } })}>
              <Icon name="edit" size={16} /> Profil bearbeiten
            </button>
          )}
        </div>
        {room && inRoom && (canChangeLevel || canKick || canBan) && (
          <div className="profile-admin">
            {canChangeLevel && (
              <label className="field">
                <span>Rolle in diesem Raum</span>
                <select
                  value={theirLevel >= 100 ? 100 : theirLevel >= 50 ? 50 : 0}
                  disabled={busy}
                  onChange={(e) => {
                    const level = Number(e.target.value);
                    if (level > myLevel) return toast('Du kannst keine höhere Rolle als deine eigene vergeben', 'error');
                    const apply = () => run(() => setPowerLevel(room.id, userId, level), 'Rolle geändert');
                    if (level >= myLevel) {
                      confirmAction({
                        title: 'Gleiche Rolle vergeben',
                        message: `${name} erhält dieselbe Rolle wie du. Das kannst du danach nicht mehr rückgängig machen.`,
                        confirmLabel: 'Vergeben',
                        onConfirm: apply,
                      });
                    } else void apply();
                  }}
                >
                  <option value={0}>Mitglied</option>
                  <option value={50}>Moderator</option>
                  <option value={100}>Admin</option>
                </select>
              </label>
            )}
            <div className="profile-admin-buttons">
              {canKick && (
                <button
                  className="btn btn-danger-outline btn-sm"
                  disabled={busy}
                  onClick={() =>
                    confirmAction({
                      title: 'Aus dem Raum entfernen',
                      message: `${name} wird aus dem Raum entfernt und kann über eine neue Einladung zurückkehren.`,
                      confirmLabel: 'Entfernen',
                      danger: true,
                      onConfirm: () => kickMember(room.id, userId).then(() => closeModal()),
                    })
                  }
                >
                  Entfernen
                </button>
              )}
              {canBan && (
                <button
                  className="btn btn-danger btn-sm"
                  disabled={busy}
                  onClick={() =>
                    confirmAction({
                      title: 'Sperren',
                      message: `${name} wird entfernt und kann dem Raum nicht wieder beitreten.`,
                      confirmLabel: 'Sperren',
                      danger: true,
                      onConfirm: () => banMember(room.id, userId).then(() => closeModal()),
                    })
                  }
                >
                  Sperren
                </button>
              )}
            </div>
          </div>
        )}
        <ProfileDevices userId={userId} />
      </div>
    </ModalFrame>
  );
}
