/** Darstellung einzelner Events: Nachrichten (Text, Bild, Datei, Audio, Video), Systemzeilen. */
import { memo, useMemo, useState } from 'react';
import {
  discardLocal,
  formatSize,
  plainText,
  redactMessage,
  retrySend,
  toggleReaction,
} from '../lib/actions';
import { formatFull, formatShort, formatTime, sameDay } from '../lib/format';
import { renderMarkdown, renderPlain } from '../lib/markdown';
import { POLL_START_TYPES } from '../lib/polls';
import { mediaSourceOf, thumbnailSourceOf } from '../lib/attachments';
import { downloadMedia, useMedia } from '../lib/media';
import { RECEIPTS_STATE, type RoomData, localpart, memberAvatar, memberName } from '../lib/room';
import { decorateHtml, isEmojiOnly, sanitizeHtml } from '../lib/sanitize';
import { type ReactionGroup, readersOf } from '../lib/timeline';
import type { Json, LocalEvent, MatrixEvent } from '../lib/types';
import { QUICK_REACTIONS } from '../lib/emoji-data';
import { confirmAction, errorToast, getState, openModal, setState, toast, useStore } from '../store';
import { Avatar, displayUserId, Popover, Spinner, useHue } from './common';
import { EmojiPickerPopover } from './EmojiPicker';
import { Icon } from './Icon';
import { PollBody } from './Poll';

export interface ReplyInfo {
  eventId: string;
  sender?: string;
  senderName: string;
  text: string;
  avatar?: string;
  missing: boolean;
}

export interface MessageProps {
  ev: LocalEvent;
  room: RoomData;
  content: Json;
  edited: boolean;
  editedTs?: number;
  reactions: ReactionGroup[];
  continuation: boolean;
  reply?: ReplyInfo;
  readBy: string[];
  mine: boolean;
  canRedact: boolean;
  highlighted: boolean;
  mentionsMe: boolean;
  onJump: (eventId: string) => void;
}

/* ── Inhalt ─────────────────────────────────────────────────────────────── */

function stripReplyFallback(body: string) {
  return body.startsWith('> <') ? body.replace(/^(>.*\n)+\n?/, '') : body;
}

