import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { declineInvite, openNotes, plainText } from '../lib/actions';
import { acceptInvite, setStatus } from '../lib/client';
import { formatShort } from '../lib/format';
import {
  type RoomData,
  callMembers,
  dmPartner,
  isSelfChat,
  isVoiceRoom,
  memberAvatar,
  memberName,
  roomAvatar,
  roomName,
} from '../lib/room';
import { isPollStart } from '../lib/polls';
import * as T from '../lib/timeline';
import type { PresenceState } from '../lib/types';
import { errorToast, openModal, setPrefs, useStore } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { Avatar, Popover, presenceLabel, useSidebarCollapsed } from './common';
import { Icon } from './Icon';
import { requestLogout } from './modals/SecurityModals';

type SectionId = 'invites' | 'voice' | 'groups' | 'dms';

function loadCollapsed(): Record<SectionId, boolean> {
  try {
    return { invites: false, voice: false, groups: false, dms: false, ...JSON.parse(localStorage.getItem('mm.sections') ?? '{}') };
  } catch {
    return { invites: false, voice: false, groups: false, dms: false };
  }
}

export function Sidebar() {
  const rooms = useStore((s) => s.rooms);
  const direct = useStore((s) => s.direct);
  const me = useStore((s) => s.session?.userId ?? '');
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const narrow = useSidebarCollapsed();

  const toggle = (id: SectionId) =>
    setCollapsed((c) => {
      const next = { ...c, [id]: !c[id] };
      localStorage.setItem('mm.sections', JSON.stringify(next));
      return next;
    });

  const sections = useMemo(() => {
    const q = narrow ? '' : filter.trim().toLowerCase();
    const list = Object.values(rooms)
      .map((room) => ({ room, name: roomName(room, me, direct) }))
      .filter(({ name }) => !q || name.toLowerCase().includes(q))
      .sort((a, b) => b.room.lastTs - a.room.lastTs);
    return {
      invites: list.filter(({ room }) => room.membership === 'invite' && !room.invite?.autoJoin && !room.invite?.isDirect),
      voice: list.filter(({ room }) => room.membership === 'join' && isVoiceRoom(room)),
      groups: list.filter(({ room }) => room.membership === 'join' && !isVoiceRoom(room) && !direct.has(room.id)),
      dms: list.filter(({ room }) => room.membership === 'join' && !isVoiceRoom(room) && direct.has(room.id)),
    };
  }, [rooms, direct, me, filter, narrow]);

  const empty = !Object.values(sections).some((l) => l.length);
  const toggleSidebar = (
    <button
      className="sidebar-toggle"
      onClick={() => setPrefs({ sidebarCollapsed: !narrow })}
      title={narrow ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}
      aria-label={narrow ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}
      aria-expanded={!narrow}
    >
      <Icon name={narrow ? 'chevronRight' : 'chevronLeft'} size={16} />
    </button>
  );

  if (narrow) {
    // Eingeklappt: nur Symbole und Avatare; Namen stehen im Tooltip
    const groups = [sections.invites, sections.voice, sections.groups, sections.dms].filter((l) => l.length);
    return (
      <aside className="sidebar collapsed" aria-label="Räume">
        <UserHeader narrow />
        <div className="sidebar-rail-actions">
          <button className="icon-btn" title="Raum wechseln (Strg K)" aria-label="Raum wechseln" onClick={() => openModal({ kind: 'quickSwitch' })}>
            <Icon name="search" />
          </button>
          <button className="icon-btn" title="Raum erstellen" aria-label="Raum erstellen" onClick={() => openModal({ kind: 'createRoom' })}>
            <Icon name="plus" />
          </button>
          <button className="icon-btn" title="Chat starten" aria-label="Chat starten" onClick={() => openModal({ kind: 'startChat' })}>
            <Icon name="messagePlus" />
          </button>
          <button className="icon-btn" title="Räume entdecken" aria-label="Räume entdecken" onClick={() => openModal({ kind: 'browseRooms' })}>
            <Icon name="compass" />
          </button>
        </div>
        <nav className="room-list">
          {groups.map((list, i) => (
            <div key={i} className="rail-group">
              {list.map(({ room, name }) =>
                room.membership === 'invite' ? (
                  <InviteItem key={room.id} room={room} name={name} narrow />
                ) : isVoiceRoom(room) ? (
                  <VoiceItem key={room.id} room={room} name={name} narrow />
                ) : (
                  <RoomItem key={room.id} room={room} name={name} narrow />
                ),
              )}
            </div>
          ))}
        </nav>
        {toggleSidebar}
      </aside>
    );
  }

  return (
    <aside className="sidebar" aria-label="Räume">
      <UserHeader />
      <div className="sidebar-search-row">
        <div className="sidebar-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder="Räume filtern"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Räume filtern"
          />
        </div>
        <NewMenu />
      </div>
      <nav className="room-list">
        {sections.invites.length > 0 && (
          <Section id="invites" title="Einladungen" count={sections.invites.length} collapsed={collapsed.invites} onToggle={toggle}>
            {sections.invites.map(({ room, name }) => (
              <InviteItem key={room.id} room={room} name={name} />
            ))}
          </Section>
        )}
        {sections.voice.length > 0 && (
          <Section id="voice" title="Sprachkanäle" count={sections.voice.length} collapsed={collapsed.voice} onToggle={toggle}>
            {sections.voice.map(({ room, name }) => (
              <VoiceItem key={room.id} room={room} name={name} />
            ))}
          </Section>
        )}
        <Section id="groups" title="Gruppenchats" count={sections.groups.length} collapsed={collapsed.groups} onToggle={toggle}>
          {sections.groups.map(({ room, name }) => (
            <RoomItem key={room.id} room={room} name={name} />
          ))}
          {!sections.groups.length && !filter && <p className="section-empty">Noch keine Gruppen – lege eine an oder entdecke öffentliche Räume.</p>}
        </Section>
        <Section id="dms" title="Direktnachrichten" count={sections.dms.length} collapsed={collapsed.dms} onToggle={toggle}>
          {sections.dms.map(({ room, name }) => (
            <RoomItem key={room.id} room={room} name={name} />
          ))}
          {!sections.dms.length && !filter && <p className="section-empty">Starte einen Chat über „Chat“.</p>}
        </Section>
        {empty && filter && <p className="section-empty">Kein Raum passt zu „{filter}“.</p>}
      </nav>
      {toggleSidebar}
    </aside>
  );
}

