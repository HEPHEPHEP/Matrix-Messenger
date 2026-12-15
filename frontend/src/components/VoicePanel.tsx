import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { type RoomData, callMembers, isEncrypted, memberAvatar, memberName } from '../lib/room';
import {
  joinCall,
  leaveCall,
  screenShareSupported,
  setDeafened,
  setMuted,
  startScreenShare,
  stopScreenShare,
} from '../lib/voice';
import { type CallState, useStore } from '../store';
import { Avatar, Spinner } from './common';
import { Icon } from './Icon';

/** Demo: Bildschirme der simulierten Teilnehmer werden im Browser gezeichnet */
const DemoScreen = import.meta.env.MODE === 'demo' ? lazy(() => import('../demo/DemoScreen')) : null;

interface Sharer {
  key: string;
  userId: string;
  name: string;
  self: boolean;
}

/** Wird in diesem Sprachkanal gerade ein Bildschirm gezeigt (eigener oder fremder, nur im Gespräch)? */
export function useHasStage(room: RoomData | undefined) {
  const me = useStore((s) => s.session?.userId ?? '');
  const call = useStore((s) => (room && s.call?.roomId === room.id && !s.call.connecting ? s.call : null));
  if (!call || !room) return false;
  return call.sharing || callMembers(room).some((p) => p.userId !== me && p.screenshare);
}

/** Sprachkanal: Teilnehmer mit Sprechanzeige, geteilte Bildschirme und Bedienelemente. */
export function VoicePanel({ room }: { room: RoomData }) {
  const call = useStore((s) => (s.call?.roomId === room.id ? s.call : null));
  const otherCall = useStore((s) => (s.call && s.call.roomId !== room.id ? s.call.roomId : null));
  const me = useStore((s) => s.session?.userId ?? '');
  const profile = useStore((s) => s.profile);
  const [, tick] = useState(0);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  const participants = callMembers(room).filter((p) => p.userId !== me);
  const inCall = !!call && !call.connecting;
  const encrypted = isEncrypted(room);
  const myName = profile.displayName || me;

  // Geteilte Bildschirme sieht, wer im Gespräch ist
  const sharers: Sharer[] = inCall
    ? [
        ...(call.sharing ? [{ key: 'me', userId: me, name: myName, self: true }] : []),
        ...participants
          .filter((p) => p.screenshare)
          .map((p) => ({ key: p.sessionId, userId: p.userId, name: memberName(room, p.userId), self: false })),
      ]
    : [];

  const join = async () => {
    setJoining(true);
    try {
      await joinCall(room.id);
    } finally {
      setJoining(false);
    }
  };

  return (
    <section className={`voice-panel${sharers.length ? ' has-stage' : ''}`} aria-label="Sprachkanal">
      {sharers.length > 0 && call && <Stage sharers={sharers} call={call} />}
      <div className="voice-grid">
        {inCall && (
          <Tile
            name={myName}
            self
            userId={me}
            mxc={profile.avatar}
            level={call.levels.me ?? 0}
            muted={call.muted}
            sharing={call.sharing}
            compact={sharers.length > 0}
            state="connected"
          />
        )}
        {participants.map((p) => (
          <Tile
            key={p.sessionId}
            name={memberName(room, p.userId)}
            userId={p.userId}
            mxc={memberAvatar(room, p.userId)}
            level={call?.levels[p.userId] ?? 0}
            muted={p.muted}
            sharing={p.screenshare}
            compact={sharers.length > 0}
            state={call ? call.peers[p.sessionId] ?? 'connecting' : undefined}
          />
        ))}
        {!inCall && participants.length === 0 && (
          <p className="voice-empty">
            <Icon name="volume" size={22} /> Niemand ist im Sprachkanal. Tritt bei, um das Gespräch zu beginnen.
          </p>
        )}
      </div>
      <div className="voice-controls">
        {!call ? (
          <button className="btn btn-primary" onClick={join} disabled={joining}>
            {joining ? <Spinner size={16} /> : <Icon name="headphones" size={18} />}
            {otherCall ? 'Hierher wechseln' : 'Beitreten'}
          </button>
        ) : call.connecting ? (
          <span className="muted">
            <Spinner size={16} /> Verbinde …
          </span>
        ) : (
          <>
            <button
              className={`round-btn${call.muted ? ' off' : ''}`}
              onClick={() => setMuted(!call.muted)}
              aria-pressed={call.muted}
              title={call.muted ? 'Mikrofon einschalten' : 'Stummschalten'}
              aria-label={call.muted ? 'Mikrofon einschalten' : 'Stummschalten'}
            >
              <Icon name={call.muted ? 'micOff' : 'mic'} />
            </button>
            <button
              className={`round-btn${call.deafened ? ' off' : ''}`}
              onClick={() => setDeafened(!call.deafened)}
              aria-pressed={call.deafened}
              title={call.deafened ? 'Ton einschalten' : 'Ton aus'}
              aria-label={call.deafened ? 'Ton einschalten' : 'Ton aus'}
            >
              <Icon name={call.deafened ? 'headphonesOff' : 'headphones'} />
            </button>
            {screenShareSupported() && (
              <button
                className={`round-btn${call.sharing ? ' on' : ''}`}
                onClick={() => (call.sharing ? stopScreenShare() : void startScreenShare())}
                aria-pressed={call.sharing}
                title={call.sharing ? 'Bildschirmfreigabe beenden' : 'Bildschirm teilen'}
                aria-label={call.sharing ? 'Bildschirmfreigabe beenden' : 'Bildschirm teilen'}
              >
                <Icon name="monitor" />
              </button>
            )}
            <button className="round-btn danger" onClick={() => void leaveCall()} title="Verlassen" aria-label="Sprachkanal verlassen">
              <Icon name="phoneOff" />
            </button>
          </>
        )}
        {encrypted && (
          <span
            className="voice-secure"
            title="Der Verbindungsaufbau läuft Ende-zu-Ende-verschlüsselt zwischen den Geräten; Ton und Bild sind ohnehin direkt zwischen den Teilnehmenden verschlüsselt."
          >
            <Icon name="lock" size={13} /> Ende-zu-Ende-verschlüsselt
          </span>
        )}
      </div>
    </section>
  );
}

