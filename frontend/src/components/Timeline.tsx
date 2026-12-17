import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { plainText, replyTarget } from '../lib/actions';
import { loadOlder, markRead } from '../lib/client';
import { formatDay, sameDay } from '../lib/format';
import { POLL_START_TYPES } from '../lib/polls';
import { mentionsUser } from '../lib/pushrules';
import { type RoomData, can, joinedIds, memberName, receiptsActive, roomName, roomTopic, roomAvatar } from '../lib/room';
import * as T from '../lib/timeline';
import type { Json, LocalEvent } from '../lib/types';
import { getState, openModal, toast, useStore } from '../store';
import { Avatar, Spinner } from './common';
import { Icon } from './Icon';
import { MessageItem, RECEIPT_AVATARS, type ReplyInfo, SystemLine, systemText } from './Message';

const GROUP_MS = 5 * 60 * 1000;
const MESSAGE_TYPES = new Set(['m.room.message', 'm.sticker', 'm.room.encrypted', ...POLL_START_TYPES]);

type Item =
  | { kind: 'date'; key: string; ts: number }
  | { kind: 'marker'; key: string }
  | { kind: 'system'; key: string; text: string; ts: number }
  | {
      kind: 'msg';
      key: string;
      ev: LocalEvent;
      content: Json;
      edited: boolean;
      editedTs?: number;
      continuation: boolean;
      reply?: ReplyInfo;
      mentionsMe: boolean;
    };

function buildItems(tl: T.Timeline, room: RoomData, me: string, myName: string, hideDeleted: boolean, marker?: string) {
  const items: Item[] = [];
  const byId = new Map(tl.events.map((e) => [e.event_id, e]));
  let lastTs = 0;
  let lastSender: string | null = null;
  let lastWasMsg = false;
  let markerPending = false;
  for (const ev of tl.events) {
    const isMsg = MESSAGE_TYPES.has(ev.type);
    let system: string | null = null;
    if (!isMsg) {
      system = systemText(ev, room);
      if (!system) {
        if (ev.event_id === marker) markerPending = true;
        continue;
      }
    }
    if (isMsg && T.isRedacted(ev) && hideDeleted) {
      if (ev.event_id === marker) markerPending = true;
      continue;
    }
    if (!lastTs || !sameDay(lastTs, ev.origin_server_ts)) {
      items.push({ kind: 'date', key: `d${ev.origin_server_ts}`, ts: ev.origin_server_ts });
      lastSender = null;
    }
    if (markerPending && ev.sender !== me) {
      items.push({ kind: 'marker', key: 'marker' });
      markerPending = false;
      lastSender = null;
    }
    if (system) {
      items.push({ kind: 'system', key: ev.event_id, text: system, ts: ev.origin_server_ts });
      lastWasMsg = false;
    } else {
      const { content, edited, editedTs } = T.displayContent(tl, ev);
      const continuation = lastWasMsg && lastSender === ev.sender && ev.origin_server_ts - lastTs < GROUP_MS;
      let reply: ReplyInfo | undefined;
      const target = replyTarget(content);
      if (target) {
        const tev = byId.get(target);
        const legacy = content['x-reply-preview'] as Json | undefined;
        if (tev) {
          reply = {
            eventId: target,
            sender: tev.sender,
            senderName: memberName(room, tev.sender),
            text: T.isRedacted(tev) ? 'Nachricht gelöscht' : plainText(T.displayContent(tl, tev).content).slice(0, 160),
            missing: false,
          };
        } else {
          reply = {
            eventId: target,
            senderName: legacy ? String(legacy.sender ?? '') : 'Antwort',
            text: legacy ? String(legacy.body ?? '').slice(0, 160) : 'Ursprüngliche Nachricht anzeigen',
            missing: true,
          };
        }
      }
      const key = ev.unsigned?.transaction_id ? `t:${ev.unsigned.transaction_id}` : ev.event_id;
      items.push({
        kind: 'msg',
        key,
        ev,
        content,
        edited,
        editedTs,
        continuation,
        reply,
        mentionsMe: ev.sender !== me && mentionsUser(content, me, myName),
      });
      lastWasMsg = true;
    }
    lastSender = ev.sender;
    lastTs = ev.origin_server_ts;
    if (ev.event_id === marker) markerPending = true;
  }
  return items;
}

