/**
 * Sprachkanäle über Matrix: Teilnahme als Raumzustand (de.pliete.call.member), Audio direkt zwischen
 * den Teilnehmern per WebRTC (Mesh), Signalisierung als To-Device-Nachricht. Früher fragte der Client
 * jede Sekunde das Backend ab, und jeder konnte ohne Raummitgliedschaft Kanälen beitreten.
 *
 * Verschlüsselte Sprachkanäle: Die Signalisierung geht Olm-verschlüsselt an das Gerät der Gegenstelle,
 * unverschlüsselte Signale werden dort verworfen. Damit sind auch die DTLS-Fingerabdrücke im SDP
 * Ende-zu-Ende geschützt – der Server kann sich nicht unbemerkt in eine Verbindung einklinken.
 *
 * Bildschirmfreigabe: Jede Verbindung handelt von Anfang an einen Video-Kanal aus. Teilen setzt dort
 * nur die Spur ein (replaceTrack), ohne neue Verhandlung; wer teilt, steht im Raumzustand (screenshare).
 */
import { errorToast, getState, setState, toast, type CallState } from '../store';
import { myUserId, onLogout, onSync, onToDevice } from './client';
import { sendEncryptedToDevice } from './crypto';
import { mx, newTxnId } from './http';
import { IS_DEMO } from './notify';
import { CALL_MEMBER, callMembers, type CallMember, isEncrypted } from './room';
import type { Json, ToDeviceEvent } from './types';

const SIGNAL = 'de.pliete.call.signal';
const HEARTBEAT_MS = 60_000;
const EXPIRY_MS = 150_000;
/** Bleibt die Antwort aus (z. B. Signal nicht entschlüsselbar), das Angebot erneut senden */
const OFFER_RETRY_MS = 8_000;

interface Peer {
  session: string;
  userId: string;
  deviceId: string;
  offerer: boolean;
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  analyser?: AnalyserNode;
  outgoing: RTCIceCandidateInit[];
  incoming: RTCIceCandidateInit[];
  /** Video-Kanal für die Bildschirmfreigabe */
  video: RTCRtpTransceiver | null;
  flushTimer?: ReturnType<typeof setTimeout>;
  watchdog?: ReturnType<typeof setTimeout>;
  offerTimer?: ReturnType<typeof setTimeout>;
}

let call: {
  roomId: string;
  session: string;
  joinedTs: number;
  stream: MediaStream | null;
  ctx: AudioContext | null;
  localAnalyser?: AnalyserNode;
  peers: Map<string, Peer>;
  iceServers: RTCIceServer[];
  /** Eigene Bildschirmfreigabe */
  screen: MediaStream | null;
  heartbeat?: ReturnType<typeof setInterval>;
  meter?: ReturnType<typeof setInterval>;
} | null = null;

/** Im verschlüsselten Raum läuft die Signalisierung verschlüsselt (Stand bei jedem Signal neu geprüft). */
const secure = () => !!call && isEncrypted(getState().rooms[call.roomId]);

const patchCall = (patch: Partial<CallState>) =>
  setState((s) => (s.call ? { call: { ...s.call, ...patch } } : {}));

function memberContent(muted: boolean): Json {
  const now = Date.now();
  return {
    device_id: getState().session?.deviceId ?? '',
    session_id: call!.session,
    joined_ts: call!.joinedTs,
    expires_ts: now + EXPIRY_MS,
    muted,
    ...(call!.screen ? { screenshare: true } : {}),
  };
}

async function publish(muted = getState().call?.muted ?? false) {
  if (!call) return;
  await mx.putState(call.roomId, CALL_MEMBER, myUserId(), memberContent(muted));
}

async function iceServers(): Promise<RTCIceServer[]> {
  const servers: RTCIceServer[] = [];
  try {
    const turn = await mx.turnServer();
    if (turn.uris?.length) servers.push({ urls: turn.uris, username: turn.username, credential: turn.password });
  } catch {
    /* kein TURN-Server eingerichtet */
  }
  const stun = getState().me?.ice_servers ?? [];
  if (stun.length) servers.push({ urls: stun });
  return servers;
}

