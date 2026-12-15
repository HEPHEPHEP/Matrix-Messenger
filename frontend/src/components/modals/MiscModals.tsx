import { type KeyboardEvent, useEffect, useMemo, useState } from 'react';
import { navigate } from '../../lib/client';
import type { MediaSource } from '../../lib/attachments';
import { downloadMedia, useMedia } from '../../lib/media';
import { dmPartner, isVoiceRoom, roomAvatar, roomName } from '../../lib/room';
import { closeModal, type ConfirmOptions, errorToast, useStore } from '../../store';
import { Avatar, ModalFrame, Spinner } from '../common';
import { Icon } from '../Icon';

export function ConfirmModal({ options }: { options: ConfirmOptions }) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await options.onConfirm();
      closeModal();
    } catch (err) {
      errorToast(err);
      setBusy(false);
    }
  };
  return (
    <ModalFrame
      title={options.title}
      className="confirm-modal"
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeModal} disabled={busy}>Abbrechen</button>
          <button autoFocus className={`btn ${options.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => void confirm()} disabled={busy}>
            {busy ? <Spinner size={16} /> : options.confirmLabel}
          </button>
        </>
      }
    >
      <p>{options.message}</p>
    </ModalFrame>
  );
}

export function Lightbox({ src, name }: { src: MediaSource; name: string }) {
  const { url, error } = useMedia(src);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && closeModal();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={name} onClick={(e) => e.target === e.currentTarget && closeModal()}>
      <div className="lightbox-bar">
        <span className="lightbox-name">{name}</span>
        <button className="icon-btn" onClick={() => void downloadMedia(src, name).catch(errorToast)} title="Herunterladen" aria-label="Herunterladen">
          <Icon name="download" />
        </button>
        <button className="icon-btn" onClick={closeModal} title="Schließen" aria-label="Schließen">
          <Icon name="x" />
        </button>
      </div>
      {url ? <img src={url} alt={name} onClick={closeModal} /> : error ? <p>Bild nicht verfügbar</p> : <Spinner size={32} />}
    </div>
  );
}

/** Schnellwechsel zwischen Räumen (Strg+K). */
export function QuickSwitch() {
  const rooms = useStore((s) => s.rooms);
  const me = useStore((s) => s.session?.userId ?? '');
  const direct = useStore((s) => s.direct);
  const [q, setQ] = useState('');
  const [index, setIndex] = useState(0);
  const list = useMemo(() => {
    const query = q.trim().toLowerCase();
    return Object.values(rooms)
      .filter((r) => r.membership === 'join')
      .map((r) => ({ room: r, name: roomName(r, me, direct) }))
      .filter(({ name }) => !query || name.toLowerCase().includes(query))
      .sort((a, b) => {
        if (query) {
          const ap = a.name.toLowerCase().startsWith(query) ? 0 : 1;
          const bp = b.name.toLowerCase().startsWith(query) ? 0 : 1;
          if (ap !== bp) return ap - bp;
        }
        return b.room.lastTs - a.room.lastTs;
      })
      .slice(0, 10);
  }, [rooms, q, me, direct]);

  const open = (id: string) => {
    navigate(id);
    closeModal();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setIndex((i) => (i + d + list.length) % Math.max(1, list.length));
    } else if (e.key === 'Enter' && list[index]) {
      e.preventDefault();
      open(list[index].room.id);
    }
  };

  return (
    <ModalFrame title="Raum wechseln" className="quick-switch">
      <div className="search-input">
        <Icon name="search" size={16} />
        <input
          autoFocus
          placeholder="Raumname eingeben …"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKey}
        />
      </div>
      <ul className="pick-list" role="listbox">
        {list.map(({ room, name }, i) => (
          <li key={room.id} role="option" aria-selected={i === index} className={`pick-row clickable${i === index ? ' selected' : ''}`} onClick={() => open(room.id)} onMouseEnter={() => setIndex(i)}>
            <Avatar mxc={roomAvatar(room, me, direct)} name={name} id={dmPartner(room, me, direct) ?? room.id} size={30} />
            <span className="pick-text">
              <strong>{name}</strong>
            </span>
            {isVoiceRoom(room) && <Icon name="volume" size={14} />}
            {room.unread > 0 && <span className="badge">{room.unread}</span>}
          </li>
        ))}
        {!list.length && <li className="muted center">Kein Raum gefunden</li>}
      </ul>
    </ModalFrame>
  );
}
