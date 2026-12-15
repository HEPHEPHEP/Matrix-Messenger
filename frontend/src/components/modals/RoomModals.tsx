import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  addMember,
  createGroupRoom,
  deleteRoom,
  enableEncryption,
  forwardMessage,
  joinRoom,
  leaveRoom,
  openDirectChat,
  openNotes,
  setRoomAvatar,
  setRoomName,
  setRoomReceipts,
  setRoomRetention,
  setRoomTopic,
  setRoomVisibility,
} from '../../lib/actions';
import { navigate } from '../../lib/client';
import { mx } from '../../lib/http';
import {
  RECEIPTS_STATE,
  canSendState,
  dmPartner,
  isEncrypted,
  isVoiceRoom,
  joinRule,
  levelOf,
  memberContent,
  powerLevels,
  retentionDays,
  roomAvatar,
  roomName,
  roomReceiptsEnabled,
  roomTopic,
} from '../../lib/room';
import type { PublicRoom, UserDirectoryEntry } from '../../lib/types';
import { closeModal, confirmAction, errorToast, toast, useStore } from '../../store';
import { Avatar, ModalFrame, Spinner, Toggle } from '../common';
import { Icon } from '../Icon';

const RETENTION = [
  { days: 0, label: 'Unbegrenzt' },
  { days: 7, label: '7 Tage' },
  { days: 30, label: '30 Tage' },
  { days: 90, label: '90 Tage' },
  { days: 365, label: '1 Jahr' },
];

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/* ── Raum erstellen ─────────────────────────────────────────────────────── */

export function CreateRoomModal({ voice = false }: { voice?: boolean }) {
  const me = useStore((s) => s.me);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [type, setType] = useState<'text' | 'voice'>(voice ? 'voice' : 'text');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [retention, setRetention] = useState(0);
  const [busy, setBusy] = useState(false);
  // Voreinstellung: private Gruppenchats verschlüsselt; Sprachkanäle und öffentliche Räume nur auf Wunsch
  const [encryptedChoice, setEncrypted] = useState<boolean | null>(null);
  const cryptoFailed = useStore((s) => s.crypto.status === 'failed');
  const encrypted = !cryptoFailed && (encryptedChoice ?? (type === 'text' && visibility === 'private'));
  const blocked = me?.role === 'user' && me.settings.allow_room_creation === false;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await createGroupRoom({ name: name.trim(), topic: topic.trim(), visibility, type, retention_days: retention, encrypted });
      closeModal();
    } catch (err) {
      errorToast(err, 'Raum nicht erstellt');
      setBusy(false);
    }
  };

  if (blocked) {
    return (
      <ModalFrame title="Raum erstellen">
        <p>Das Anlegen neuer Räume ist von der Verwaltung abgeschaltet. Bitte wende dich an einen Administrator.</p>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title="Raum erstellen"
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeModal}>Abbrechen</button>
          <button className="btn btn-primary" form="create-room" disabled={busy || !name.trim()}>
            {busy ? <Spinner size={16} /> : 'Erstellen'}
          </button>
        </>
      }
    >
      <form id="create-room" className="form" onSubmit={submit}>
        <div className="choice-cards">
          <button type="button" className={`choice-card${type === 'text' ? ' selected' : ''}`} onClick={() => setType('text')} aria-pressed={type === 'text'}>
            <Icon name="hash" size={22} />
            <strong>Gruppenchat</strong>
            <span>Nachrichten, Bilder und Dateien</span>
          </button>
          <button type="button" className={`choice-card${type === 'voice' ? ' selected' : ''}`} onClick={() => setType('voice')} aria-pressed={type === 'voice'}>
            <Icon name="volume" size={22} />
            <strong>Sprachkanal</strong>
            <span>Gespräche mit Audio, dazu ein Chat</span>
          </button>
        </div>
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={type === 'voice' ? 'z. B. Teambesprechung' : 'z. B. Projekt Alpha'} />
        </label>
        <label className="field">
          <span>Thema <small>(optional)</small></span>
          <input value={topic} maxLength={500} onChange={(e) => setTopic(e.target.value)} placeholder="Worum geht es hier?" />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Sichtbarkeit</span>
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'private' | 'public')}>
              <option value="private">Privat – nur auf Einladung</option>
              <option value="public">Öffentlich – für alle auffindbar</option>
            </select>
          </label>
          <label className="field">
            <span>Nachrichten aufbewahren</span>
            <select value={retention} onChange={(e) => setRetention(Number(e.target.value))}>
              {RETENTION.map((r) => (
                <option key={r.days} value={r.days}>{r.label}</option>
              ))}
            </select>
          </label>
        </div>
        <Toggle
          checked={encrypted}
          disabled={cryptoFailed}
          onChange={setEncrypted}
          label="Ende-zu-Ende-Verschlüsselung"
          hint={
            cryptoFailed
              ? 'Auf diesem Gerät nicht verfügbar.'
              : `${
                  type === 'voice'
                    ? 'Verbindungsaufbau der Gespräche und Chat sind verschlüsselt – auch der Server kann sich nicht in Gespräche einklinken.'
                    : 'Nachrichten und Dateien kann nur lesen, wer Mitglied ist – auch der Server nicht.'
                } Später Beitretende sehen ältere Nachrichten nicht. Lässt sich nicht wieder abschalten.${
                  encrypted && visibility === 'public' ? ' Öffentliche Räume kann jeder betreten; dort schützt die Verschlüsselung wenig.' : ''
                }`
          }
        />
      </form>
    </ModalFrame>
  );
}