/* ── Beitreten / Verlassen ──────────────────────────────────────────────── */

export async function joinCall(roomId: string) {
  if (call?.roomId === roomId) return;
  if (call) await leaveCall();
  const session = crypto.randomUUID();
  setState({
    call: {
      roomId,
      sessionId: session,
      muted: false,
      deafened: false,
      connecting: true,
      levels: {},
      peers: {},
      sharing: false,
      screens: {},
    },
  });
  let stream: MediaStream | null = null;
  if (!IS_DEMO) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (err) {
      setState({ call: null });
      const name = (err as Error).name;
      toast(
        name === 'NotAllowedError'
          ? 'Kein Zugriff auf das Mikrofon – bitte im Browser erlauben'
          : name === 'NotFoundError'
            ? 'Kein Mikrofon gefunden'
            : 'Mikrofon konnte nicht geöffnet werden',
        'error',
        7000,
      );
      return;
    }
  }
  const ctx = IS_DEMO ? null : new AudioContext();
  call = {
    roomId,
    session,
    joinedTs: Date.now(),
    stream,
    ctx,
    peers: new Map(),
    iceServers: IS_DEMO ? [] : await iceServers(),
    screen: null,
  };
  if (stream && ctx) call.localAnalyser = analyse(ctx, stream);
  try {
    await publish(false);
  } catch (err) {
    errorToast(err, 'Beitritt nicht möglich');
    await cleanup();
    return;
  }
  call.heartbeat = setInterval(() => void publish().catch(() => undefined), HEARTBEAT_MS);
  call.meter = setInterval(meter, 120);
  patchCall({ connecting: false });
  reconcile();
}

export async function leaveCall() {
  if (!call) return;
  const { roomId } = call;
  for (const peer of call.peers.values()) signal(peer, { type: 'hangup' });
  await cleanup();
  await mx.putState(roomId, CALL_MEMBER, myUserId(), {}).catch(() => undefined);
}

async function cleanup() {
  if (!call) return;
  clearInterval(call.heartbeat);
  clearInterval(call.meter);
  for (const peer of call.peers.values()) closePeer(peer);
  call.stream?.getTracks().forEach((t) => t.stop());
  call.screen?.getTracks().forEach((t) => t.stop());
  await call.ctx?.close().catch(() => undefined);
  call = null;
  setState({ call: null });
}

export function setMuted(muted: boolean) {
  if (!call) return;
  call.stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  patchCall({ muted });
  void publish(muted).catch(() => undefined);
}

/* ── Bildschirmfreigabe ─────────────────────────────────────────────────── */

export const screenShareSupported = () =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function';

const screenTrack = () => call?.screen?.getVideoTracks()[0] ?? null;

export async function startScreenShare() {
  if (!call || call.screen) return;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
  } catch (err) {
    const name = (err as Error).name;
    // Abgebrochen oder abgelehnt: kein Fehler
    if (name !== 'NotAllowedError' && name !== 'AbortError') toast('Bildschirmfreigabe nicht möglich', 'error');
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (!call || !track) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  // Text und feine Linien scharf halten statt flüssiger Bewegung
  track.contentHint = 'detail';
  // „Freigabe beenden“ in der Leiste des Browsers
  track.addEventListener('ended', () => stopScreenShare());
  call.screen = stream;
  for (const peer of call.peers.values()) void peer.video?.sender.replaceTrack(track).catch(() => undefined);
  setState((s) => (s.call ? { call: { ...s.call, sharing: true, screens: { ...s.call.screens, me: stream } } } : {}));
  void publish().catch(() => undefined);
}

export function stopScreenShare() {
  if (!call?.screen) return;
  call.screen.getTracks().forEach((t) => t.stop());
  call.screen = null;
  for (const peer of call.peers.values()) void peer.video?.sender.replaceTrack(null).catch(() => undefined);
  setScreen('me', null);
  patchCall({ sharing: false });
  void publish().catch(() => undefined);
}

function setScreen(key: string, stream: MediaStream | null) {
  setState((s) => {
    if (!s.call) return {};
    const screens = { ...s.call.screens };
    if (stream) screens[key] = stream;
    else delete screens[key];
    return { call: { ...s.call, screens } };
  });
}