function TextBody({ content, emote, senderName }: { content: Json; emote: boolean; senderName: string }) {
  const emojiMap = useStore((s) => s.emojiMap);
  const markdown = useStore((s) => s.prefs.markdown);
  const html = useMemo(() => {
    if (content.format === 'org.matrix.custom.html' && typeof content.formatted_body === 'string') {
      return sanitizeHtml(content.formatted_body, emojiMap);
    }
    const body = stripReplyFallback(String(content.body ?? ''));
    return decorateHtml(markdown ? renderMarkdown(body) : renderPlain(body), emojiMap);
  }, [content, emojiMap, markdown]);
  const jumbo = useMemo(() => isEmojiOnly(String(content.body ?? ''), emojiMap), [content, emojiMap]);
  return (
    <div className={`msg-text${jumbo ? ' jumbo' : ''}${content.msgtype === 'm.notice' ? ' notice' : ''}`}>
      {emote && <span className="emote-name">* {senderName} </span>}
      <span dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

function captionOf(content: Json): string | null {
  if (typeof content['x-caption'] === 'string' && content['x-caption']) return content['x-caption'];
  if (typeof content.filename === 'string' && typeof content.body === 'string' && content.body !== content.filename) return content.body;
  return null;
}

function Caption({ content }: { content: Json }) {
  const caption = captionOf(content);
  if (!caption) return null;
  const c: Json =
    typeof content.formatted_body === 'string' && content.format === 'org.matrix.custom.html'
      ? { format: content.format, formatted_body: content.formatted_body, body: caption }
      : { body: caption };
  return <TextBody content={c} emote={false} senderName="" />;
}

function useLocalFileUrl(file?: File) {
  return useMemo(() => (file ? URL.createObjectURL(file) : undefined), [file]);
}

function ImageBody({ ev, content }: { ev: LocalEvent; content: Json }) {
  const info = (content.info as Json) ?? {};
  const w = Number(info.w) || 320;
  const h = Number(info.h) || 240;
  const scale = Math.min(1, 320 / w, 320 / h);
  const dw = Math.max(80, Math.round(w * scale));
  const dh = Math.max(60, Math.round(h * scale));
  const source = mediaSourceOf(content);
  const localUrl = useLocalFileUrl(ev.local?.file);
  const animated = info.mimetype === 'image/gif';
  // Verschlüsselte Bilder: eigenes Vorschaubild (falls mitgeschickt), sonst das Original
  const shown = thumbnailSourceOf(content) ?? source;
  const thumb = typeof shown === 'string' && !animated ? ({ width: 640, height: 640, method: 'scale' } as const) : undefined;
  const { url, error } = useMedia(localUrl ? undefined : shown, thumb);
  const src = localUrl ?? url;
  const name = String(content.filename ?? content.body ?? 'Bild');
  return (
    <div className="msg-media">
      <button
        className="msg-image"
        style={{ width: dw, aspectRatio: `${w} / ${h}`, maxHeight: dh }}
        onClick={() => source && openModal({ kind: 'lightbox', src: source, name, mimetype: String(info.mimetype ?? '') })}
        aria-label={`Bild öffnen: ${name}`}
        disabled={!source}
      >
        {src ? <img src={src} alt={name} draggable={false} /> : error ? <span className="media-error">Bild nicht verfügbar</span> : <Spinner />}
        {ev.local?.status === 'sending' && ev.local.progress !== undefined && ev.local.progress < 1 && (
          <span className="upload-progress" style={{ ['--p' as string]: ev.local.progress }} />
        )}
      </button>
      <Caption content={content} />
    </div>
  );
}

function fileExt(name: string) {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return ext.length <= 5 ? ext : '';
}

function FileBody({ ev, content }: { ev: LocalEvent; content: Json }) {
  const info = (content.info as Json) ?? {};
  const name = String(content.filename ?? content.body ?? 'Datei');
  const ext = fileExt(name);
  const source = mediaSourceOf(content);
  const [busy, setBusy] = useState(false);
  const progress = ev.local?.status === 'sending' ? ev.local.progress : undefined;
  const download = async () => {
    if (!source) return;
    setBusy(true);
    try {
      await downloadMedia(source, name);
    } catch (err) {
      errorToast(err, 'Download fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="msg-media">
      <div className="file-card">
        <span className="file-icon" data-ext={ext}>
          <Icon name="file" size={22} />
          {ext && <span>{ext}</span>}
        </span>
        <span className="file-info">
          <span className="file-name" title={name}>{name}</span>
          <span className="file-size">
            {progress !== undefined ? `Wird hochgeladen … ${Math.round(progress * 100)} %` : info.size ? formatSize(Number(info.size)) : ''}
          </span>
        </span>
        <button className="icon-btn" onClick={download} disabled={!source || busy} title="Herunterladen" aria-label={`${name} herunterladen`}>
          {busy ? <Spinner size={16} /> : <Icon name="download" />}
        </button>
      </div>
      <Caption content={content} />
    </div>
  );
}

function PlayableBody({ ev, content, kind }: { ev: LocalEvent; content: Json; kind: 'audio' | 'video' }) {
  const [load, setLoad] = useState(false);
  const source = mediaSourceOf(content);
  const localUrl = useLocalFileUrl(ev.local?.file);
  const { url, error } = useMedia(load && !localUrl ? source : undefined);
  const src = localUrl ?? url;
  const name = String(content.filename ?? content.body ?? (kind === 'audio' ? 'Audio' : 'Video'));
  if (!load && !localUrl) {
    return (
      <div className="msg-media">
        <button className="file-card playable" onClick={() => setLoad(true)} disabled={!source}>
          <span className="file-icon">
            <Icon name={kind === 'audio' ? 'volume' : 'image'} size={22} />
          </span>
          <span className="file-info">
            <span className="file-name">{name}</span>
            <span className="file-size">{kind === 'audio' ? 'Audio abspielen' : 'Video abspielen'}</span>
          </span>
        </button>
        <Caption content={content} />
      </div>
    );
  }
  return (
    <div className="msg-media">
      {src ? (
        kind === 'audio' ? <audio controls src={src} autoPlay={!localUrl} /> : <video controls src={src} autoPlay={!localUrl} className="msg-video" />
      ) : error ? (
        <span className="media-error">Nicht verfügbar</span>
      ) : (
        <Spinner />
      )}
      <Caption content={content} />
    </div>
  );
}

/** Verschlüsselte Nachricht, für die dieses Gerät (noch) keinen Schlüssel hat. */
function UndecryptableBody({ ev }: { ev: LocalEvent }) {
  const crypto = useStore((s) => s.crypto);
  const status = ev.e2e?.status;
  let text = 'Diese Nachricht konnte nicht entschlüsselt werden.';
  if (!status && crypto.status === 'loading') text = 'Wird entschlüsselt …';
  else if (crypto.status === 'failed' || crypto.status === 'off') text = 'Verschlüsselte Nachricht – die Verschlüsselung ist auf diesem Gerät nicht verfügbar.';
  else if (status === 'missing') text = 'Verschlüsselte Nachricht – der Schlüssel dafür fehlt auf diesem Gerät.';
  return (
    <div className="msg-text msg-placeholder" title={ev.e2e?.note}>
      <Icon name="lock" size={14} /> {text}
      {status === 'missing' && crypto.backup === 'locked' && (
        <>
          {' '}
          <button className="link-btn" onClick={() => openModal({ kind: 'recoveryKey', mode: 'restore' })}>
            Mit Wiederherstellungsschlüssel entsperren
          </button>
        </>
      )}
    </div>
  );
}

function Body({ ev, content, senderName, room }: { ev: LocalEvent; content: Json; senderName: string; room: RoomData }) {
  if (ev.type === 'm.room.encrypted') return <UndecryptableBody ev={ev} />;
  if (POLL_START_TYPES.has(ev.type)) return <PollBody ev={ev} content={content} room={room} />;
  if (ev.type === 'm.sticker') return <ImageBody ev={ev} content={{ ...content, msgtype: 'm.image' }} />;
  switch (content.msgtype) {
    case 'm.image':
      return <ImageBody ev={ev} content={content} />;
    case 'm.file':
      return <FileBody ev={ev} content={content} />;
    case 'm.audio':
      return <PlayableBody ev={ev} content={content} kind="audio" />;
    case 'm.video':
      return <PlayableBody ev={ev} content={content} kind="video" />;
    default:
      return <TextBody content={content} emote={content.msgtype === 'm.emote'} senderName={senderName} />;
  }
}

/* ── Nachricht mit Kopf, Antwort, Reaktionen und Aktionen ───────────────── */

export const MessageItem = memo(function MessageItem(props: MessageProps) {
  const { ev, room, content, edited, editedTs, reactions, continuation, reply, readBy, mine, canRedact, highlighted, mentionsMe, onJump } = props;
  const me = useStore((s) => s.session?.userId ?? '');
  const compact = useStore((s) => s.prefs.compact);
  const [picker, setPicker] = useState<DOMRect | null>(null);
  // Liste „Gelesen von“: bleibt offen, auch wenn die Avatare zu einer neueren Nachricht weiterwandern
  const [readers, setReaders] = useState<{ rect: DOMRect; el: HTMLElement } | null>(null);
  const senderName = memberName(room, ev.sender);
  const redacted = !!ev.unsigned?.redacted_because;
  const forwarded = !!content['x-forwarded'];
  const isText = ['m.text', 'm.emote', 'm.notice'].includes(String(content.msgtype));
  const status = ev.local?.status;
  const real = !ev.event_id.startsWith('~');
  const roomId = room.id;
  // Im verschlüsselten Raum unverschlüsselt angekommen (anderer Client oder vom Server eingeschleust): kenntlich machen
  const encryption = room.state['m.room.encryption']?.[''];
  const encryptedSince = encryption && 'origin_server_ts' in encryption ? encryption.origin_server_ts : undefined;
  const unencrypted =
    encryptedSince !== undefined && real && !ev.local && !ev.e2e && !redacted && ev.type !== 'm.room.encrypted' && ev.origin_server_ts > encryptedSince;

  const startReply = () => {
    setState((s) => ({ replyTo: { ...s.replyTo, [roomId]: ev.event_id }, editing: { ...s.editing, [roomId]: undefined } }));
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();
  };
  const startEdit = () => {
    setState((s) => ({ editing: { ...s.editing, [roomId]: ev.event_id }, replyTo: { ...s.replyTo, [roomId]: undefined } }));
  };
  const remove = () =>
    confirmAction({
      title: 'Nachricht löschen',
      message: mine ? 'Diese Nachricht wird für alle gelöscht.' : `Diese Nachricht von ${senderName} wird für alle gelöscht.`,
      confirmLabel: 'Löschen',
      danger: true,
      onConfirm: () => redactMessage(roomId, ev.event_id),
    });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainText(content));
      toast('Text kopiert', 'success', 2000);
    } catch {
      toast('Kopieren nicht möglich', 'error');
    }
  };

  // Lesebestätigungen stehen rechts in der letzten Zeile der Nachricht (eigene Spalte, nichts verschiebt sich)
  const receipts = (
    <>
      {readBy.length > 0 && (
        <Receipts
          room={room}
          userIds={readBy}
          open={!!readers}
          onToggle={(el) => setReaders((cur) => (cur ? null : { rect: el.getBoundingClientRect(), el }))}
        />
      )}
      {readers && (
        <ReadersPopover
          anchor={readers.rect}
          ignore={readers.el}
          room={room}
          eventId={ev.event_id}
          sender={ev.sender}
          here={readBy}
          onClose={() => setReaders(null)}
        />
      )}
    </>
  );

  if (redacted) {
    return (
      <div className={`msg msg-redacted${continuation ? ' cont' : ''}`} data-event-id={ev.event_id}>
        <div className="msg-gutter">{!continuation && <Avatar mxc={memberAvatar(room, ev.sender)} name={senderName} id={ev.sender} size={compact ? 28 : 36} />}</div>
        <div className="msg-main">
          {!continuation && <MessageHeader room={room} ev={ev} senderName={senderName} />}
          <div className="msg-text msg-placeholder">
            <Icon name="trash" size={13} /> Nachricht gelöscht
          </div>
        </div>
        {receipts}
      </div>
    );
  }

  return (
    <div
      className={`msg${continuation ? ' cont' : ''}${mine ? ' mine' : ''}${highlighted ? ' flash' : ''}${mentionsMe ? ' mention' : ''}${status === 'failed' ? ' failed' : ''}${status === 'sending' ? ' sending' : ''}`}
      data-event-id={ev.event_id}
      tabIndex={-1}
    >
      <div className="msg-gutter">
        {continuation ? (
          <time className="msg-hover-time" dateTime={new Date(ev.origin_server_ts).toISOString()} title={formatFull(ev.origin_server_ts)}>
            {formatTime(ev.origin_server_ts)}
          </time>
        ) : (
          <button className="avatar-btn" onClick={() => openModal({ kind: 'profile', userId: ev.sender, roomId })} aria-label={`Profil von ${senderName}`}>
            <Avatar mxc={memberAvatar(room, ev.sender)} name={senderName} id={ev.sender} size={compact ? 28 : 36} />
          </button>
        )}
      </div>
      <div className="msg-main">
        {!continuation && <MessageHeader room={room} ev={ev} senderName={senderName} />}
        {forwarded && (
          <div className="msg-forwarded">
            <Icon name="forward" size={12} /> Weitergeleitet von <strong>{String(content['x-forwarded-from'] ?? 'Unbekannt')}</strong>
          </div>
        )}
        {reply && (
          <button className="msg-reply" onClick={() => onJump(reply.eventId)} title="Zur ursprünglichen Nachricht">
            <span className="msg-reply-sender">{reply.senderName}</span>
            <span className="msg-reply-text">{reply.text}</span>
          </button>
        )}
        <Body ev={ev} content={content} senderName={senderName} room={room} />
        {edited && (
          <span className="msg-edited" title={editedTs ? `Bearbeitet: ${formatFull(editedTs)}` : undefined}>
            (bearbeitet)
          </span>
        )}
        {unencrypted && (
          <span className="msg-unencrypted" title="Der Raum ist verschlüsselt, diese Nachricht kam aber unverschlüsselt an – ihr Absender ist nicht gesichert.">
            <Icon name="alert" size={12} /> Nicht verschlüsselt
          </span>
        )}
        {status === 'failed' && (
          <div className="msg-failed">
            <Icon name="alert" size={14} /> Nicht gesendet ·{' '}
            <button className="link-btn" onClick={() => void retrySend(roomId, ev)}>Erneut senden</button> ·{' '}
            <button className="link-btn" onClick={() => discardLocal(roomId, ev)}>Verwerfen</button>
          </div>
        )}
        {reactions.length > 0 && (
          <div className="reactions">
            {reactions.map((r) => (
              <button
                key={r.key}
                className={`reaction${r.mine ? ' mine' : ''}`}
                onClick={() => real && void toggleReaction(roomId, ev.event_id, r.key)}
                title={r.senders.map((id) => (id === me ? 'Du' : memberName(room, id))).join(', ')}
              >
                <ReactionKey reactionKey={r.key} />
                <span>{r.senders.length}</span>
              </button>
            ))}
            <button className="reaction reaction-add" onClick={(e) => real && setPicker(e.currentTarget.getBoundingClientRect())} aria-label="Reaktion hinzufügen">
              <Icon name="smilePlus" size={14} />
            </button>
          </div>
        )}
        {status === 'sending' && <span className="msg-status" title="Wird gesendet"><Icon name="clock" size={12} /></span>}
      </div>
      {receipts}
      {real && !status && (
        <div className="msg-actions" role="toolbar" aria-label="Aktionen">
          {QUICK_REACTIONS.slice(0, 3).map((key) => (
            <button key={key} className="action-btn emoji-action" onClick={() => void toggleReaction(roomId, ev.event_id, key)} title={`Mit ${key} reagieren`}>
              {key}
            </button>
          ))}
          <button className="action-btn" onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} title="Reagieren" aria-label="Reagieren">
            <Icon name="smilePlus" size={16} />
          </button>
          <button className="action-btn" onClick={startReply} title="Antworten" aria-label="Antworten">
            <Icon name="reply" size={16} />
          </button>
          {mine && isText && (
            <button className="action-btn" onClick={startEdit} title="Bearbeiten" aria-label="Bearbeiten">
              <Icon name="edit" size={16} />
            </button>
          )}
          {ev.type !== 'm.room.encrypted' && (
            <button className="action-btn" onClick={() => openModal({ kind: 'forward', roomId, eventId: ev.event_id })} title="Weiterleiten" aria-label="Weiterleiten">
              <Icon name="forward" size={16} />
            </button>
          )}
          {isText && (
            <button className="action-btn" onClick={copy} title="Text kopieren" aria-label="Text kopieren">
              <Icon name="copy" size={16} />
            </button>
          )}
          {(mine || canRedact) && (
            <button className="action-btn danger" onClick={remove} title="Löschen" aria-label="Löschen">
              <Icon name="trash" size={16} />
            </button>
          )}
        </div>
      )}
      {picker && (
        <EmojiPickerPopover
          anchor={picker}
          onPick={(emoji) => {
            void toggleReaction(roomId, ev.event_id, emoji);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
});

function ReactionKey({ reactionKey }: { reactionKey: string }) {
  const emojiMap = useStore((s) => s.emojiMap);
  const m = /^:([a-z0-9_+-]{2,32}):$/i.exec(reactionKey);
  const custom = m ? emojiMap.get(m[1].toLowerCase()) : undefined;
  if (custom) return <img className="emoji-custom" src={custom.url} alt={reactionKey} />;
  return <span className="reaction-key">{reactionKey.length > 12 ? `${reactionKey.slice(0, 12)}…` : reactionKey}</span>;
}

function MessageHeader({ room, ev, senderName }: { room: RoomData; ev: MatrixEvent; senderName: string }) {
  const hue = useHue(ev.sender);
  const colored = useStore((s) => s.prefs.coloredNames);
  const showId = useStore((s) => s.prefs.showUserId);
  const withServer = useStore((s) => s.prefs.showServer);
  return (
    <div className="msg-header">
      <button
        className={`msg-sender${colored ? '' : ' plain'}`}
        style={{ ['--hue' as string]: hue }}
        onClick={() => openModal({ kind: 'profile', userId: ev.sender, roomId: room.id })}
      >
        {senderName}
      </button>
      {showId && (
        <span className="msg-userid" title={ev.sender}>
          {displayUserId(ev.sender, withServer)}
        </span>
      )}
      <time dateTime={new Date(ev.origin_server_ts).toISOString()} title={formatFull(ev.origin_server_ts)}>
        {formatTime(ev.origin_server_ts)}
      </time>
    </div>
  );
}

/* ── Lesebestätigungen ──────────────────────────────────────────────────── */

/** Höchstens so viele Avatare zeigt eine Nachricht, die übrigen stehen als „+N“ daneben. */
export const RECEIPT_AVATARS = 3;

function Receipts({ room, userIds, open, onToggle }: { room: RoomData; userIds: string[]; open: boolean; onToggle: (el: HTMLElement) => void }) {
  const shown = userIds.slice(0, RECEIPT_AVATARS);
  const more = userIds.length - shown.length;
  const names = userIds.map((id) => memberName(room, id)).join(', ');
  return (
    <button
      className="receipts"
      onClick={(e) => onToggle(e.currentTarget)}
      title={`Gelesen von ${names}`}
      aria-label={`Gelesen von ${names}`}
      aria-haspopup="dialog"
      aria-expanded={open}
    >
      {shown.map((id) => (
        <Avatar key={id} mxc={memberAvatar(room, id)} name={memberName(room, id)} id={id} size={16} />
      ))}
      {more > 0 && <span className="receipts-more">+{Math.min(more, 99)}</span>}
    </button>
  );
}

const readTime = (ts: number) => (sameDay(ts, Date.now()) ? formatTime(ts) : `${formatShort(ts)}, ${formatTime(ts)}`);

/**
 * Wer die Nachricht gelesen hat: alle, deren Lesebestätigung auf ihr oder einer späteren Nachricht steht. Die Uhrzeit
 * ist nur für die bekannt, die hier stehen geblieben sind (`here`) – bei den anderen gilt sie für eine spätere Nachricht.
 */
function ReadersPopover({
  anchor,
  ignore,
  room,
  eventId,
  sender,
  here,
  onClose,
}: {
  anchor: DOMRect;
  ignore: Element;
  room: RoomData;
  eventId: string;
  sender: string;
  here: string[];
  onClose: () => void;
}) {
  const me = useStore((s) => s.session?.userId ?? '');
  const tl = useStore((s) => s.timelines[room.id]);
  const receipts = useStore((s) => s.rooms[room.id]?.receipts);
  const readers = useMemo(() => {
    if (!tl || !receipts) return [];
    const at = new Set(here);
    const name = (id: string) => memberName(room, id);
    return readersOf(tl, receipts, eventId, [me, sender])
      .map((r) => ({ ...r, here: at.has(r.userId) }))
      .sort((a, b) => Number(b.here) - Number(a.here) || (a.here ? a.ts - b.ts : 0) || name(a.userId).localeCompare(name(b.userId), 'de'));
  }, [tl, receipts, eventId, me, sender, here, room]);

  return (
    <Popover anchor={anchor} ignore={ignore} onClose={onClose} label="Gelesen von" focus className="readers-popover">
      <div className="readers-head">
        <span>Gelesen von</span>
        <span className="readers-count">{readers.length}</span>
      </div>
      {readers.length ? (
        <ul className="readers-list">
          {readers.map((r) => (
            <li key={r.userId}>
              <button
                className="readers-item"
                title={r.here ? undefined : 'Hat schon weitergelesen, die genaue Uhrzeit für diese Nachricht ist nicht bekannt'}
                onClick={() => {
                  onClose();
                  openModal({ kind: 'profile', userId: r.userId, roomId: room.id });
                }}
              >
                <Avatar mxc={memberAvatar(room, r.userId)} name={memberName(room, r.userId)} id={r.userId} size={26} />
                <span className="readers-name">{memberName(room, r.userId)}</span>
                {r.here && (
                  <time dateTime={new Date(r.ts).toISOString()} title={`Gelesen: ${formatFull(r.ts)}`}>
                    {readTime(r.ts)}
                  </time>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="readers-empty">Noch von niemandem gelesen</p>
      )}
    </Popover>
  );
}

/* ── Systemzeilen ───────────────────────────────────────────────────────── */

export function systemText(ev: MatrixEvent, room: RoomData): string | null {
  const who = memberName(room, ev.sender);
  const c = ev.content;
  switch (ev.type) {
    case 'm.room.create':
      return `${who} hat den Raum erstellt`;
    case 'm.room.name':
      return c.name ? `${who} hat den Raum in „${String(c.name)}“ umbenannt` : `${who} hat den Raumnamen entfernt`;
    case 'm.room.topic':
      return c.topic ? `${who} hat das Thema geändert: ${String(c.topic)}` : `${who} hat das Thema entfernt`;
    case 'm.room.avatar':
      return c.url ? `${who} hat das Raumbild geändert` : `${who} hat das Raumbild entfernt`;
    case 'm.room.encryption':
      return `${who} hat die Ende-zu-Ende-Verschlüsselung eingeschaltet – Nachrichten können nur die Mitglieder lesen`;
    case 'm.room.tombstone':
      return 'Dieser Raum wurde ersetzt und ist nicht mehr aktiv.';
    case RECEIPTS_STATE:
      return c.enabled === false
        ? `${who} hat die Lesebestätigungen in diesem Raum ausgeschaltet`
        : `${who} hat die Lesebestätigungen in diesem Raum eingeschaltet`;
    case 'm.room.member': {
      const target = ev.state_key ?? '';
      const prev = (ev.unsigned?.prev_content ?? {}) as Json;
      const name = String(c.displayname ?? prev.displayname ?? memberName(room, target) ?? localpart(target));
      const reason = typeof c.reason === 'string' && c.reason ? ` (${c.reason})` : '';
      switch (c.membership) {
        case 'join':
          if (prev.membership === 'join') {
            if (prev.displayname !== c.displayname && c.displayname) return `${String(prev.displayname ?? localpart(target))} heißt jetzt ${String(c.displayname)}`;
            if (prev.avatar_url !== c.avatar_url) return null;
            return null;
          }
          return `${name} ist beigetreten`;
        case 'invite':
          return `${who} hat ${name} eingeladen`;
        case 'leave':
          if (ev.sender === target) return prev.membership === 'invite' ? `${name} hat die Einladung abgelehnt` : `${name} hat den Raum verlassen`;
          if (prev.membership === 'ban') return `${who} hat die Sperre für ${name} aufgehoben`;
          if (prev.membership === 'invite') return `${who} hat die Einladung für ${name} zurückgezogen`;
          return `${who} hat ${name} entfernt${reason}`;
        case 'ban':
          return `${who} hat ${name} gesperrt${reason}`;
        default:
          return null;
      }
    }
    default:
      return null;
  }
}

export function SystemLine({ text, ts }: { text: string; ts: number }) {
  return (
    <div className="system-line">
      <span>{text}</span>
      <time title={formatFull(ts)}>{formatTime(ts)}</time>
    </div>
  );
}

/** Für Komponenten außerhalb: Absendername eines Events im aktuellen Raum. */
export function senderNameOf(roomId: string, userId: string) {
  return memberName(getState().rooms[roomId], userId);
}
