import { type DragEvent, useEffect, useState } from 'react';
import { setRoomMuted } from '../lib/actions';
import { navigate, onRoomOpened } from '../lib/client';
import {
  dmPartner,
  isEncrypted,
  isSelfChat,
  isVoiceRoom,
  joinedIds,
  roomAvatar,
  roomName,
  roomTopic,
} from '../lib/room';
import { errorToast, openModal, setState, toast, useStore } from '../store';
import { Avatar, EmptyState, presenceLabel } from './common';
import { Composer } from './Composer';
import { Icon } from './Icon';
import { Timeline } from './Timeline';
import { VoicePanel } from './VoicePanel';

export function RoomView({ roomId }: { roomId: string }) {
  const room = useStore((s) => s.rooms[roomId]);
  const synced = useStore((s) => s.initialSyncDone);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    setFiles([]);
    if (room) onRoomOpened(roomId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, !!room]);

  if (!room) {
    return (
      <main className="room-view">
        {synced ? (
          <EmptyState icon="hash" title="Raum nicht gefunden">
            <p className="muted">Du bist nicht (mehr) Mitglied dieses Raums.</p>
            <button className="btn" onClick={() => navigate(null)}>Zur Übersicht</button>
          </EmptyState>
        ) : (
          <div className="timeline-loading" />
        )}
      </main>
    );
  }

  if (room.membership === 'invite') {
    return (
      <main className="room-view">
        <EmptyState icon="userPlus" title="Einladung">
          <p className="muted">Nimm die Einladung in der Seitenleiste an, um den Raum zu öffnen.</p>
        </EmptyState>
      </main>
    );
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length) setFiles((f) => [...f, ...dropped]);
  };

  return (
    <main
      className="room-view"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={onDrop}
    >
      <RoomHeader roomId={roomId} />
      {isVoiceRoom(room) && <VoicePanel room={room} />}
      {/* Eigene Schlüssel je Kind: gleiche Schlüssel unter Geschwistern führen zu doppelt gezeichneten Zeitleisten */}
      <Timeline key={`timeline:${roomId}`} roomId={roomId} />
      <Composer key={`composer:${roomId}`} roomId={roomId} files={files} setFiles={setFiles} />
      {dragging && (
        <div className="drop-overlay" onDragLeave={() => setDragging(false)}>
          <Icon name="paperclip" size={36} />
          <p>Dateien hier ablegen</p>
        </div>
      )}
    </main>
  );
}

function RoomHeader({ roomId }: { roomId: string }) {
  const room = useStore((s) => s.rooms[roomId]);
  const me = useStore((s) => s.session?.userId ?? '');
  const direct = useStore((s) => s.direct);
  const panel = useStore((s) => s.rightPanel);
  const muted = useStore((s) => s.muted.has(roomId));
  const partner = dmPartner(room, me, direct);
  const presence = useStore((s) => (partner ? s.presence[partner] : undefined));
  if (!room) return null;
  const name = roomName(room, me, direct);
  const topic = roomTopic(room);
  const self = isSelfChat(room, me, direct);
  const count = joinedIds(room).length;
  let subtitle = topic;
  if (partner) subtitle = presence?.statusMsg ? `${presenceLabel(presence)} · ${presence.statusMsg}` : presenceLabel(presence);
  else if (self) subtitle = 'Nur für dich sichtbar';
  else if (!subtitle) subtitle = `${count} ${count === 1 ? 'Mitglied' : 'Mitglieder'}`;
  const toggle = (p: 'members' | 'search') => setState((s) => ({ rightPanel: s.rightPanel === p ? null : p }));
  const toggleMute = () =>
    void setRoomMuted(roomId, !muted)
      .then(() =>
        toast(muted ? 'Benachrichtigungen für diesen Raum sind wieder an' : 'Raum stummgeschaltet – nur Erwähnungen benachrichtigen noch', 'success'),
      )
      .catch(errorToast);

  return (
    <header className="room-header">
      <button className="icon-btn back-btn" onClick={() => navigate(null)} aria-label="Zurück zur Raumliste">
        <Icon name="chevronLeft" />
      </button>
      <button
        className="room-header-main"
        onClick={() => (partner ? openModal({ kind: 'profile', userId: partner, roomId }) : openModal({ kind: 'roomSettings', roomId }))}
      >
        <Avatar mxc={roomAvatar(room, me, direct)} name={self ? 'Notizen' : name} id={partner ?? room.id} size={38} presence={presence?.presence} />
        <span className="room-header-text">
          <span className="room-header-name">
            {isVoiceRoom(room) && <Icon name="volume" size={15} />}
            {isEncrypted(room) && <Icon name="lock" size={14} />}
            {name}
          </span>
          <span className="room-header-topic" title={topic || undefined}>{subtitle}</span>
        </span>
      </button>
      <div className="room-header-actions">
        <button className={`icon-btn${panel === 'search' ? ' active' : ''}`} onClick={() => toggle('search')} title="Nachrichten durchsuchen" aria-label="Nachrichten durchsuchen" aria-pressed={panel === 'search'}>
          <Icon name="search" />
        </button>
        {!self && (
          <button
            className={`icon-btn${muted ? ' active' : ''}`}
            onClick={toggleMute}
            title={muted ? 'Stummschaltung aufheben' : 'Raum stummschalten'}
            aria-label={muted ? 'Stummschaltung aufheben' : 'Raum stummschalten'}
            aria-pressed={muted}
          >
            <Icon name={muted ? 'bellOff' : 'bell'} />
          </button>
        )}
        {!self && (
          <button className={`icon-btn${panel === 'members' ? ' active' : ''}`} onClick={() => toggle('members')} title="Mitglieder" aria-label="Mitglieder" aria-pressed={panel === 'members'}>
            <Icon name="users" />
          </button>
        )}
        <button className="icon-btn" onClick={() => openModal({ kind: 'roomSettings', roomId })} title="Raumeinstellungen" aria-label="Raumeinstellungen">
          <Icon name="settings" />
        </button>
      </div>
    </header>
  );
}

export function HomeView() {
  const name = useStore((s) => s.profile.displayName);
  return (
    <main className="room-view home-view">
      <div className="home">
        <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={72} height={72} />
        <h1>Willkommen{name ? `, ${name.split(' ')[0]}` : ''}!</h1>
        <p className="muted">Wähle links einen Raum oder starte etwas Neues.</p>
        <div className="home-actions">
          <button className="home-card" onClick={() => openModal({ kind: 'startChat' })}>
            <Icon name="messagePlus" size={24} />
            <strong>Direktnachricht</strong>
            <span>Mit einer Kollegin oder einem Kollegen schreiben</span>
          </button>
          <button className="home-card" onClick={() => openModal({ kind: 'createRoom' })}>
            <Icon name="users" size={24} />
            <strong>Raum erstellen</strong>
            <span>Gruppenchat oder Sprachkanal für ein Team</span>
          </button>
          <button className="home-card" onClick={() => openModal({ kind: 'browseRooms' })}>
            <Icon name="compass" size={24} />
            <strong>Räume entdecken</strong>
            <span>Öffentlichen Räumen beitreten</span>
          </button>
        </div>
      </div>
    </main>
  );
}