export function setDeafened(deafened: boolean) {
  if (!call) return;
  for (const peer of call.peers.values()) peer.audio.muted = deafened;
  patchCall({ deafened });
  if (deafened && !getState().call?.muted) setMuted(true);
}

/* ── Abgleich mit dem Raumzustand ───────────────────────────────────────── */

function reconcile() {
  if (!call) return;
  const room = getState().rooms[call.roomId];
  if (!room) {
    void cleanup();
    return;
  }
  const me = myUserId();
  const own = room.state[CALL_MEMBER]?.[me]?.content;
  if (own && typeof own.session_id === 'string' && own.session_id !== call.session) {
    toast('Du bist dem Sprachkanal auf einem anderen Gerät beigetreten', 'info');
    void cleanup();
    return;
  }
  const active = callMembers(room).filter((m) => m.userId !== me);
  if (IS_DEMO) {
    // Demo: simulierte Teilnehmer gelten sofort als verbunden
    const peers: Record<string, 'connected'> = {};
    for (const m of active) peers[m.sessionId] = 'connected';
    const cur = getState().call?.peers ?? {};
    const same = Object.keys(cur).length === active.length && active.every((m) => cur[m.sessionId] === 'connected');
    if (!same) patchCall({ peers });
    return;
  }
  const wanted = new Set(active.map((m) => m.sessionId));
  for (const [session, peer] of call.peers) if (!wanted.has(session)) closePeer(peer);
  for (const member of active) {
    if (call.peers.has(member.sessionId)) continue;
    const peer = createPeer(member.sessionId, member.userId, member.deviceId);
    if (peer.offerer) void makeOffer(peer);
  }
}

/* ── WebRTC ─────────────────────────────────────────────────────────────── */

function analyse(ctx: AudioContext, stream: MediaStream): AnalyserNode {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  return analyser;
}

function levelOf(analyser: AnalyserNode | undefined): number {
  if (!analyser) return 0;
  const data = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (const v of data) sum += ((v - 128) / 128) ** 2;
  return Math.min(1, Math.sqrt(sum / data.length) * 4);
}

let demoPhase = 0;
function meter() {
  if (!call) return;
  const s = getState();
  if (!s.call) return;
  const levels: Record<string, number> = {};
  levels.me = s.call.muted ? 0 : levelOf(call.localAnalyser);
  if (IS_DEMO) {
    // Demo: simulierte Sprecher, die sich abwechseln
    demoPhase += 1;
    const room = s.rooms[call.roomId];
    const others = callMembers(room).filter((m) => m.userId !== myUserId() && !m.muted);
    const speaker = others[Math.floor(demoPhase / 30) % Math.max(1, others.length)];
    for (const m of others) {
      levels[m.userId] = m === speaker && demoPhase % 30 < 24 ? 0.35 + 0.5 * Math.abs(Math.sin(demoPhase * 0.9)) : 0;
    }
  } else {
    for (const peer of call.peers.values()) levels[peer.userId] = levelOf(peer.analyser);
  }
  const prev = s.call.levels;
  const changed = Object.keys(levels).some((k) => Math.abs((prev[k] ?? 0) - levels[k]) > 0.04) ||
    Object.keys(prev).some((k) => !(k in levels));
  if (changed) patchCall({ levels });
}

