/** Verschlüsselung: Einstellungen (Gerät, Schlüsselsicherung), Wiederherstellungsschlüssel und Abmelde-Warnung. */
import { useEffect, useState } from 'react';
import { logout } from '../../lib/client';
import {
  type DeviceInfo,
  devicesOf,
  restoreBackup,
  retryEvents,
  setupBackup,
  unsavedKeyCount,
} from '../../lib/crypto';
import { IS_DEMO } from '../../lib/notify';
import type { MatrixEvent } from '../../lib/types';
import { closeModal, confirmAction, errorToast, getState, openModal, toast, useStore } from '../../store';
import { ModalFrame, Spinner } from '../common';
import { Icon } from '../Icon';

/** Abmelden – mit Warnung, wenn dabei Schlüssel verloren gingen. */
export async function requestLogout() {
  const unsaved = await unsavedKeyCount();
  if (unsaved === 0) return logout();
  const active = getState().crypto.backup === 'active';
  confirmAction({
    title: 'Wirklich abmelden?',
    message: active
      ? 'Ein Teil der Schlüssel dieses Geräts ist noch nicht gesichert. Warte einen Moment und versuche es dann noch einmal, sonst kannst du manche verschlüsselte Nachrichten später nicht mehr lesen.'
      : 'Du hast keine Schlüsselsicherung eingerichtet. Nach dem Abmelden kannst du deine verschlüsselten Nachrichten auf keinem Gerät mehr lesen. Richte vorher unter Einstellungen → Verschlüsselung die Schlüsselsicherung ein.',
    confirmLabel: 'Trotzdem abmelden',
    danger: true,
    onConfirm: () => logout(),
  });
}

/** Alle noch nicht lesbaren Events erneut entschlüsseln (nach dem Wiederherstellen). */
function retryAll() {
  const items: { roomId: string; ev: MatrixEvent }[] = [];
  for (const [roomId, tl] of Object.entries(getState().timelines)) {
    for (const ev of tl.events) if (ev.type === 'm.room.encrypted') items.push({ roomId, ev });
    for (const edits of Object.values(tl.relations.edits)) {
      for (const ev of edits) if (ev.type === 'm.room.encrypted') items.push({ roomId, ev });
    }
  }
  void retryEvents(items);
}

/* ── Einstellungen → Verschlüsselung ─────────────────────────────────────── */