/* ── Öffentliche Räume ──────────────────────────────────────────────────── */

export function BrowseRoomsModal() {
  const rooms = useStore((s) => s.rooms);
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [list, setList] = useState<PublicRoom[] | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  const [address, setAddress] = useState('');

  useEffect(() => {
    let alive = true;
    setList(null);
    mx.publicRooms(debounced.trim())
      .then((res) => alive && setList(res.chunk))
      .catch((err) => {
        if (alive) setList([]);
        errorToast(err, 'Räume konnten nicht geladen werden');
      });
    return () => {
      alive = false;
    };
  }, [debounced]);

  const join = async (idOrAlias: string) => {
    setJoining(idOrAlias);
    try {
      await joinRoom(idOrAlias);
      closeModal();
    } catch (err) {
      errorToast(err, 'Beitreten nicht möglich');
      setJoining(null);
    }
  };

  return (
    <ModalFrame title="Räume entdecken" wide>
      <div className="form">
        <div className="search-input">
          <Icon name="search" size={16} />
          <input autoFocus type="search" placeholder="Öffentliche Räume durchsuchen" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <ul className="pick-list">
          {list === null && <li className="center"><Spinner /></li>}
          {list?.length === 0 && <li className="muted center">Keine öffentlichen Räume gefunden.</li>}
          {list?.map((r) => {
            const joined = rooms[r.room_id]?.membership === 'join';
            return (
              <li key={r.room_id} className="pick-row">
                <Avatar mxc={r.avatar_url} name={r.name ?? r.canonical_alias ?? r.room_id} id={r.room_id} size={40} />
                <span className="pick-text">
                  <strong>
                    {r.room_type === 'voice' && <Icon name="volume" size={14} />} {r.name ?? r.canonical_alias ?? 'Unbenannter Raum'}
                  </strong>
                  <small>{r.topic || `${r.num_joined_members} ${r.num_joined_members === 1 ? 'Mitglied' : 'Mitglieder'}`}</small>
                </span>
                {joined ? (
                  <button className="btn btn-sm" onClick={() => { navigate(r.room_id); closeModal(); }}>Öffnen</button>
                ) : (
                  <button className="btn btn-primary btn-sm" disabled={!!joining} onClick={() => void join(r.room_id)}>
                    {joining === r.room_id ? <Spinner size={14} /> : 'Beitreten'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <form
          className="input-with-btn"
          onSubmit={(e) => {
            e.preventDefault();
            if (address.trim()) void join(address.trim());
          }}
        >
          <input placeholder="Raumadresse oder Raum-ID (#name:server oder !id:server)" value={address} onChange={(e) => setAddress(e.target.value)} />
          <button className="btn" disabled={!address.trim() || !!joining}>Beitreten</button>
        </form>
      </div>
    </ModalFrame>
  );
}

/* ── Benutzersuche (für Direktnachricht und Hinzufügen) ─────────────────── */

function useUserSearch(term: string) {
  const debounced = useDebounced(term.trim());
  const [results, setResults] = useState<UserDirectoryEntry[] | null>(null);
  useEffect(() => {
    if (!debounced) {
      setResults(null);
      return;
    }
    let alive = true;
    mx.searchUsers(debounced)
      .then((res) => alive && setResults(res.results))
      .catch(() => alive && setResults([]));
    return () => {
      alive = false;
    };
  }, [debounced]);
  return results;
}

export function StartChatModal() {
  const me = useStore((s) => s.session?.userId ?? '');
  const rooms = useStore((s) => s.rooms);
  const direct = useStore((s) => s.direct);
  const [term, setTerm] = useState('');
  const results = useUserSearch(term);
  const [busy, setBusy] = useState<string | null>(null);

  const recent = useMemo(() => {
    const seen = new Set<string>();
    return Object.values(rooms)
      .filter((r) => r.membership === 'join' && direct.has(r.id))
      .sort((a, b) => b.lastTs - a.lastTs)
      .map((r) => ({ room: r, partner: dmPartner(r, me, direct) }))
      .filter((x): x is { room: typeof x.room; partner: string } => !!x.partner && !seen.has(x.partner) && !!seen.add(x.partner))
      .slice(0, 6);
  }, [rooms, direct, me]);

  const start = async (userId: string) => {
    setBusy(userId);
    try {
      await openDirectChat(userId);
    } catch (err) {
      errorToast(err, 'Chat konnte nicht gestartet werden');
      setBusy(null);
    }
  };

  const rows = results ?? [];
  return (
    <ModalFrame title="Direktnachricht">
      <div className="form">
        <div className="search-input">
          <Icon name="search" size={16} />
          <input autoFocus type="search" placeholder="Name oder Benutzer-ID suchen" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <ul className="pick-list">
          {!term && (
            <li className="pick-row clickable" onClick={() => void openNotes().catch(errorToast)}>
              <span className="avatar notes-avatar" style={{ width: 40, height: 40 }}><Icon name="notes" size={20} /></span>
              <span className="pick-text">
                <strong>Notizen</strong>
                <small>Nachrichten an dich selbst</small>
              </span>
            </li>
          )}
          {!term &&
            recent.map(({ room, partner }) => {
              const m = memberContent(room, partner);
              const name = String(m?.displayname ?? partner);
              return (
                <li key={partner} className="pick-row clickable" onClick={() => { navigate(room.id); closeModal(); }}>
                  <Avatar mxc={m?.avatar_url as string | undefined} name={name} id={partner} size={40} />
                  <span className="pick-text">
                    <strong>{name}</strong>
                    <small>{partner}</small>
                  </span>
                </li>
              );
            })}
          {term && results === null && <li className="center"><Spinner /></li>}
          {term && results?.length === 0 && <li className="muted center">Niemand gefunden.</li>}
          {rows
            .filter((u) => u.user_id !== me)
            .map((u) => (
              <li key={u.user_id} className="pick-row clickable" onClick={() => !busy && void start(u.user_id)}>
                <Avatar mxc={u.avatar_url} name={u.display_name ?? u.user_id} id={u.user_id} size={40} />
                <span className="pick-text">
                  <strong>{u.display_name ?? u.user_id}</strong>
                  <small>{u.user_id}</small>
                </span>
                {busy === u.user_id ? <Spinner size={16} /> : <Icon name="chevronRight" />}
              </li>
            ))}
        </ul>
      </div>
    </ModalFrame>
  );
}

export function InviteModal({ roomId }: { roomId: string }) {
  const room = useStore((s) => s.rooms[roomId]);
  const me = useStore((s) => s.session?.userId ?? '');
  const direct = useStore((s) => s.direct);
  const [term, setTerm] = useState('');
  const results = useUserSearch(term);
  const [done, setDone] = useState<Record<string, 'busy' | 'ok'>>({});

  const add = async (userId: string) => {
    setDone((d) => ({ ...d, [userId]: 'busy' }));
    try {
      await addMember(roomId, userId);
      setDone((d) => ({ ...d, [userId]: 'ok' }));
    } catch (err) {
      errorToast(err, 'Hinzufügen fehlgeschlagen');
      setDone((d) => {
        const next = { ...d };
        delete next[userId];
        return next;
      });
    }
  };

  return (
    <ModalFrame title={`Benutzer zu „${roomName(room, me, direct)}“ hinzufügen`}>
      <div className="form">
        <p className="muted">Hinzugefügte Personen treten dem Raum automatisch bei.</p>
        <div className="search-input">
          <Icon name="search" size={16} />
          <input autoFocus type="search" placeholder="Name oder Benutzer-ID suchen" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <ul className="pick-list">
          {term && results === null && <li className="center"><Spinner /></li>}
          {term && results?.length === 0 && <li className="muted center">Niemand gefunden.</li>}
          {(results ?? []).map((u) => {
            const membership = memberContent(room, u.user_id)?.membership;
            const state = done[u.user_id];
            return (
              <li key={u.user_id} className="pick-row">
                <Avatar mxc={u.avatar_url} name={u.display_name ?? u.user_id} id={u.user_id} size={36} />
                <span className="pick-text">
                  <strong>{u.display_name ?? u.user_id}</strong>
                  <small>{u.user_id}</small>
                </span>
                {membership === 'join' ? (
                  <span className="muted">Mitglied</span>
                ) : membership === 'invite' || state === 'ok' ? (
                  <span className="success-text"><Icon name="check" size={14} /> Hinzugefügt</span>
                ) : (
                  <button className="btn btn-primary btn-sm" disabled={state === 'busy'} onClick={() => void add(u.user_id)}>
                    {state === 'busy' ? <Spinner size={14} /> : 'Hinzufügen'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </ModalFrame>
  );
}

/* ── Weiterleiten ───────────────────────────────────────────────────────── */

export function ForwardModal({ roomId, eventId }: { roomId: string; eventId: string }) {
  const rooms = useStore((s) => s.rooms);
  const me = useStore((s) => s.session?.userId ?? '');
  const direct = useStore((s) => s.direct);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const list = Object.values(rooms)
    .filter((r) => r.membership === 'join' && !isVoiceRoom(r))
    .map((r) => ({ room: r, name: roomName(r, me, direct) }))
    .filter(({ name }) => name.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => b.room.lastTs - a.room.lastTs);

  const send = async () => {
    setBusy(true);
    try {
      await forwardMessage(roomId, eventId, selected);
      closeModal();
      if (selected.length === 1) navigate(selected[0]);
    } catch (err) {
      errorToast(err);
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Nachricht weiterleiten"
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeModal}>Abbrechen</button>
          <button className="btn btn-primary" disabled={!selected.length || busy} onClick={() => void send()}>
            {busy ? <Spinner size={16} /> : selected.length > 1 ? `An ${selected.length} Räume senden` : 'Weiterleiten'}
          </button>
        </>
      }
    >
      <div className="form">
        <div className="search-input">
          <Icon name="search" size={16} />
          <input autoFocus type="search" placeholder="Raum suchen" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <ul className="pick-list">
          {list.map(({ room, name }) => (
            <li key={room.id}>
              <label className="pick-row clickable">
                <input
                  type="checkbox"
                  checked={selected.includes(room.id)}
                  onChange={(e) => setSelected((s) => (e.target.checked ? [...s, room.id] : s.filter((id) => id !== room.id)))}
                />
                <Avatar mxc={roomAvatar(room, me, direct)} name={name} id={dmPartner(room, me, direct) ?? room.id} size={32} />
                <span className="pick-text"><strong>{name}</strong></span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </ModalFrame>
  );
}

/* ── Raumeinstellungen ──────────────────────────────────────────────────── */

export function RoomSettingsModal({ roomId }: { roomId: string }) {
  const room = useStore((s) => s.rooms[roomId]);
  const me = useStore((s) => s.session?.userId ?? '');
  const role = useStore((s) => s.me?.role ?? 'user');
  const direct = useStore((s) => s.direct);
  const [name, setName] = useState(() => String(room?.state['m.room.name']?.['']?.content.name ?? ''));
  const [topic, setTopic] = useState(() => roomTopic(room));
  const [busy, setBusy] = useState(false);
  const [directory, setDirectory] = useState<'public' | 'private' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mx.getDirectoryVisibility(roomId).then((r) => setDirectory(r.visibility)).catch(() => setDirectory('private'));
  }, [roomId]);

  if (!room) return null;
  const isDm = direct.has(roomId);
  const myLevel = levelOf(powerLevels(room), me);
  const canName = canSendState(room, me, 'm.room.name');
  const canTopic = canSendState(room, me, 'm.room.topic');
  const canAvatar = canSendState(room, me, 'm.room.avatar');
  const canJoinRule = canSendState(room, me, 'm.room.join_rules');
  const canRetention = canSendState(room, me, 'm.room.retention');
  const canReceipts = canSendState(room, me, RECEIPTS_STATE);
  const receiptsOn = roomReceiptsEnabled(room);
  const encrypted = isEncrypted(room);
  const canEncrypt = canSendState(room, me, 'm.room.encryption');
  const canDelete = role === 'admin' || myLevel >= 100;
  const isPublic = joinRule(room) === 'public';
  const displayName = roomName(room, me, direct);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast(ok, 'success');
    } catch (err) {
      errorToast(err);
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const curName = String(room.state['m.room.name']?.['']?.content.name ?? '');
      if (canName && name.trim() !== curName) await setRoomName(roomId, name.trim());
      if (canTopic && topic.trim() !== roomTopic(room)) await setRoomTopic(roomId, topic.trim());
    }, 'Gespeichert');

  const leave = () =>
    confirmAction({
      title: 'Raum verlassen',
      message: isPublic ? `Möchtest du „${displayName}“ verlassen?` : `Möchtest du „${displayName}“ verlassen? Du kannst nur mit einer neuen Einladung zurückkehren.`,
      confirmLabel: 'Verlassen',
      danger: true,
      onConfirm: () => leaveRoom(roomId),
    });

  const remove = () =>
    confirmAction({
      title: 'Raum löschen',
      message: `„${displayName}“ wird für alle Mitglieder endgültig gelöscht, einschließlich aller Nachrichten. Das kann nicht rückgängig gemacht werden.`,
      confirmLabel: 'Endgültig löschen',
      danger: true,
      onConfirm: () => deleteRoom(roomId),
    });

  const encrypt = () =>
    confirmAction({
      title: 'Verschlüsselung einschalten?',
      message:
        'Ab jetzt kann neue Nachrichten und Dateien nur lesen, wer Mitglied ist – auch der Server nicht. ' +
        (isVoiceRoom(room) ? 'Auch der Verbindungsaufbau der Gespräche läuft dann verschlüsselt. ' : '') +
        'Später Beitretende sehen ältere Nachrichten nicht. Die Verschlüsselung lässt sich nicht wieder abschalten.' +
        (isPublic ? ' Hinweis: Öffentliche Räume kann jeder betreten; dort schützt die Verschlüsselung wenig.' : ''),
      confirmLabel: 'Einschalten',
      onConfirm: () => run(() => enableEncryption(roomId), 'Verschlüsselung eingeschaltet'),
    });

  const dirty = (canName && name.trim() !== String(room.state['m.room.name']?.['']?.content.name ?? '')) || (canTopic && topic.trim() !== roomTopic(room));

  return (
    <ModalFrame title="Raumeinstellungen">
      <div className="form">
        <div className="settings-avatar">
          <Avatar mxc={roomAvatar(room, me, direct)} name={displayName} id={room.id} size={72} />
          {canAvatar && !isDm && (
            <>
              <button className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>Bild ändern</button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void run(() => setRoomAvatar(roomId, f), 'Raumbild geändert');
                }}
              />
            </>
          )}
        </div>
        {!isDm && (
          <>
            <label className="field">
              <span>Name</span>
              <input value={name} maxLength={120} disabled={!canName} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>Thema</span>
              <textarea rows={2} value={topic} maxLength={500} disabled={!canTopic} onChange={(e) => setTopic(e.target.value)} />
            </label>
            {(canName || canTopic) && (
              <div className="form-actions">
                <button className="btn btn-primary" disabled={busy || !dirty} onClick={() => void save()}>Speichern</button>
              </div>
            )}
            <div className="field-row">
              <label className="field">
                <span>Sichtbarkeit</span>
                <select
                  value={isPublic ? 'public' : 'private'}
                  disabled={!canJoinRule || busy}
                  onChange={(e) => void run(() => setRoomVisibility(roomId, e.target.value === 'public'), 'Sichtbarkeit geändert')}
                >
                  <option value="private">Privat – nur auf Einladung</option>
                  <option value="public">Öffentlich – für alle auffindbar</option>
                </select>
                {isPublic && directory === 'private' && <small className="muted">Nicht im Raumverzeichnis gelistet.</small>}
              </label>
              <label className="field">
                <span>Nachrichten aufbewahren</span>
                <select value={retentionDays(room)} disabled={!canRetention || busy} onChange={(e) => void run(() => setRoomRetention(roomId, Number(e.target.value)), 'Aufbewahrung geändert')}>
                  {[...RETENTION, ...(RETENTION.some((r) => r.days === retentionDays(room)) ? [] : [{ days: retentionDays(room), label: `${retentionDays(room)} Tage` }])].map((r) => (
                    <option key={r.days} value={r.days}>{r.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <Toggle
              checked={receiptsOn}
              disabled={!canReceipts || busy}
              onChange={(v) => void run(() => setRoomReceipts(roomId, v), v ? 'Lesebestätigungen eingeschaltet' : 'Lesebestätigungen ausgeschaltet')}
              label="Lesebestätigungen"
              hint={
                (receiptsOn
                  ? 'Mitglieder sehen, wer eine Nachricht gelesen hat.'
                  : 'In diesem Raum sendet und sieht niemand Lesebestätigungen.') +
                (canReceipts ? ' Gilt für alle Mitglieder.' : ' Ändern können das Admins und Moderatoren des Raums.')
              }
            />
          </>
        )}
        <Toggle
          checked={encrypted}
          disabled={encrypted || !canEncrypt || busy}
          onChange={(v) => v && encrypt()}
          label="Ende-zu-Ende-Verschlüsselung"
          hint={
            encrypted
              ? 'Aktiv: Nachrichten und Dateien kann nur lesen, wer Mitglied ist. Lässt sich nicht abschalten.'
              : canEncrypt
                ? 'Aus. Einschalten verschlüsselt alle neuen Nachrichten; das lässt sich danach nicht mehr abschalten.'
                : 'Aus. Einschalten können die Admins des Raums.'
          }
        />
        <dl className="info-list">
          <dt>Raum-ID</dt>
          <dd><code>{room.id}</code></dd>
          {isVoiceRoom(room) && (
            <>
              <dt>Art</dt>
              <dd>Sprachkanal</dd>
            </>
          )}
          <dt>Deine Rolle</dt>
          <dd>{myLevel >= 100 ? 'Raum-Admin' : myLevel >= 50 ? 'Moderator' : 'Mitglied'}</dd>
        </dl>
        <div className="danger-zone">
          <button className="btn btn-danger-outline" disabled={busy} onClick={leave}>
            <Icon name="door" size={16} /> Raum verlassen
          </button>
          {canDelete && !isDm && (
            <button className="btn btn-danger" disabled={busy} onClick={remove}>
              <Icon name="trash" size={16} /> Raum löschen
            </button>
          )}
        </div>
      </div>
    </ModalFrame>
  );
}