function createPeer(session: string, userId: string, deviceId: string): Peer {
  const c = call!;
  const pc = new RTCPeerConnection({ iceServers: c.iceServers });
  const audio = new Audio();
  audio.autoplay = true;
  audio.muted = getState().call?.deafened ?? false;
  const peer: Peer = {
    session,
    userId,
    deviceId,
    offerer: c.session < session,
    pc,
    audio,
    outgoing: [],
    incoming: [],
    video: null,
  };
  c.stream?.getTracks().forEach((t) => pc.addTrack(t, c.stream!));
  if (!c.stream) pc.addTransceiver('audio', { direction: 'recvonly' });
  // Video-Kanal für die Bildschirmfreigabe legt der Anbietende an; die Gegenseite übernimmt ihn beim Angebot
  if (peer.offerer) {
    peer.video = pc.addTransceiver('video', { direction: 'sendrecv' });
    const track = screenTrack();
    if (track) void peer.video.sender.replaceTrack(track).catch(() => undefined);
  }
  pc.onicecandidate = (e) => {
    if (e.candidate) peer.outgoing.push(e.candidate.toJSON());
    clearTimeout(peer.flushTimer);
    peer.flushTimer = setTimeout(() => flushCandidates(peer), e.candidate ? 150 : 0);
  };
  pc.ontrack = (e) => {
    if (e.track.kind === 'video') {
      // Bild der Gegenstelle; angezeigt wird es, solange sie im Raumzustand als teilend steht
      setScreen(session, new MediaStream([e.track]));
      return;
    }
    const [stream] = e.streams;
    audio.srcObject = stream ?? new MediaStream([e.track]);
    void audio.play().catch(() => undefined);
    if (c.ctx && audio.srcObject) peer.analyser = analyse(c.ctx, audio.srcObject as MediaStream);
  };
  pc.onconnectionstatechange = () => {
    const state = pc.connectionState;
    setPeerState(session, state === 'connected' ? 'connected' : state === 'failed' ? 'failed' : 'connecting');
    clearTimeout(peer.watchdog);
    if (state === 'failed') restart(peer);
    else if (state === 'disconnected') peer.watchdog = setTimeout(() => restart(peer), 5000);
  };
  c.peers.set(session, peer);
  setPeerState(session, 'connecting');
  return peer;
}

function setPeerState(session: string, state: 'connecting' | 'connected' | 'failed') {
  setState((s) => (s.call ? { call: { ...s.call, peers: { ...s.call.peers, [session]: state } } } : {}));
}

function closePeer(peer: Peer) {
  clearTimeout(peer.flushTimer);
  clearTimeout(peer.watchdog);
  clearTimeout(peer.offerTimer);
  peer.pc.close();
  peer.audio.srcObject = null;
  call?.peers.delete(peer.session);
  setState((s) => {
    if (!s.call) return {};
    const peers = { ...s.call.peers };
    delete peers[peer.session];
    const screens = { ...s.call.screens };
    delete screens[peer.session];
    return { call: { ...s.call, peers, screens } };
  });
}

function restart(peer: Peer) {
  if (!call || !call.peers.has(peer.session) || peer.pc.connectionState === 'connected') return;
  if (peer.offerer) void makeOffer(peer, true);
  else signal(peer, { type: 'restart' });
}

async function makeOffer(peer: Peer, iceRestart = false) {
  try {
    const offer = await peer.pc.createOffer({ iceRestart });
    await peer.pc.setLocalDescription(offer);
    signal(peer, { type: 'offer', sdp: peer.pc.localDescription?.sdp });
    scheduleOfferRetry(peer);
  } catch (err) {
    console.warn('Angebot fehlgeschlagen', err);
  }
}

/** Ohne Antwort das Angebot wiederholen (mit den inzwischen gesammelten Kandidaten im SDP). */
function scheduleOfferRetry(peer: Peer, attempt = 1) {
  clearTimeout(peer.offerTimer);
  peer.offerTimer = setTimeout(() => {
    if (!call || call.peers.get(peer.session) !== peer || peer.pc.signalingState !== 'have-local-offer') return;
    signal(peer, { type: 'offer', sdp: peer.pc.localDescription?.sdp });
    if (attempt < 4) scheduleOfferRetry(peer, attempt + 1);
  }, OFFER_RETRY_MS * attempt);
}

function flushCandidates(peer: Peer) {
  if (!peer.outgoing.length) return;
  const candidates = peer.outgoing.splice(0);
  signal(peer, { type: 'candidates', candidates });
}

