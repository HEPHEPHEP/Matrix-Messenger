import { lazy, Suspense, useEffect, useState } from 'react';
import { resumeSession } from './lib/client';
import { takeOverHere } from './lib/tablock';
import { IS_DEMO } from './lib/notify';
import { roomName } from './lib/room';
import { closeModal, getState, openModal, useStore } from './store';
import { Spinner, useSidebarCollapsed } from './components/common';
import { Icon } from './components/Icon';
import { Login } from './components/Login';
import { Modals } from './components/Modals';
import { RightPanel } from './components/Panels';
import { HomeView, RoomView } from './components/RoomView';
import { Sidebar } from './components/Sidebar';
import './lib/voice';

const DemoBar = import.meta.env.MODE === 'demo' ? lazy(() => import('./demo/DemoBar')) : null;

function useTheme() {
  const theme = useStore((s) => s.prefs.theme);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme;
      document.documentElement.dataset.theme = resolved;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#1a1c24' : '#4f6ef7');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

function useTitle() {
  const unread = useStore((s) => Object.values(s.rooms).reduce((n, r) => n + (r.membership === 'join' ? r.unread : r.invite && !r.invite.autoJoin ? 1 : 0), 0));
  const current = useStore((s) => (s.currentRoomId && s.session ? roomName(s.rooms[s.currentRoomId], s.session.userId, s.direct) : ''));
  useEffect(() => {
    const base = IS_DEMO ? 'Matrix Messenger – Demo' : 'Matrix Messenger';
    document.title = `${unread ? `(${unread}) ` : ''}${current && getState().rooms[getState().currentRoomId ?? ''] ? `${current} · ` : ''}${base}`;
  }, [unread, current]);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (!getState().session) return;
        e.preventDefault();
        if (getState().modal?.kind === 'quickSwitch') closeModal();
        else openModal({ kind: 'quickSwitch' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function App() {
  const session = useStore((s) => s.session);
  const tabBlocked = useStore((s) => s.tabBlocked);
  const [booting, setBooting] = useState(true);
  useTheme();
  useTitle();
  useShortcuts();

  useEffect(() => {
    void resumeSession().finally(() => setBooting(false));
  }, []);

  return (
    <div className={`app-root${IS_DEMO ? ' is-demo' : ''}`}>
      {DemoBar && (
        <Suspense fallback={null}>
          <DemoBar />
        </Suspense>
      )}
      {tabBlocked ? (
        <TabBlocked />
      ) : booting ? (
        <div className="boot">
          <Spinner size={32} />
        </div>
      ) : session ? (
        <Shell />
      ) : (
        <Login />
      )}
      <Modals />
      <Toasts />
    </div>
  );
}

/** Der Messenger ist mit diesem Konto schon in einem anderen Tab geöffnet. */
function TabBlocked() {
  return (
    <div className="boot">
      <div className="tab-blocked" role="alert">
        <Icon name="monitor" size={36} />
        <h1>In einem anderen Tab geöffnet</h1>
        <p>
          Der Messenger läuft {IS_DEMO ? '' : 'mit deinem Konto '}bereits in einem anderen Tab oder Fenster. Damit die Schlüssel der
          Verschlüsselung nicht durcheinandergeraten, ist er immer nur in einem Tab aktiv.
        </p>
        <button className="btn btn-primary" onClick={takeOverHere}>
          Hier verwenden
        </button>
        <p className="muted small">Der andere Tab hält dann an.</p>
      </div>
    </div>
  );
}

function Shell() {
  const roomId = useStore((s) => s.currentRoomId);
  const panel = useStore((s) => s.rightPanel);
  const compact = useStore((s) => s.prefs.compact);
  const narrowSidebar = useSidebarCollapsed();
  return (
    <div
      className={`shell${roomId ? ' has-room' : ''}${panel && roomId ? ' has-panel' : ''}${compact ? ' compact' : ''}${narrowSidebar ? ' sidebar-collapsed' : ''}`}
    >
      <Sidebar />
      {roomId ? <RoomView roomId={roomId} /> : <HomeView />}
      {roomId && panel && <RightPanel roomId={roomId} />}
      <ConnectionBanner />
    </div>
  );
}

function ConnectionBanner() {
  const connection = useStore((s) => s.connection);
  const synced = useStore((s) => s.initialSyncDone);
  if (connection !== 'offline' && synced) return null;
  return (
    <div className={`connection-banner${connection === 'offline' ? ' offline' : ''}`} role="status">
      {connection === 'offline' ? (
        <>
          <Icon name="wifiOff" size={16} /> Keine Verbindung zum Server – neuer Versuch läuft …
        </>
      ) : (
        <>
          <Spinner size={14} /> Wird synchronisiert …
        </>
      )}
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'success' ? 'check' : 'bell'} size={16} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}
