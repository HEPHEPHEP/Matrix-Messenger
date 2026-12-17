/** Aktionen der Benutzeroberfläche: Nachrichten, Reaktionen, Räume, Mitglieder und Profil. */
import { closeModal, errorToast, getState, setState, toast, useStore } from '../store';
import {
  addDirectRoom,
  myUserId,
  navigate,
  removeRoomLocally,
  updateRoom,
  updateTimeline,
} from './client';
import { encryptAttachment, isEncryptedFile, makeThumbnail } from './attachments';
import { MEGOLM_ALGORITHM, encryptEvent } from './crypto';
import { ApiError, api, mx, newTxnId, type CreateRoomRequest } from './http';
import { escapeHtml, needsFormattedBody, renderMarkdown, renderPlain } from './markdown';
import { imageSize } from './media';
import { POLL_END, POLL_RESPONSE, POLL_START, pollEndContent, pollResponseContent, pollStartContent, pollSummary } from './polls';
import {
  AUTO_JOIN_FLAG,
  RECEIPTS_STATE,
  applyState,
  isEncrypted,
  joinedIds,
  memberAvatar,
  memberName,
  powerLevels,
  stateContent,
} from './room';
import * as T from './timeline';
import type { Json, LocalEvent, MatrixEvent } from './types';

/* ── Nachrichten bauen ──────────────────────────────────────────────────── */

const matrixTo = (userId: string) =>
  `https://matrix.to/#/${encodeURIComponent(userId).replace(/%40/g, '@').replace(/%3A/gi, ':')}`;

export interface TextOptions {
  replyTo?: string;
  /** Erwähnungen aus dem Eingabefeld: angezeigter Name → Benutzer-ID */
  mentions?: Record<string, string>;
}

export function buildTextContent(text: string, opts: TextOptions = {}): Json {
  let body = text;
  let msgtype = 'm.text';
  if (/^\/me\s+\S/.test(body)) {
    msgtype = 'm.emote';
    body = body.replace(/^\/me\s+/, '');
  }
  const markdown = getState().prefs.markdown;
  let html: string | null = markdown && needsFormattedBody(body) ? renderMarkdown(body) : null;
  const mentionIds: string[] = [];
  for (const [name, userId] of Object.entries(opts.mentions ?? {})) {
    const token = `@${name}`;
    if (!body.includes(token)) continue;
    if (!mentionIds.includes(userId)) mentionIds.push(userId);
    const base = html ?? (markdown ? renderMarkdown(body) : renderPlain(body));
    html = base.split(escapeHtml(token)).join(`<a href="${matrixTo(userId)}">${escapeHtml(name)}</a>`);
  }
  const content: Json = { msgtype, body };
  if (html) {
    content.format = 'org.matrix.custom.html';
    content.formatted_body = html;
  }
  content['m.mentions'] = mentionIds.length ? { user_ids: mentionIds } : {};
  if (opts.replyTo) content['m.relates_to'] = { 'm.in_reply_to': { event_id: opts.replyTo } };
  return content;
}

/* ── Senden mit lokalem Echo ────────────────────────────────────────────── */

function localEcho(roomId: string, type: string, content: Json, txnId: string, file?: File): LocalEvent {
  return {
    event_id: `~${txnId}`,
    type,
    sender: myUserId(),
    origin_server_ts: Date.now(),
    content,
    room_id: roomId,
    unsigned: { transaction_id: txnId },
    local: { txnId, status: 'sending', file, progress: file ? 0 : undefined },
  };
}

function bump(roomId: string) {
  updateRoom(roomId, (r) => ({ ...r, lastTs: Date.now() }));
}

async function sendWithEcho(roomId: string, type: string, content: Json, txnId = newTxnId()) {
  updateTimeline(roomId, (tl) => T.addLocalEcho(tl, localEcho(roomId, type, content, txnId)));
  bump(roomId);
  await deliver(roomId, type, content, txnId);
}