function signal(peer: Peer, payload: Json) {
  if (!call) return;
  const content: Json = {
    ...payload,
    room_id: call.roomId,
    session_id: call.session,
    target_session_id: peer.session,
    device_id: getState().session?.deviceId ?? '',
  };
  let sent: Promise<unknown>;
  if (secure()) {
    // Nur an das eine Gerät der Gegenstelle, Olm-verschlüsselt (Reihenfolge bleibt erhalten)
    sent = peer.deviceId
      ? sendEncryptedToDevice([{ userId: peer.userId, deviceId: peer.deviceId }], SIGNAL, content)
      : Promise.reject(new Error('Gerät der Gegenstelle unbekannt'));
  } else {
    sent = mx.sendToDevice(SIGNAL, newTxnId(), { [peer.userId]: { [peer.deviceId || '*']: content } });
  }
  void sent.catch((err) => console.warn('Signalisierung fehlgeschlagen', err));
}

async function addIncoming(peer: Peer) {
  for (const cand of peer.incoming.splice(0)) await peer.pc.addIceCandidate(cand).catch(() => undefined);
}

async function onSignal(ev: ToDeviceEvent) {
  if (ev.type !== SIGNAL || !call) return;
  const c = ev.content;
  if (c.room_id !== call.roomId || c.target_session_id !== call.session || typeof c.session_id !== 'string') return;
  const room = getState().rooms[call.roomId];
  // Nur von Mitgliedern des Raums; im verschlüsselten Raum nur verschlüsselt und vom genannten Gerät
  if (room?.state['m.room.member']?.[ev.sender]?.content.membership !== 'join') return;
  if (isEncrypted(room) && (!ev.encrypted || !ev.senderDevice || ev.senderDevice !== c.device_id)) {
    console.warn('Unverschlüsseltes Signal im verschlüsselten Sprachkanal verworfen');
    return;
  }
  let peer = call.peers.get(c.session_id);
  if (peer && (peer.userId !== ev.sender || (peer.deviceId && c.device_id !== peer.deviceId))) return;
  if (!peer) {
    if (c.type !== 'offer') return;
    peer = createPeer(c.session_id, ev.sender, String(c.device_id ?? ''));
  }
  try {
    switch (c.type) {
      case 'offer': {
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: String(c.sdp) });
        if (!peer.video) {
          // Video-Kanal des Anbietenden übernehmen und selbst senden dürfen (für die eigene Freigabe)
          const video = peer.pc.getTransceivers().find((t) => t.receiver.track.kind === 'video' && t.direction !== 'stopped');
          if (video) {
            video.direction = 'sendrecv';
            peer.video = video;
            const track = screenTrack();
            if (track) await video.sender.replaceTrack(track).catch(() => undefined);
          }
        }
        await addIncoming(peer);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        signal(peer, { type: 'answer', sdp: peer.pc.localDescription?.sdp });
        break;
      }
      case 'answer':
        if (peer.pc.signalingState === 'have-local-offer') {
          clearTimeout(peer.offerTimer);
          await peer.pc.setRemoteDescription({ type: 'answer', sdp: String(c.sdp) });
          await addIncoming(peer);
        }
        break;
      case 'candidates': {
        const list = Array.isArray(c.candidates) ? (c.candidates as RTCIceCandidateInit[]) : [];
        if (peer.pc.remoteDescription) for (const cand of list) await peer.pc.addIceCandidate(cand).catch(() => undefined);
        else peer.incoming.push(...list);
        break;
      }
      case 'restart':
        if (peer.offerer) void makeOffer(peer, true);
        break;
      case 'hangup':
        closePeer(peer);
        break;
    }
  } catch (err) {
    console.warn('Signal konnte nicht verarbeitet werden', err);
  }
}

/* ── Einbindung ─────────────────────────────────────────────────────────── */

onToDevice((ev) => void onSignal(ev));
onSync(() => reconcile());
onLogout(() => leaveCall());

window.addEventListener('pagehide', () => {
  const s = getState();
  if (!call || !s.session) return;
  // Beim Schließen des Tabs abmelden, ohne auf die Antwort zu warten
  void fetch(
    `/_matrix/client/v3/rooms/${encodeURIComponent(call.roomId)}/state/${encodeURIComponent(CALL_MEMBER)}/${encodeURIComponent(s.session.userId)}`,
    {
      method: 'PUT',
      keepalive: true,
      headers: { Authorization: `Bearer ${s.session.accessToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    },
  ).catch(() => undefined);
});

export type { CallMember };