/** Bühne mit dem geteilten Bildschirm; bei mehreren Freigaben lässt sich umschalten. */
function Stage({ sharers, call }: { sharers: Sharer[]; call: CallState }) {
  const [focus, setFocus] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const active = sharers.find((s) => s.key === focus) ?? sharers.find((s) => !s.self) ?? sharers[0];
  const stream = call.screens[active.key];

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void ref.current?.requestFullscreen?.().catch(() => undefined);
  };

  return (
    <div className="voice-stage">
      <div className="stage-area">
        <div className="stage-screen" ref={ref} onDoubleClick={fullscreen}>
          {DemoScreen && !active.self ? (
            <Suspense fallback={<Spinner size={28} />}>
              <DemoScreen seed={active.key} name={active.name} />
            </Suspense>
          ) : stream ? (
            <ScreenVideo stream={stream} label={active.self ? 'Dein geteilter Bildschirm' : `Bildschirm von ${active.name}`} />
          ) : (
            <span className="stage-wait">
              <Spinner size={20} /> Bild wird geladen …
            </span>
          )}
          <span className="stage-label">
            <Icon name="monitor" size={14} /> {active.self ? 'Du teilst deinen Bildschirm' : `Bildschirm von ${active.name}`}
          </span>
          <button className="stage-full icon-btn" onClick={fullscreen} title="Vollbild (Doppelklick)" aria-label="Vollbild">
            <Icon name="maximize" size={16} />
          </button>
        </div>
      </div>
      {sharers.length > 1 && (
        <div className="stage-tabs" role="tablist" aria-label="Geteilte Bildschirme">
          {sharers.map((s) => (
            <button key={s.key} role="tab" aria-selected={s.key === active.key} className={s.key === active.key ? 'active' : ''} onClick={() => setFocus(s.key)}>
              {s.self ? 'Dein Bildschirm' : s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ScreenVideo({ stream, label }: { stream: MediaStream; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.srcObject !== stream) el.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted aria-label={label} />;
}

function Tile({
  name,
  self = false,
  userId,
  mxc,
  level,
  muted,
  sharing,
  compact,
  state,
}: {
  name: string;
  self?: boolean;
  userId: string;
  mxc?: string;
  level: number;
  muted: boolean;
  sharing: boolean;
  /** Kleiner, solange ein Bildschirm geteilt wird */
  compact: boolean;
  state?: 'connecting' | 'connected' | 'failed';
}) {
  const speaking = level > 0.08 && !muted;
  return (
    <div className={`voice-tile${speaking ? ' speaking' : ''}${state === 'failed' ? ' failed' : ''}`} style={{ ['--level' as string]: level }}>
      <span className="voice-avatar">
        <Avatar mxc={mxc} name={name} id={userId} size={compact ? 40 : 64} />
        {sharing && (
          <span className="voice-sharing" title="Teilt den Bildschirm">
            <Icon name="monitor" size={12} />
          </span>
        )}
      </span>
      <span className="voice-name" title={name}>
        {muted && <Icon name="micOff" size={13} />}
        <span className="voice-name-text">{name}</span>
      </span>
      {self && !compact && <small className="muted">Du</small>}
      {state === 'connecting' && <small className="muted">verbindet …</small>}
      {state === 'failed' && <small className="error-text">Verbindung gestört</small>}
    </div>
  );
}