/**
 * Event senden; in verschlüsselten Räumen vorher verschlüsseln. Reaktionen bleiben wie bei anderen Matrix-Clients
 * lesbar: Ihr Bezug steht ohnehin im Klartext, verschlüsselt würde nur das Emoji.
 */
async function sendEvent(roomId: string, type: string, content: Json, txnId: string) {
  if (type !== 'm.reaction' && isEncrypted(getState().rooms[roomId])) {
    const encrypted = await encryptEvent(roomId, type, content);
    return mx.send(roomId, 'm.room.encrypted', txnId, encrypted);
  }
  return mx.send(roomId, type, txnId, content);
}

async function deliver(roomId: string, type: string, content: Json, txnId: string) {
  try {
    const { event_id } = await sendEvent(roomId, type, content, txnId);
    updateTimeline(roomId, (tl) => T.patchLocalEcho(tl, txnId, { event_id, local: { status: 'sent' } }));
  } catch (err) {
    updateTimeline(roomId, (tl) => T.patchLocalEcho(tl, txnId, { local: { status: 'failed' } }));
    errorToast(err, 'Nachricht nicht gesendet');
  }
}

export async function sendText(roomId: string, text: string, opts: TextOptions = {}) {
  if (!text.trim()) return;
  await sendWithEcho(roomId, 'm.room.message', buildTextContent(text, opts));
}

/** Fehlgeschlagene Nachricht erneut senden (gleiche Transaktions-ID: der Server verhindert Doppelte). */
export async function retrySend(roomId: string, ev: LocalEvent) {
  if (!ev.local) return;
  const { txnId, file } = ev.local;
  updateTimeline(roomId, (tl) => T.patchLocalEcho(tl, txnId, { local: { status: 'sending' } }));
  if (file && !ev.content.url && !ev.content.file) {
    updateTimeline(roomId, (tl) => T.removeLocalEcho(tl, txnId));
    const caption = ev.content.body !== ev.content.filename ? String(ev.content.body ?? '') : '';
    await sendFile(roomId, file, caption, undefined);
    return;
  }
  await deliver(roomId, ev.type, ev.content, txnId);
}

export function discardLocal(roomId: string, ev: LocalEvent) {
  if (ev.local) updateTimeline(roomId, (tl) => T.removeLocalEcho(tl, ev.local!.txnId));
}

/* ── Bearbeiten ─────────────────────────────────────────────────────────── */

export async function sendEdit(roomId: string, original: MatrixEvent, text: string, mentions?: Record<string, string>) {
  const newContent = buildTextContent(text, { mentions });
  if (original.content.msgtype === 'm.emote' && newContent.msgtype === 'm.text') newContent.msgtype = 'm.emote';
  delete newContent['m.relates_to'];
  const content: Json = {
    msgtype: newContent.msgtype,
    body: `* ${String(newContent.body)}`,
    'm.new_content': newContent,
    'm.mentions': {},
    'm.relates_to': { rel_type: 'm.replace', event_id: original.event_id },
  };
  if (newContent.formatted_body) {
    content.format = 'org.matrix.custom.html';
    content.formatted_body = `* ${String(newContent.formatted_body)}`;
  }
  const txnId = newTxnId();
  const optimistic: MatrixEvent = {
    event_id: `~${txnId}`,
    type: 'm.room.message',
    sender: myUserId(),
    origin_server_ts: Date.now(),
    content,
    unsigned: { transaction_id: txnId },
  };
  updateTimeline(roomId, (tl) => T.addOptimisticRelation(tl, optimistic));
  try {
    await sendEvent(roomId, 'm.room.message', content, txnId);
  } catch (err) {
    updateTimeline(roomId, (tl) => T.dropRelation(tl, optimistic.event_id));
    errorToast(err, 'Bearbeitung nicht gespeichert');
  }
}

/* ── Reaktionen ─────────────────────────────────────────────────────────── */

