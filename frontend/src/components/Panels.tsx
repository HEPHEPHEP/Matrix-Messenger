import { type FormEvent, useMemo, useState } from 'react';
import { plainText } from '../lib/actions';
import { loadOlder } from '../lib/client';
import { formatDay, formatTime } from '../lib/format';
import { mx } from '../lib/http';
import { can, isEncrypted, memberName, members, roleLabel } from '../lib/room';
import * as T from '../lib/timeline';
import type { MatrixEvent } from '../lib/types';
import { errorToast, getState, openModal, setState, useStore } from '../store';
import { Avatar, Spinner } from './common';
import { Icon } from './Icon';

export function RightPanel({ roomId }: { roomId: string }) {
  const panel = useStore((s) => s.rightPanel);
  if (panel === 'members') return <MembersPanel roomId={roomId} />;
  if (panel === 'search') return <SearchPanel roomId={roomId} />;
  return null;
}

function PanelFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <aside className="right-panel">
      <header className="panel-header">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={() => setState({ rightPanel: null })} aria-label="Schließen" title="Schließen">
          <Icon name="x" />
        </button>
      </header>
      {children}
    </aside>
  );
}

function MembersPanel({ roomId }: { roomId: string }) {
  const room = useStore((s) => s.rooms[roomId]);
  const me = useStore((s) => s.session?.userId ?? '');
  const presence = useStore((s) => s.presence);
  const [filter, setFilter] = useState('');
  const list = useMemo(() => members(room), [room]);
  const q = filter.trim().toLowerCase();
  const shown = list.filter((m) => !q || m.name.toLowerCase().includes(q) || m.userId.toLowerCase().includes(q));
  const joined = shown.filter((m) => m.membership === 'join');
  const invited = shown.filter((m) => m.membership === 'invite');

  const row = (m: (typeof list)[number]) => {
    const p = presence[m.userId];
    const role = roleLabel(m.level);
    return (
      <li key={m.userId}>
        <button className="member-row" onClick={() => openModal({ kind: 'profile', userId: m.userId, roomId })}>
          <Avatar mxc={m.avatar} name={m.name} id={m.userId} size={34} presence={p?.presence} />
          <span className="member-text">
            <span className="member-name">
              {m.name}
              {m.userId === me && <span className="muted"> (du)</span>}
            </span>
            <small>{p?.statusMsg || m.userId}</small>
          </span>
          {role && <span className={`role-badge role-${m.level >= 100 ? 'admin' : 'mod'}`}>{role}</span>}
        </button>
      </li>
    );
  };

  return (
    <PanelFrame title={`Mitglieder (${list.filter((m) => m.membership === 'join').length})`}>
      <div className="panel-tools">
        {can(room, me, 'invite') && (
          <button className="btn btn-primary btn-block" onClick={() => openModal({ kind: 'invite', roomId })}>
            <Icon name="userPlus" size={16} /> Benutzer hinzufügen
          </button>
        )}
        <input type="search" placeholder="Mitglieder filtern" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="panel-scroll">
        <ul className="member-list">{joined.map(row)}</ul>
        {invited.length > 0 && (
          <>
            <h3 className="panel-subtitle">Eingeladen</h3>
            <ul className="member-list">{invited.map(row)}</ul>
          </>
        )}
      </div>
    </PanelFrame>
  );
}

/** Suche in verschlüsselten Räumen: nur in den auf diesem Gerät entschlüsselten Nachrichten (neueste zuerst). */
function searchLoaded(roomId: string, term: string): MatrixEvent[] {
  const tl = getState().timelines[roomId];
  const needle = term.toLowerCase();
  const out: MatrixEvent[] = [];
  if (!tl) return out;
  for (let i = tl.events.length - 1; i >= 0; i--) {
    const ev = tl.events[i];
    if (ev.type !== 'm.room.message' || ev.local || T.isRedacted(ev)) continue;
    const { content } = T.displayContent(tl, ev);
    if (plainText(content).toLowerCase().includes(needle)) out.push({ ...ev, content });
  }
  return out;
}