export function SecurityTab() {
  const crypto = useStore((s) => s.crypto);
  const session = useStore((s) => s.session);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);

  useEffect(() => {
    if (crypto.status !== 'ready' || !session) return;
    let alive = true;
    devicesOf(session.userId).then(
      (list) => alive && setDevices(list),
      () => alive && setDevices([]),
    );
    return () => {
      alive = false;
    };
  }, [crypto.status, session]);

  if (crypto.status === 'loading' || crypto.status === 'off') {
    return (
      <div className="form">
        <p className="muted">
          <Spinner size={16} /> Verschlüsselung wird geladen …
        </p>
      </div>
    );
  }
  if (crypto.status === 'failed') {
    return (
      <div className="form">
        <p className="notice notice-error">
          <Icon name="alert" size={16} /> Die Verschlüsselung konnte auf diesem Gerät nicht gestartet werden. Verschlüsselte Räume lassen sich hier
          weder lesen noch beschreiben. Ein aktueller Browser behebt das meist; im privaten Modus fehlt manchmal der nötige Speicher.
        </p>
      </div>
    );
  }

  const others = (devices ?? []).filter((d) => !d.current);
  return (
    <div className="form security-tab">
      <section className="settings-section">
        <h3>
          <Icon name="shield" size={18} /> Ende-zu-Ende-Verschlüsselung
        </h3>
        <p className="muted small">
          Direktnachrichten und verschlüsselte Räume kann nur lesen, wer Mitglied ist – auch der Server sieht nur Geheimtext. Die Schlüssel dazu
          liegen auf deinen Geräten.
        </p>
        <div className="key-value">
          <span>Dieses Gerät</span>
          <code>{session?.deviceId}</code>
          <span>Fingerabdruck</span>
          <code className="fingerprint">{crypto.fingerprint}</code>
        </div>
        <p className="muted small">
          Den Fingerabdruck kannst du mit dem vergleichen, was andere in deinem Profil sehen – stimmt er überein, sprechen sie wirklich mit diesem
          Gerät.
        </p>
      </section>

      <section className="settings-section">
        <h3>
          <Icon name="key" size={18} /> Schlüsselsicherung
        </h3>
        <BackupStatus />
      </section>

      <section className="settings-section">
        <h3>
          <Icon name="monitor" size={18} /> Deine anderen Geräte
        </h3>
        {devices === null ? (
          <Spinner size={16} />
        ) : others.length === 0 ? (
          <p className="muted small">Du bist nur auf diesem Gerät angemeldet.</p>
        ) : (
          <ul className="device-list">
            {others.map((d) => (
              <li key={d.deviceId}>
                <span className="device-name">{d.name || 'Unbenanntes Gerät'}</span>
                <code>{d.deviceId}</code>
                {d.fingerprint && <code className="fingerprint">{d.fingerprint}</code>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function BackupStatus() {
  const backup = useStore((s) => s.crypto.backup);
  const replace = () =>
    confirmAction({
      title: 'Neuen Wiederherstellungsschlüssel erstellen?',
      message:
        'Es wird eine neue Schlüsselsicherung angelegt. Der bisherige Wiederherstellungsschlüssel funktioniert danach nicht mehr; Schlüssel, die nur in der alten Sicherung lagen, sind nicht mehr erreichbar.',
      confirmLabel: 'Neu erstellen',
      danger: true,
      onConfirm: () => openModal({ kind: 'recoveryKey', mode: 'setup' }),
    });
  switch (backup) {
    case 'unknown':
      return (
        <p className="muted small">
          <Spinner size={14} /> Wird geprüft …
        </p>
      );
    case 'none':
      return (
        <>
          <p className="notice notice-warn">
            <Icon name="alert" size={16} /> Noch nicht eingerichtet. Ohne Sicherung kannst du verschlüsselte Nachrichten nach dem Abmelden oder auf
            einem neuen Gerät nicht mehr lesen.
          </p>
          <div className="form-actions start">
            <button className="btn btn-primary" onClick={() => openModal({ kind: 'recoveryKey', mode: 'setup' })}>
              <Icon name="key" size={16} /> Schlüsselsicherung einrichten
            </button>
          </div>
        </>
      );
    case 'locked':
      return (
        <>
          <p className="notice notice-warn">
            <Icon name="lock" size={16} /> Es gibt eine Sicherung, sie ist auf diesem Gerät aber noch nicht entsperrt. Gib deinen
            Wiederherstellungsschlüssel ein, um ältere verschlüsselte Nachrichten zu lesen.
          </p>
          <div className="form-actions start">
            <button className="btn btn-primary" onClick={() => openModal({ kind: 'recoveryKey', mode: 'restore' })}>
              <Icon name="key" size={16} /> Wiederherstellungsschlüssel eingeben
            </button>
            <button className="btn btn-ghost" onClick={replace}>
              Schlüssel verloren?
            </button>
          </div>
        </>
      );
    case 'active':
      return (
        <>
          <p className="notice notice-success">
            <Icon name="check" size={16} /> Aktiv. Neue Schlüssel dieses Geräts werden verschlüsselt auf dem Server gesichert; lesen kann sie nur,
            wer den Wiederherstellungsschlüssel hat.
          </p>
          <div className="form-actions start">
            <button className="btn btn-ghost" onClick={replace}>
              Neuen Wiederherstellungsschlüssel erstellen
            </button>
          </div>
        </>
      );
  }
}

/* ── Geräte im Profil ────────────────────────────────────────────────────── */

export function ProfileDevices({ userId }: { userId: string }) {
  const ready = useStore((s) => s.crypto.status === 'ready');
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);

  useEffect(() => {
    if (!open || !ready) return;
    let alive = true;
    devicesOf(userId).then(
      (list) => alive && setDevices(list),
      () => alive && setDevices([]),
    );
    return () => {
      alive = false;
    };
  }, [open, ready, userId]);

  if (!ready) return null;
  return (
    <details className="profile-devices" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <Icon name="shield" size={14} /> Geräte und Fingerabdrücke
      </summary>
      {devices === null ? (
        <Spinner size={16} />
      ) : devices.length === 0 ? (
        <p className="muted small">Keine Geräte mit Verschlüsselung bekannt.</p>
      ) : (
        <ul className="device-list">
          {devices.map((d) => (
            <li key={d.deviceId}>
              <span className="device-name">
                {d.name || 'Unbenanntes Gerät'}
                {d.current && ' (dieses Gerät)'}
              </span>
              <code>{d.deviceId}</code>
              {d.fingerprint && <code className="fingerprint">{d.fingerprint}</code>}
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">
        Vergleicht die Fingerabdrücke persönlich oder über einen anderen Weg. Stimmen sie überein, liest niemand dazwischen mit.
      </p>
    </details>
  );
}

/* ── Wiederherstellungsschlüssel ─────────────────────────────────────────── */

export function RecoveryKeyModal({ mode }: { mode: 'setup' | 'restore' }) {
  return mode === 'setup' ? <SetupBackup /> : <RestoreBackup />;
}

function SetupBackup() {
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      setKey(await setupBackup());
    } catch (err) {
      errorToast(err, 'Schlüsselsicherung nicht eingerichtet');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      toast('Wiederherstellungsschlüssel kopiert', 'success');
      setSaved(true);
    } catch {
      toast('Kopieren nicht möglich – bitte den Schlüssel markieren und kopieren', 'error');
    }
  };

  const download = () => {
    if (!key) return;
    const text = `Wiederherstellungsschlüssel für den Matrix Messenger\n\n${key}\n\nGut aufbewahren und niemandem geben. Wer ihn hat, kann deine verschlüsselten Nachrichten lesen.\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wiederherstellungsschluessel.txt';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSaved(true);
  };

  if (!key) {
    return (
      <ModalFrame
        title="Schlüsselsicherung einrichten"
        footer={
          <>
            <button className="btn btn-ghost" onClick={closeModal}>
              Abbrechen
            </button>
            <button className="btn btn-primary" onClick={() => void create()} disabled={busy}>
              {busy ? <Spinner size={16} /> : 'Wiederherstellungsschlüssel erstellen'}
            </button>
          </>
        }
      >
        <p>
          Die Schlüssel zu deinen verschlüsselten Nachrichten werden verschlüsselt auf dem Server abgelegt. Entsperren lässt sich diese Sicherung
          nur mit deinem <strong>Wiederherstellungsschlüssel</strong> – den bekommst du gleich angezeigt.
        </p>
        <p className="muted small">
          Du brauchst ihn, wenn du dich auf einem neuen Gerät anmeldest oder dich abgemeldet hast. Der Server und die Administratoren kennen ihn
          nicht; geht er verloren, kann ihn niemand wiederherstellen.
        </p>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title="Dein Wiederherstellungsschlüssel"
      onClose={() => (saved ? closeModal() : toast('Bitte zuerst den Schlüssel sichern und das Häkchen setzen', 'error'))}
      footer={
        <button className="btn btn-primary" onClick={closeModal} disabled={!saved}>
          Fertig
        </button>
      }
    >
      <p>Bewahre ihn sicher auf, z. B. in einem Passwort-Manager. Er wird nur dieses eine Mal angezeigt.</p>
      <code className="recovery-key" aria-label="Wiederherstellungsschlüssel">
        {key}
      </code>
      <div className="form-actions start">
        <button className="btn" onClick={() => void copy()}>
          <Icon name="copy" size={16} /> Kopieren
        </button>
        <button className="btn" onClick={download}>
          <Icon name="download" size={16} /> Als Datei speichern
        </button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        Ich habe den Schlüssel sicher aufbewahrt
      </label>
      {IS_DEMO && <p className="muted small">In der Demo ist das ein echter, zufällig erzeugter Schlüssel – er schützt aber nur Beispieldaten.</p>}
    </ModalFrame>
  );
}

function RestoreBackup() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const { imported, total } = await restoreBackup(text, (done, all) => setProgress({ done, total: all }));
      retryAll();
      closeModal();
      toast(total ? `${imported} von ${total} Schlüsseln wiederhergestellt` : 'Sicherung entsperrt – sie enthält noch keine Schlüssel', 'success', 6000);
    } catch (err) {
      setError((err as Error).message || 'Wiederherstellung fehlgeschlagen');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <ModalFrame
      title="Verschlüsselte Nachrichten entsperren"
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeModal}>
            Abbrechen
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || !text.trim()}>
            {busy ? <Spinner size={16} /> : 'Entsperren'}
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Wiederherstellungsschlüssel</span>
          <textarea
            className="recovery-input"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="EsT… …"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            autoFocus
          />
        </label>
        {progress && (
          <p className="muted small">
            {progress.done} von {progress.total} Schlüsseln geladen …
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </ModalFrame>
  );
}