export async function toggleReaction(roomId: string, eventId: string, key: string) {
  const me = myUserId();
  const tl = getState().timelines[roomId];
  const mine = tl?.relations.reactions[eventId]?.[key]?.[me];
  if (mine) {
    if (mine.startsWith('~')) return;
    updateTimeline(roomId, (t) => T.dropRelation(t, mine));
    try {
      await mx.redact(roomId, mine, newTxnId());
    } catch (err) {
      errorToast(err, 'Reaktion nicht entfernt');
    }
    return;
  }
  const txnId = newTxnId();
  const content = { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key } };
  const echo: MatrixEvent = {
    event_id: `~${txnId}`,
    type: 'm.reaction',
    sender: me,
    origin_server_ts: Date.now(),
    content,
    unsigned: { transaction_id: txnId },
  };
  updateTimeline(roomId, (t) => T.addOptimisticRelation(t, echo));
  try {
    const { event_id } = await mx.send(roomId, 'm.reaction', txnId, content);
    updateTimeline(roomId, (t) =>
      t.relations.reactions[eventId]?.[key]?.[me] === echo.event_id
        ? T.addOptimisticRelation(T.dropRelation(t, echo.event_id), { ...echo, event_id })
        : t,
    );
  } catch (err) {
    updateTimeline(roomId, (t) => T.dropRelation(t, echo.event_id));
    errorToast(err, 'Reaktion nicht gesendet');
  }
}

/* ── Umfragen ───────────────────────────────────────────────────────────── */

export async function sendPoll(roomId: string, question: string, answers: string[], opts: { multiple?: boolean; undisclosed?: boolean }) {
  await sendWithEcho(roomId, POLL_START, pollStartContent(question, answers, opts));
}

/** Eigene Relation (Stimme, Ende) sofort anzeigen und senden; in verschlüsselten Räumen verschlüsselt. */
async function sendPollRelation(roomId: string, type: string, content: Json, failText: string) {
  const txnId = newTxnId();
  const echo: MatrixEvent = {
    event_id: `~${txnId}`,
    type,
    sender: myUserId(),
    origin_server_ts: Date.now(),
    content,
    unsigned: { transaction_id: txnId },
  };
  updateTimeline(roomId, (t) => T.addOptimisticRelation(t, echo));
  try {
    const { event_id } = await sendEvent(roomId, type, content, txnId);
    updateTimeline(roomId, (t) => (t.relations.index[echo.event_id] ? T.addOptimisticRelation(T.dropRelation(t, echo.event_id), { ...echo, event_id }) : t));
  } catch (err) {
    updateTimeline(roomId, (t) => T.dropRelation(t, echo.event_id));
    errorToast(err, failText);
  }
}

/** Abstimmen; eine leere Auswahl nimmt die Stimme zurück. */
export function votePoll(roomId: string, pollId: string, answerIds: string[]) {
  return sendPollRelation(roomId, POLL_RESPONSE, pollResponseContent(pollId, answerIds), 'Stimme nicht gesendet');
}

export function endPoll(roomId: string, pollId: string, question: string) {
  return sendPollRelation(roomId, POLL_END, pollEndContent(pollId, question), 'Umfrage nicht beendet');
}

/* ── Löschen ────────────────────────────────────────────────────────────── */

export async function redactMessage(roomId: string, eventId: string) {
  try {
    const txnId = newTxnId();
    const { event_id } = await mx.redact(roomId, eventId, txnId);
    updateTimeline(roomId, (tl) =>
      T.redactLocally(tl, eventId, {
        event_id,
        type: 'm.room.redaction',
        sender: myUserId(),
        origin_server_ts: Date.now(),
        content: {},
      }),
    );
  } catch (err) {
    errorToast(err, 'Nachricht nicht gelöscht');
  }
}

/* ── Dateien ────────────────────────────────────────────────────────────── */