function SearchPanel({ roomId }: { roomId: string }) {
  const room = useStore((s) => s.rooms[roomId]);
  const encrypted = isEncrypted(room);
  const complete = useStore((s) => !!s.timelines[roomId]?.atStart);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<MatrixEvent[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(0);

  /** Verschlüsselt: ältere Nachrichten seitenweise nachladen und lokal weitersuchen */
  const searchOlder = async () => {
    setBusy(true);
    try {
      for (let i = 0; i < 5 && !getState().timelines[roomId]?.atStart; i++) await loadOlder(roomId);
      const found = searchLoaded(roomId, term.trim());
      setResults(found);
      setCount(found.length);
    } finally {
      setBusy(false);
    }
  };

  const run = async (e?: FormEvent, more = false) => {
    e?.preventDefault();
    if (!term.trim()) return;
    if (encrypted) {
      const found = searchLoaded(roomId, term.trim());
      setResults(found);
      setNext(undefined);
      setCount(found.length);
      return;
    }
    setBusy(true);
    try {
      const res = await mx.search(roomId, term.trim(), more ? next : undefined);
      const cat = res.search_categories.room_events;
      const found = (cat?.results ?? []).map((r) => r.result);
      setResults(more && results ? [...results, ...found] : found);
      setNext(cat?.next_batch);
      setCount(cat?.count ?? found.length);
    } catch (err) {
      errorToast(err, 'Suche fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  };

  const highlight = (text: string) => {
    const q = term.trim();
    if (!q) return text;
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return text;
    const start = Math.max(0, idx - 60);
    return (
      <>
        {start > 0 && '…'}
        {text.slice(start, idx)}
        <mark>{text.slice(idx, idx + q.length)}</mark>
        {text.slice(idx + q.length, idx + q.length + 140)}
      </>
    );
  };

  return (
    <PanelFrame title="Suchen">
      <form className="panel-tools" onSubmit={run}>
        <div className="input-with-btn">
          <input type="search" autoFocus placeholder="In diesem Raum suchen" value={term} onChange={(e) => setTerm(e.target.value)} />
          <button className="btn btn-primary" disabled={busy || !term.trim()}>
            {busy ? <Spinner size={14} /> : <Icon name="search" size={16} />}
          </button>
        </div>
      </form>
      <div className="panel-scroll">
        {encrypted && (
          <p className="muted panel-note">
            <Icon name="lock" size={12} /> Verschlüsselter Raum: Der Server kann hier nicht suchen. Gesucht wird in den Nachrichten, die dieses Gerät
            geladen hat.
          </p>
        )}
        {results && <p className="muted panel-note">{count === 0 ? 'Keine Treffer' : `${count} ${count === 1 ? 'Treffer' : 'Treffer'}`}</p>}
        <ul className="search-results">
          {results?.map((ev) => (
            <li key={ev.event_id}>
              <button onClick={() => window.dispatchEvent(new CustomEvent('mm:jump', { detail: ev.event_id }))}>
                <span className="search-meta">
                  <strong>{memberName(room, ev.sender)}</strong>
                  <small>
                    {formatDay(ev.origin_server_ts)}, {formatTime(ev.origin_server_ts)}
                  </small>
                </span>
                <span className="search-text">{highlight(plainText(ev.content))}</span>
              </button>
            </li>
          ))}
        </ul>
        {next && (
          <button className="btn btn-ghost btn-block" disabled={busy} onClick={() => void run(undefined, true)}>
            Weitere Treffer
          </button>
        )}
        {encrypted && results && !complete && (
          <button className="btn btn-ghost btn-block" disabled={busy} onClick={() => void searchOlder()}>
            {busy ? <Spinner size={14} /> : 'Ältere Nachrichten laden und weitersuchen'}
          </button>
        )}
      </div>
    </PanelFrame>
  );
}