/** Lesebestätigungen anderer: Benutzer → nächstgelegene angezeigte Nachricht. */
function receiptMap(tl: T.Timeline, room: RoomData, me: string, items: Item[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const shown = new Set(items.filter((i) => i.kind === 'msg').map((i) => (i as { ev: LocalEvent }).ev.event_id));
  const index = new Map(tl.events.map((e, i) => [e.event_id, i]));
  const nearest: (string | undefined)[] = [];
  let cur: string | undefined;
  tl.events.forEach((e, i) => {
    if (shown.has(e.event_id)) cur = e.event_id;
    nearest[i] = cur;
  });
  for (const [userId, r] of Object.entries(room.receipts)) {
    if (userId === me) continue;
    const idx = T.receiptIndex(tl, r.eventId, index);
    if (idx < 0) continue;
    const target = nearest[idx];
    if (!target) continue;
    const ev = tl.events[index.get(target)!];
    if (ev.sender === userId) continue;
    const list = out.get(target) ?? [];
    list.push(userId);
    out.set(target, list);
  }
  return out;
}

/**
 * Breite der Spalte für Lesebestätigungen rechts neben den Nachrichten (px): Platz für so viele Avatare, wie
 * es andere Mitglieder gibt, und für „+N“. Sie bleibt immer frei, damit eintreffende Bestätigungen nichts verschieben.
 */
function receiptsWidth(others: number) {
  if (others <= 0) return 0;
  const avatars = Math.min(others, RECEIPT_AVATARS);
  const rest = others - avatars;
  return 18 + (avatars - 1) * 10 + (rest > 9 ? 22 : rest > 0 ? 16 : 0);
}

export function Timeline({ roomId }: { roomId: string }) {
  const tl = useStore((s) => s.timelines[roomId]);
  const room = useStore((s) => s.rooms[roomId]);
  const me = useStore((s) => s.session?.userId ?? '');
  const myName = useStore((s) => s.profile.displayName);
  const direct = useStore((s) => s.direct);
  const hideDeleted = useStore((s) => s.me?.settings.deleted_display === 'hide');
  const showReceipts = useStore((s) => s.prefs.showReceipts);
  const dmReceipts = useStore((s) => s.accountPrefs.dmReceipts);
  const loading = useStore((s) => !!s.loadingHistory[roomId]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prev = useRef<{ first?: string; height: number }>({ height: 0 });
  const [showJump, setShowJump] = useState(false);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [marker] = useState(() => (room && room.unread > 0 ? (room.fullyRead ?? room.receipts[me]?.eventId) : undefined));

  const items = useMemo(
    () => (tl && room ? buildItems(tl, room, me, myName, hideDeleted, marker) : []),
    [tl, room, me, myName, hideDeleted, marker],
  );
  // Lesebestätigungen: eigene Anzeige-Einstellung, Raumeinstellung, in Direktnachrichten die Konto-Einstellung
  const receiptsOn = showReceipts && receiptsActive(room, direct, dmReceipts);
  const prevReceipts = useRef(new Map<string, string[]>());
  const receipts = useMemo(() => {
    const next = receiptsOn && tl && room ? receiptMap(tl, room, me, items) : new Map<string, string[]>();
    // Unveränderte Listen wiederverwenden, damit nur betroffene Nachrichten neu zeichnen
    for (const [id, list] of next) {
      const old = prevReceipts.current.get(id);
      if (old && old.join() === list.join()) next.set(id, old);
    }
    prevReceipts.current = next;
    return next;
  }, [tl, room, me, items, receiptsOn]);
  const others = room ? joinedIds(room).filter((id) => id !== me).length : 0;
  const receiptsSpace = receiptsOn ? receiptsWidth(others) : 0;
  const canRedact = room ? can(room, me, 'redact') : false;
  // Nachrichten brauchen vom Raum nur die Mitglieder: Tippen oder Lesebestätigungen zeichnen sie nicht neu
  const memberState = room?.state['m.room.member'];
  const memberRoom = useMemo(
    () => (room ? ({ ...room, state: { 'm.room.member': memberState ?? {} }, typing: [], receipts: {} } as RoomData) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [room?.id, memberState],
  );
  const reactionCache = useRef(new WeakMap<object, T.ReactionGroup[]>());
  const reactionsOf = (eventId: string): T.ReactionGroup[] => {
    const byKey = tl?.relations.reactions[eventId];
    if (!tl || !byKey) return NO_REACTIONS;
    let list = reactionCache.current.get(byKey);
    if (!list) {
      list = T.reactionsFor(tl, eventId, me);
      reactionCache.current.set(byKey, list);
    }
    return list;
  };

  // Scrollposition: unten bleiben bzw. beim Nachladen älterer Nachrichten die Position halten
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const first = tl?.events[0]?.event_id;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
    else if (prev.current.first && first !== prev.current.first) el.scrollTop += el.scrollHeight - prev.current.height;
    prev.current = { first, height: el.scrollHeight };
    if (atBottom.current) markRead(roomId);
    // Zu wenig Inhalt für einen Rollbalken: weitere Nachrichten laden
    if (tl && !tl.atStart && el.scrollHeight <= el.clientHeight + 200) void loadOlder(roomId);
  }, [items, roomId, tl]);

  useEffect(() => {
    const el = scrollRef.current;
    const inner = innerRef.current;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
      prev.current.height = el.scrollHeight;
    });
    ro.observe(inner);
    const onVisible = () => atBottom.current && markRead(roomId);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      ro.disconnect();
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [roomId]);

  const onScroll = () => {
    const el = scrollRef.current!;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = dist < 80;
    setShowJump(dist > 500);
    if (atBottom.current) markRead(roomId);
    if (el.scrollTop < 400) void loadOlder(roomId);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottom.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const jumpTo = useCallback(
    async (eventId: string) => {
      for (let i = 0; i < 8; i++) {
        const el = scrollRef.current?.querySelector(`[data-event-id="${CSS.escape(eventId)}"]`);
        if (el) {
          atBottom.current = false;
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          setFlashId(eventId);
          setTimeout(() => setFlashId(null), 2000);
          return;
        }
        const cur = getState().timelines[roomId];
        if (!cur || cur.atStart) break;
        await loadOlder(roomId);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
      toast('Die ursprüngliche Nachricht ist nicht mehr verfügbar');
    },
    [roomId],
  );

  // Sprung aus der Suche
  useEffect(() => {
    const onJumpEvent = (e: Event) => void jumpTo((e as CustomEvent<string>).detail);
    window.addEventListener('mm:jump', onJumpEvent);
    return () => window.removeEventListener('mm:jump', onJumpEvent);
  }, [jumpTo]);

  // Klicks auf Erwähnungen öffnen das Profil
  const onClick = (e: React.MouseEvent) => {
    const pill = (e.target as HTMLElement).closest<HTMLElement>('.pill[data-user-id]');
    if (pill) openModal({ kind: 'profile', userId: pill.dataset.userId!, roomId });
  };

  if (!room || !tl) {
    return (
      <div className="timeline-loading">
        <Spinner size={28} />
      </div>
    );
  }

  return (
    <div className="timeline-wrap">
      <div
        className={`timeline${receiptsSpace ? ' with-receipts' : ''}`}
        style={receiptsSpace ? { ['--receipts-w' as string]: `${receiptsSpace}px` } : undefined}
        ref={scrollRef}
        onScroll={onScroll}
        onClick={onClick}
      >
        <div className="timeline-inner" ref={innerRef}>
          {tl.atStart ? (
            <RoomIntro room={room} me={me} direct={direct} />
          ) : (
            <div className="timeline-more">{loading ? <Spinner /> : <button className="link-btn" onClick={() => void loadOlder(roomId)}>Ältere Nachrichten laden</button>}</div>
          )}
          {items.map((item) => (
            <Fragment key={item.key}>
              {item.kind === 'date' && (
                <div className="date-sep">
                  <span>{formatDay(item.ts)}</span>
                </div>
              )}
              {item.kind === 'marker' && (
                <div className="unread-marker">
                  <span>Neue Nachrichten</span>
                </div>
              )}
              {item.kind === 'system' && <SystemLine text={item.text} ts={item.ts} />}
              {item.kind === 'msg' && (
                <MessageItem
                  ev={item.ev}
                  room={memberRoom!}
                  content={item.content}
                  edited={item.edited}
                  editedTs={item.editedTs}
                  reactions={reactionsOf(item.ev.event_id)}
                  continuation={item.continuation}
                  reply={item.reply}
                  readBy={receipts.get(item.ev.event_id) ?? EMPTY}
                  mine={item.ev.sender === me}
                  canRedact={canRedact}
                  highlighted={flashId === item.ev.event_id}
                  mentionsMe={item.mentionsMe}
                  onJump={jumpTo}
                />
              )}
            </Fragment>
          ))}
        </div>
      </div>
      {showJump && (
        <button className="jump-bottom" onClick={scrollToBottom} aria-label="Zu den neuesten Nachrichten">
          <Icon name="arrowDown" size={18} />
          {room.unread > 0 && <span className="badge">{room.unread}</span>}
        </button>
      )}
      <TypingIndicator room={room} />
    </div>
  );
}

const EMPTY: string[] = [];
const NO_REACTIONS: T.ReactionGroup[] = [];

function RoomIntro({ room, me, direct }: { room: RoomData; me: string; direct: Set<string> }) {
  const name = roomName(room, me, direct);
  const topic = roomTopic(room);
  return (
    <div className="room-intro">
      <Avatar mxc={roomAvatar(room, me, direct)} name={name} id={room.id} size={64} />
      <h2>{name}</h2>
      <p className="muted">{direct.has(room.id) ? 'Das ist der Anfang eurer Unterhaltung.' : `Das ist der Anfang von „${name}“.`}</p>
      {topic && <p className="room-intro-topic">{topic}</p>}
    </div>
  );
}

function TypingIndicator({ room }: { room: RoomData }) {
  const names = room.typing.map((id) => memberName(room, id));
  const text =
    names.length === 0
      ? ''
      : names.length === 1
        ? `${names[0]} schreibt`
        : names.length === 2
          ? `${names[0]} und ${names[1]} schreiben`
          : 'Mehrere Personen schreiben';
  return (
    <div className={`typing-indicator${text ? ' visible' : ''}`} aria-live="polite">
      {text && (
        <>
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {text} …
        </>
      )}
    </div>
  );
}