function msgtypeFor(file: File) {
  if (file.type.startsWith('image/')) return 'm.image';
  if (file.type.startsWith('video/')) return 'm.video';
  if (file.type.startsWith('audio/')) return 'm.audio';
  return 'm.file';
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export async function sendFile(roomId: string, file: File, caption: string, replyTo?: string) {
  const limit = getState().uploadLimit;
  if (limit && file.size > limit) {
    toast(`„${file.name}“ ist zu groß (höchstens ${formatSize(limit)})`, 'error');
    return;
  }
  const txnId = newTxnId();
  const msgtype = msgtypeFor(file);
  const info: Json = { mimetype: file.type || 'application/octet-stream', size: file.size };
  if (msgtype === 'm.image') {
    const dim = await imageSize(file);
    if (dim) Object.assign(info, dim);
  }
  const content: Json = { msgtype, body: caption.trim() || file.name, filename: file.name, info };
  if (caption.trim() && getState().prefs.markdown && needsFormattedBody(caption)) {
    content.format = 'org.matrix.custom.html';
    content.formatted_body = renderMarkdown(caption.trim());
  }
  if (replyTo) content['m.relates_to'] = { 'm.in_reply_to': { event_id: replyTo } };
  updateTimeline(roomId, (tl) => T.addLocalEcho(tl, localEcho(roomId, 'm.room.message', content, txnId, file)));
  bump(roomId);
  const onProgress = (progress: number) => updateTimeline(roomId, (tl) => T.patchLocalEcho(tl, txnId, { local: { progress } }));
  try {
    const finalContent = isEncrypted(getState().rooms[roomId])
      ? await encryptedFileContent(content, info, file, msgtype, onProgress)
      : { ...content, url: await mx.upload(file, file.name, onProgress) };
    updateTimeline(roomId, (tl) => T.patchLocalEcho(tl, txnId, { content: finalContent }));
    await deliver(roomId, 'm.room.message', finalContent, txnId);
  } catch (err) {
    updateTimeline(roomId, (tl) => T.patchLocalEcho(tl, txnId, { local: { status: 'failed' } }));
    errorToast(err, `„${file.name}“ nicht hochgeladen`);
  }
}

/**
 * Datei für einen verschlüsselten Raum: Der Server bekommt nur den Geheimtext (unter neutralem Namen); Schlüssel
 * und Dateiname stehen in der verschlüsselten Nachricht. Bilder bekommen ein eigenes, ebenfalls verschlüsseltes
 * Vorschaubild, weil der Server keines erzeugen kann.
 */
async function encryptedFileContent(content: Json, info: Json, file: File, msgtype: string, onProgress: (f: number) => void) {
  const upload = async (data: ArrayBuffer, name: string, progress?: (f: number) => void) => {
    const { data: ciphertext, file: meta } = await encryptAttachment(data);
    const url = await mx.upload(new Blob([ciphertext], { type: 'application/octet-stream' }), name, progress);
    return { ...meta, url };
  };
  const fileInfo: Json = { ...info };
  if (msgtype === 'm.image' && file.type !== 'image/gif') {
    const thumb = await makeThumbnail(file);
    if (thumb) {
      fileInfo.thumbnail_file = { ...(await upload(await thumb.blob.arrayBuffer(), 'vorschau')), mimetype: thumb.blob.type };
      fileInfo.thumbnail_info = { w: thumb.w, h: thumb.h, mimetype: thumb.blob.type, size: thumb.blob.size };
    }
  }
  const encryptedFile = await upload(await file.arrayBuffer(), 'datei', onProgress);
  return { ...content, info: fileInfo, file: { ...encryptedFile, mimetype: info.mimetype } };
}

export async function sendFiles(roomId: string, files: File[], caption: string, replyTo?: string) {
  for (const [i, file] of files.entries()) await sendFile(roomId, file, i === 0 ? caption : '', i === 0 ? replyTo : undefined);
}

/* ── Weiterleiten ───────────────────────────────────────────────────────── */

export async function forwardMessage(fromRoomId: string, eventId: string, targets: string[]) {
  const s = getState();
  const tl = s.timelines[fromRoomId];
  const ev = tl?.events.find((e) => e.event_id === eventId);
  if (!tl || !ev) return;
  const room = s.rooms[fromRoomId];
  const content: Json = { ...T.displayContent(tl, ev).content };
  for (const key of ['m.relates_to', 'm.new_content', 'x-reply-preview', 'm.mentions']) delete content[key];
  if (!content['x-forwarded']) {
    content['x-forwarded'] = true;
    content['x-forwarded-from'] = memberName(room, ev.sender);
    content['x-forwarded-ts'] = ev.origin_server_ts;
    content['x-forwarded-avatar'] = memberAvatar(room, ev.sender) ?? null;
  }
  // Der Schlüssel einer verschlüsselten Datei darf nicht im Klartext in einem unverschlüsselten Raum landen
  const allowed = isEncryptedFile(content.file) ? targets.filter((t) => isEncrypted(s.rooms[t])) : targets;
  if (allowed.length < targets.length) {
    toast('Verschlüsselte Dateien lassen sich nur in verschlüsselte Räume weiterleiten', 'error', 7000);
    if (!allowed.length) return;
  }
  for (const target of allowed) await sendWithEcho(target, 'm.room.message', content);
  toast(allowed.length === 1 ? 'Nachricht weitergeleitet' : `An ${allowed.length} Räume weitergeleitet`, 'success');
}

/* ── Tippen ─────────────────────────────────────────────────────────────── */

let typing: { roomId: string; sentAt: number } | null = null;
let typingTimer: ReturnType<typeof setTimeout> | undefined;

export function userTyping(roomId: string, hasText: boolean) {
  clearTimeout(typingTimer);
  if (!hasText) {
    stopTyping(roomId);
    return;
  }
  typingTimer = setTimeout(() => stopTyping(roomId), 6000);
  const now = Date.now();
  if (typing?.roomId === roomId && now - typing.sentAt < 12_000) return;
  if (typing && typing.roomId !== roomId) stopTyping(typing.roomId);
  typing = { roomId, sentAt: now };
  mx.typing(roomId, myUserId(), true).catch(() => undefined);
}

export function stopTyping(roomId: string) {
  if (typing?.roomId !== roomId) return;
  typing = null;
  clearTimeout(typingTimer);
  mx.typing(roomId, myUserId(), false).catch(() => undefined);
}

/* ── Räume ──────────────────────────────────────────────────────────────── */

/** Auf einen Raum warten, bis ihn die Synchronisation geliefert hat (max. 8 s). */
function waitForRoom(roomId: string, timeout = 8000): Promise<void> {
  if (getState().rooms[roomId]?.membership === 'join') return Promise.resolve();
  return new Promise((resolve) => {
    const started = Date.now();
    const unsub = useStore.subscribe(() => {
      if (getState().rooms[roomId]?.membership === 'join' || Date.now() - started > timeout) {
        unsub();
        resolve();
      }
    });
    setTimeout(() => {
      unsub();
      resolve();
    }, timeout);
  });
}

export async function createGroupRoom(req: CreateRoomRequest) {
  const { room_id } = await api.createRoom(req);
  getState().rooms[room_id] || (await waitForRoom(room_id));
  navigate(room_id);
  return room_id;
}

export async function joinRoom(roomIdOrAlias: string) {
  const { room_id } = await mx.join(roomIdOrAlias);
  await waitForRoom(room_id);
  navigate(room_id);
}

export async function leaveRoom(roomId: string) {
  await mx.leave(roomId);
  await mx.forget(roomId).catch(() => undefined);
  removeRoomLocally(roomId);
}

export async function declineInvite(roomId: string) {
  await mx.leave(roomId);
  await mx.forget(roomId).catch(() => undefined);
  removeRoomLocally(roomId);
}

export async function deleteRoom(roomId: string) {
  await api.deleteRoom(roomId);
  removeRoomLocally(roomId);
  toast('Raum gelöscht', 'success');
}

/** Direktnachrichten und Notizen sind von Anfang an Ende-zu-Ende-verschlüsselt. */
const ENCRYPTION_STATE = { type: 'm.room.encryption', state_key: '', content: { algorithm: MEGOLM_ALGORITHM } };

/** Verschlüsselung für einen bestehenden Raum einschalten (lässt sich nicht mehr ausschalten). */
export async function enableEncryption(roomId: string) {
  await mx.putState(roomId, 'm.room.encryption', '', { algorithm: MEGOLM_ALGORITHM });
}

/** Direktnachricht öffnen: vorhandenen Raum nutzen oder neuen anlegen (der andere tritt automatisch bei). */
export async function openDirectChat(userId: string) {
  const s = getState();
  const me = myUserId();
  if (userId === me) return openNotes();
  const existing = (s.directMap[userId] ?? []).find((id) => {
    const room = s.rooms[id];
    if (!room || room.membership !== 'join') return false;
    const m = room.state['m.room.member']?.[userId]?.content.membership;
    return m === 'join' || m === 'invite';
  });
  if (existing) {
    navigate(existing);
    closeModal();
    return existing;
  }
  const { room_id } = await mx.createRoom({
    preset: 'trusted_private_chat',
    is_direct: true,
    invite: [userId],
    initial_state: [
      { type: 'm.room.history_visibility', state_key: '', content: { history_visibility: 'shared' } },
      ENCRYPTION_STATE,
    ],
  });
  await addDirectRoom(userId, room_id);
  await waitForRoom(room_id);
  navigate(room_id);
  closeModal();
  return room_id;
}

/** Eigener Notizraum (Direktnachricht an sich selbst). */
export async function openNotes() {
  const s = getState();
  const me = myUserId();
  const existing = (s.directMap[me] ?? []).find((id) => s.rooms[id]?.membership === 'join');
  if (existing) {
    navigate(existing);
    closeModal();
    return existing;
  }
  const { room_id } = await mx.createRoom({
    preset: 'trusted_private_chat',
    is_direct: true,
    name: 'Notizen',
    initial_state: [ENCRYPTION_STATE],
  });
  await addDirectRoom(me, room_id);
  await waitForRoom(room_id);
  navigate(room_id);
  closeModal();
  return room_id;
}

/* ── Mitglieder und Rechte ──────────────────────────────────────────────── */

/** "Benutzer hinzufügen": Einladung mit Markierung, die der Messenger automatisch annimmt. */
export async function addMember(roomId: string, userId: string) {
  await mx.invite(roomId, userId, { [AUTO_JOIN_FLAG]: true });
}

export const kickMember = (roomId: string, userId: string, reason?: string) => mx.kick(roomId, userId, reason);
export const banMember = (roomId: string, userId: string, reason?: string) => mx.ban(roomId, userId, reason);
export const unbanMember = (roomId: string, userId: string) => mx.unban(roomId, userId);

export async function setPowerLevel(roomId: string, userId: string, level: number) {
  const room = getState().rooms[roomId];
  const pl = { ...powerLevels(room) } as Json;
  const users = { ...((pl.users as Record<string, number>) ?? {}) };
  if (level === ((pl.users_default as number) ?? 0)) delete users[userId];
  else users[userId] = level;
  pl.users = users;
  await mx.putState(roomId, 'm.room.power_levels', '', pl);
}

/* ── Raumeinstellungen ──────────────────────────────────────────────────── */

export const setRoomName = (roomId: string, name: string) => mx.putState(roomId, 'm.room.name', '', { name });
export const setRoomTopic = (roomId: string, topic: string) => mx.putState(roomId, 'm.room.topic', '', { topic });

export async function setRoomAvatar(roomId: string, file: File) {
  const url = await mx.upload(file, file.name);
  const info: Json = { mimetype: file.type, size: file.size };
  const dim = await imageSize(file);
  if (dim) Object.assign(info, dim);
  await mx.putState(roomId, 'm.room.avatar', '', { url, info });
}

export async function setRoomVisibility(roomId: string, isPublic: boolean) {
  await mx.putState(roomId, 'm.room.join_rules', '', { join_rule: isPublic ? 'public' : 'invite' });
  await mx.setDirectoryVisibility(roomId, isPublic ? 'public' : 'private').catch((err) => {
    if (!(err instanceof ApiError && err.status === 403)) throw err;
  });
}

export async function setRoomRetention(roomId: string, days: number) {
  await mx.putState(roomId, 'm.room.retention', '', days > 0 ? { max_lifetime: days * 86_400_000 } : {});
}

/** Lesebestätigungen im Raum ein- oder ausschalten (gilt für alle Mitglieder). */
export async function setRoomReceipts(roomId: string, enabled: boolean) {
  const content = { enabled };
  const { event_id } = await mx.putState(roomId, RECEIPTS_STATE, '', content);
  // Sofort anwenden, der Sync bringt dasselbe Event kurz darauf
  const ev: MatrixEvent = { event_id, type: RECEIPTS_STATE, state_key: '', sender: myUserId(), origin_server_ts: Date.now(), content };
  updateRoom(roomId, (r) => ({ ...r, state: applyState(r.state, [ev]) }));
}

/* ── Profil ─────────────────────────────────────────────────────────────── */

/** Raum stumm schalten bzw. wieder benachrichtigen (Push-Regeln des Kontos, gilt auf allen Geräten). */
export async function setRoomMuted(roomId: string, mute: boolean) {
  const before = getState().muted;
  const next = new Set(before);
  if (mute) next.add(roomId);
  else next.delete(roomId);
  setState({ muted: next });
  try {
    if (mute) {
      await mx.muteRoom(roomId);
    } else {
      // Auch die Override-Regel entfernen, mit der andere Clients (z. B. Element) Räume stumm schalten
      for (const kind of ['room', 'override'] as const) {
        await mx.deletePushRule(kind, roomId).catch((err: unknown) => {
          if (!(err instanceof ApiError && err.status === 404)) throw err;
        });
      }
    }
  } catch (err) {
    setState({ muted: before });
    throw err;
  }
}

export async function setDisplayName(name: string) {
  await mx.setDisplayName(myUserId(), name);
  setState((s) => ({ profile: { ...s.profile, displayName: name } }));
}

export async function setAvatar(file: File | null) {
  const url = file ? await mx.upload(file, file.name) : '';
  await mx.setAvatarUrl(myUserId(), url);
  setState((s) => ({ profile: { ...s.profile, avatar: url || undefined } }));
}

/* ── Hilfen für die Anzeige ─────────────────────────────────────────────── */

/** Antwort-Ziel eines Events (Spezifikation: m.in_reply_to). */
export function replyTarget(content: Json): string | undefined {
  const rel = content['m.relates_to'] as Json | undefined;
  const reply = rel?.['m.in_reply_to'] as Json | undefined;
  return typeof reply?.event_id === 'string' ? reply.event_id : undefined;
}

/** Text eines Events für Antwort-Zitate, Vorschauen und Kopieren. */
export function plainText(content: Json): string {
  switch (content.msgtype) {
    case 'm.image':
      return content.filename && content.body !== content.filename ? `Bild: ${String(content.body)}` : 'Bild';
    case 'm.video':
      return 'Video';
    case 'm.audio':
      return 'Audio';
    case 'm.file':
      return `Datei: ${String(content.filename ?? content.body ?? '')}`;
    default: {
      const poll = content.msgtype === undefined ? pollSummary(content) : null;
      if (poll) return poll;
      // Antwort-Fallback anderer Clients ("> <@user> …") entfernen
      const body = String(content.body ?? '');
      return body.startsWith('> <') ? body.replace(/^(>.*\n)+\n?/, '') : body;
    }
  }
}

export function roomMembersExcept(roomId: string, userId: string) {
  return joinedIds(getState().rooms[roomId]).filter((id) => id !== userId);
}

export function topicOf(roomId: string) {
  return String(stateContent(getState().rooms[roomId], 'm.room.topic')?.topic ?? '');
}