/** „+“ neben der Suche: Raum erstellen, Chat starten, Räume entdecken */
function NewMenu() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pick = (kind: 'createRoom' | 'startChat' | 'browseRooms') => {
    setAnchor(null);
    openModal({ kind });
  };
  return (
    <>
      <button
        ref={btn}
        className={`icon-btn new-btn${anchor ? ' active' : ''}`}
        title="Neu"
        aria-label="Neu: Raum, Chat oder Räume entdecken"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}
      >
        <Icon name="plus" />
      </button>
      {anchor && (
        <Popover anchor={anchor} ignore={btn.current} onClose={() => setAnchor(null)} className="new-menu" focus>
          <div role="menu" aria-label="Neu">
            <button className="menu-item" role="menuitem" onClick={() => pick('createRoom')}>
              <Icon name="plus" size={16} /> Raum erstellen
            </button>
            <button className="menu-item" role="menuitem" onClick={() => pick('startChat')}>
              <Icon name="messagePlus" size={16} /> Chat starten
            </button>
            <button className="menu-item" role="menuitem" onClick={() => pick('browseRooms')}>
              <Icon name="compass" size={16} /> Räume entdecken
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}

function Section({
  id,
  title,
  count,
  collapsed,
  onToggle,
  children,
}: {
  id: SectionId;
  title: string;
  count: number;
  collapsed: boolean;
  onToggle: (id: SectionId) => void;
  children: React.ReactNode;
}) {
  return (
    <section className="room-section">
      <button className="section-header" onClick={() => onToggle(id)} aria-expanded={!collapsed}>
        <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
        <span>{title}</span>
        <span className="section-count">{count}</span>
      </button>
      {!collapsed && <div className="section-items">{children}</div>}
    </section>
  );
}

/** Vorschau der letzten Nachricht (inkl. Bearbeitungen); „unseen“: sie stammt von anderen und liegt hinter der eigenen Lesebestätigung. */
function usePreview(roomId: string, me: string): { text: string; sender?: string; unseen?: boolean } | null {
  return useStore(useShallow((s) => {
    const tl = s.timelines[roomId];
    if (!tl) return null;
    for (let i = tl.events.length - 1; i >= 0; i--) {
      const ev = tl.events[i];
      if (ev.type !== 'm.room.message' && ev.type !== 'm.room.encrypted' && ev.type !== 'm.sticker' && !isPollStart(ev)) continue;
      const receipt = s.rooms[roomId]?.receipts[me];
      let unseen = ev.sender !== me && !ev.local;
      if (unseen && receipt) {
        const at = tl.events.findIndex((e) => e.event_id === receipt.eventId);
        unseen = at >= 0 ? at < i : ev.origin_server_ts > receipt.ts;
      }
      const meta = { sender: ev.sender, unseen };
      if (T.isRedacted(ev)) return { text: 'Nachricht gelöscht', ...meta };
      if (ev.type === 'm.room.encrypted') return { text: 'Verschlüsselte Nachricht', ...meta };
      const { content } = T.displayContent(tl, ev);
      return { text: plainText(content).replace(/\s+/g, ' ').slice(0, 120), ...meta };
    }
    return null;
  }));
}

const RoomItem = memo(function RoomItem({ room, name, narrow = false }: { room: RoomData; name: string; narrow?: boolean }) {
  const me = useStore((s) => s.session?.userId ?? '');
  const direct = useStore((s) => s.direct);
  const active = useStore((s) => s.currentRoomId === room.id);
  const muted = useStore((s) => s.muted.has(room.id));
  const partner = dmPartner(room, me, direct);
  const presence = useStore((s) => (partner ? s.presence[partner]?.presence : undefined));
  const showPreview = useStore((s) => s.prefs.roomPreview);
  const preview = usePreview(room.id, me);
  const typing = room.typing.length > 0;
  const unread = room.unread > 0 && !active;
  // Stumme Räume zählen nur Erwähnungen; neue Nachrichten zeigt dort ein Punkt statt einer Zahl
  const quiet = muted && !active && !unread && !!preview?.unseen;
  const self = isSelfChat(room, me, direct);
  let previewText = '';
  if (typing) previewText = room.typing.length === 1 ? `${memberName(room, room.typing[0])} schreibt …` : 'Mehrere schreiben …';
  else if (preview) {
    const who = preview.sender === me ? 'Du' : direct.has(room.id) ? '' : memberName(room, preview.sender ?? '');
    previewText = who ? `${who}: ${preview.text}` : preview.text;
  }
  const marks = (
    <>
      {unread && (
        <span className={`badge${room.highlight > 0 ? ' badge-highlight' : ''}`} aria-label={`${room.unread} ungelesen`}>
          {room.unread > 99 ? '99+' : room.unread}
        </span>
      )}
      {quiet && <span className="quiet-dot" aria-label="Neue Nachrichten" />}
    </>
  );
  if (narrow) {
    return (
      <a
        href={`#/room/${encodeURIComponent(room.id)}`}
        className={`room-item rail-item${active ? ' active' : ''}${unread ? ' unread' : ''}`}
        aria-current={active ? 'page' : undefined}
        title={unread ? `${name} – ${room.unread} ungelesen` : name}
        aria-label={name}
      >
        <Avatar mxc={roomAvatar(room, me, direct)} name={self ? 'Notizen' : name} id={partner ?? room.id} size={38} presence={presence} />
        <span className="rail-marks">{marks}</span>
      </a>
    );
  }
  return (
    <a
      href={`#/room/${encodeURIComponent(room.id)}`}
      className={`room-item${active ? ' active' : ''}${unread ? ' unread' : ''}${muted ? ' muted' : ''}${showPreview ? '' : ' no-preview'}`}
      aria-current={active ? 'page' : undefined}
    >
      <Avatar mxc={roomAvatar(room, me, direct)} name={self ? 'Notizen' : name} id={partner ?? room.id} size={showPreview ? 38 : 28} presence={presence} />
      <span className="room-item-body">
        <span className="room-item-top">
          <span className="room-item-name">{name}</span>
          {muted && (
            <span className="room-item-muted" title="Stummgeschaltet">
              <Icon name="bellOff" size={13} />
            </span>
          )}
          {showPreview ? <span className="room-item-time">{formatShort(room.lastTs)}</span> : marks}
        </span>
        {showPreview && (
          <span className="room-item-bottom">
            <span className={`room-item-preview${typing ? ' typing' : ''}`}>{previewText || ' '}</span>
            {marks}
          </span>
        )}
      </span>
    </a>
  );
});

const VoiceItem = memo(function VoiceItem({ room, name, narrow = false }: { room: RoomData; name: string; narrow?: boolean }) {
  const active = useStore((s) => s.currentRoomId === room.id);
  const inCall = useStore((s) => s.call?.roomId === room.id);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const participants = callMembers(room);
  if (narrow) {
    const who = participants.map((p) => memberName(room, p.userId)).join(', ');
    return (
      <a
        href={`#/room/${encodeURIComponent(room.id)}`}
        className={`room-item rail-item${active ? ' active' : ''}`}
        aria-current={active ? 'page' : undefined}
        title={`${name}${inCall ? ' (verbunden)' : ''}${who ? ` – ${who}` : ''}`}
        aria-label={name}
      >
        <span className={`voice-icon${participants.length ? ' live' : ''}${inCall ? ' connected' : ''}`}>
          <Icon name="volume" size={18} />
        </span>
        <span className="rail-marks">
          {participants.length > 0 && <span className="badge badge-soft">{participants.length}</span>}
          {room.unread > 0 && !active && !participants.length && <span className="badge">{room.unread}</span>}
        </span>
      </a>
    );
  }
  return (
    <div className="voice-item">
      <a
        href={`#/room/${encodeURIComponent(room.id)}`}
        className={`room-item room-item-voice${active ? ' active' : ''}`}
        aria-current={active ? 'page' : undefined}
      >
        <span className={`voice-icon${participants.length ? ' live' : ''}`}>
          <Icon name="volume" size={18} />
        </span>
        <span className="room-item-body">
          <span className="room-item-top">
            <span className="room-item-name">{name}</span>
            {inCall && <span className="voice-connected">verbunden</span>}
          </span>
        </span>
        {room.unread > 0 && !active && <span className="badge">{room.unread}</span>}
      </a>
      {participants.length > 0 && (
        <ul className="voice-participants">
          {participants.map((p) => (
            <li key={p.userId}>
              <Avatar mxc={memberAvatar(room, p.userId)} name={memberName(room, p.userId)} id={p.userId} size={20} />
              <span>{memberName(room, p.userId)}</span>
              {p.muted && <Icon name="micOff" size={12} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

function InviteItem({ room, name, narrow = false }: { room: RoomData; name: string; narrow?: boolean }) {
  const me = useStore((s) => s.session?.userId ?? '');
  const direct = useStore((s) => s.direct);
  const [busy, setBusy] = useState(false);
  const inviter = room.invite?.sender ?? '';
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      errorToast(err);
      setBusy(false);
    }
  };
  if (narrow) {
    return (
      <button
        className="room-item rail-item"
        title={`Einladung: ${name} – zum Annehmen ausklappen`}
        aria-label={`Einladung: ${name}`}
        onClick={() => setPrefs({ sidebarCollapsed: false })}
      >
        <Avatar mxc={roomAvatar(room, me, direct)} name={name} id={room.id} size={38} />
        <span className="rail-marks">
          <span className="badge badge-highlight">!</span>
        </span>
      </button>
    );
  }
  return (
    <div className="invite-item">
      <Avatar mxc={roomAvatar(room, me, direct)} name={name} id={room.id} size={38} />
      <div className="invite-body">
        <strong>{name}</strong>
        <small>Einladung von {memberName(room, inviter)}</small>
        <div className="invite-actions">
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => acceptInvite(room.id))}>
            Beitreten
          </button>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => run(() => declineInvite(room.id))}>
            Ablehnen
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Kopfbereich mit eigenem Profil und Statusmenü ──────────────────────── */

function UserHeader({ narrow = false }: { narrow?: boolean }) {
  const profile = useStore((s) => s.profile);
  const me = useStore((s) => s.session?.userId ?? '');
  const role = useStore((s) => s.me?.role ?? 'user');
  const status = useStore((s) => s.status);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState(status.message);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setMessage(status.message);
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, status.message]);

  const choose = (presence: PresenceState) => {
    setStatus({ presence, message });
    setOpen(false);
  };

  return (
    <div className="user-header" ref={ref}>
      <button
        className="user-button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={narrow ? `${profile.displayName || me} – Status und Profil` : undefined}
      >
        <Avatar mxc={profile.avatar} name={profile.displayName || me} id={me} size={40} presence={status.presence} />
        <span className="user-text">
          <strong>{profile.displayName || me}</strong>
          <small>{status.message || me}</small>
        </span>
        <Icon name="chevronDown" size={16} />
      </button>
      <div className="user-header-buttons">
        <button className="icon-btn" title="Notizen" aria-label="Notizen" onClick={() => void openNotes().catch(errorToast)}>
          <Icon name="notes" />
        </button>
        {role !== 'user' && (
          <button
            className="icon-btn"
            title={role === 'admin' ? 'Verwaltung' : 'Emojis verwalten'}
            aria-label="Verwaltung"
            onClick={() => openModal({ kind: 'admin', tab: role === 'admin' ? 'users' : 'emoji' })}
          >
            <Icon name="shield" />
          </button>
        )}
        <button className="icon-btn" title="Einstellungen" aria-label="Einstellungen" onClick={() => openModal({ kind: 'settings' })}>
          <Icon name="settings" />
        </button>
      </div>
      {open && (
        <div className="menu user-menu" role="menu">
          <label className="field field-compact">
            <span>Statusnachricht</span>
            <input
              value={message}
              maxLength={80}
              placeholder="Was machst du gerade?"
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && choose(status.presence)}
            />
          </label>
          {(['online', 'busy', 'unavailable', 'offline'] as const).map((p) => (
            <button key={p} role="menuitemradio" aria-checked={status.presence === p} className="menu-item" onClick={() => choose(p)}>
              <span className={`presence-swatch presence-${p}`} />
              <span className="menu-item-text">
                {p === 'offline' ? 'Unsichtbar' : presenceLabel({ presence: p })}
                {p === 'busy' && <small>Keine Töne und Benachrichtigungen</small>}
                {p === 'offline' && <small>Für andere offline</small>}
              </span>
              {status.presence === p && <Icon name="check" size={14} />}
            </button>
          ))}
          <hr />
          <button className="menu-item" role="menuitem" onClick={() => { setOpen(false); openModal({ kind: 'settings', tab: 'profile' }); }}>
            <Icon name="user" size={16} /> Profil bearbeiten
          </button>
          <button className="menu-item danger" role="menuitem" onClick={() => void requestLogout()}>
            <Icon name="logOut" size={16} /> Abmelden
          </button>
        </div>
      )}
    </div>
  );
}
