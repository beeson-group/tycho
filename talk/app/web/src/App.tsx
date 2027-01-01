import { useEffect, useState } from 'react';
import { api, HttpError, onUnauthorized, type AppConfig, type User } from './api.ts';
import { desktop, openTalk, type Desktop, type DesktopCommand } from './desktop.ts';
import { AdminView } from './components/AdminView.tsx';
import { DashboardView, type OpenTalk } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { SettingsDialog } from './components/SettingsDialog.tsx';
import { SECTION_PATHS, type Section } from './components/Shell.tsx';
import { failure, Toast, useLatest } from './components/ui.tsx';
import { WorkspaceView } from './components/WorkspaceView.tsx';

const accounts = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tycho-talk-account') : null;

type Route = { name: 'dashboard' } | { name: 'admin' } | { name: 'project'; id: string } | { name: 'login' };

function parseRoute(pathname: string): Route {
  if (pathname === '/admin') return { name: 'admin' };
  if (pathname === '/login') return { name: 'login' };
  const m = /^\/project\/([^/]+)/.exec(pathname);
  if (m) return { name: 'project', id: decodeURIComponent(m[1]) };
  return { name: 'dashboard' };
}

let asked = parseRoute(window.location.pathname).name === 'dashboard' ? api.dashboard() : null;
asked?.catch(() => (asked = null));
const askedDashboard = () => {
  const first = asked ?? api.dashboard();
  asked = null;
  return first;
};

export function App() {
  return (
    <>
      <Pages />
      {desktop && <DesktopWindows desktop={desktop} />}
    </>
  );
}

function DesktopWindows({ desktop }: { desktop: Desktop }) {
  const [settings, setSettings] = useState(false);
  const [error, setError] = useState('');
  const run = useLatest(async (command: DesktopCommand) => {
    if (command.name === 'settings') return setSettings(true);
    if (command.name !== 'open') return;
    try {
      const { id, mark } = await api.openFolder(command.folder);
      if (mark === 'update') desktop.showHome();
      else openTalk(desktop, id);
    } catch (err) {
      setError(failure(err, 'The folder could not be opened'));
    }
  });
  useEffect(() => desktop.onCommand((command) => void run.current(command)), []);
  return (
    <>
      {settings && <SettingsDialog desktop={desktop} onClose={() => setSettings(false)} />}
      {error && <Toast text={error} error onDone={() => setError('')} />}
    </>
  );
}

function DesktopTalk({ desktop, user, id }: { desktop: Desktop; user: User; id: string }) {
  useEffect(() => {
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => desktop.talkDrawn(id))));
    return () => cancelAnimationFrame(frame);
  }, [id]);
  return <WorkspaceView user={user} projectId={id} updateTheme={new URLSearchParams(window.location.search).has('update-theme')} onBack={() => desktop.showHome()} />;
}

function Pages() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [signedIn, setSignedIn] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<(OpenTalk & { id: string }) | null>(null);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const leave = () => {
    accounts?.postMessage(null);
    setUser(null);
  };

  const loadMe = async () => {
    const me = await api.me();
    if (!me.user) return leave();
    setUser(me.user);
    setSignedIn(me.signedIn);
  };

  useEffect(() => {
    setOffline(false);
    void api.config().then(setConfig, () => setOffline(true));
    void loadMe().catch((err: unknown) => {
      if (err instanceof HttpError) {
        setFailed(true);
        setUser(null);
      } else setOffline(true);
    });
  }, [attempt]);

  useEffect(
    () =>
      desktop?.onCommand(({ name }) => {
        if (name !== 'home') return;
        asked = null;
        void loadMe().catch(() => {});
      }),
    [],
  );

  const userId = user === undefined ? undefined : (user?.id ?? null);
  useEffect(() => {
    if (userId) {
      accounts?.postMessage(userId);
    }
    if (!accounts) return;
    accounts.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (userId === undefined || data === userId) return;
      if (data === null) setUser(null);
      else window.location.reload();
    };
  }, [userId]);

  useEffect(() => onUnauthorized(leave), []);

  const landing = user === null && !failed && !!config?.githubEnabled && !config.devAuth && route.name !== 'login';
  useEffect(() => {
    if (landing) window.location.replace(`/login${window.location.search}#${window.location.pathname}`);
  }, [landing]);

  const signOut = () => {
    if (desktop) return void api.signOut().then(loadMe, () => {});
    void api
      .logout()
      .catch(() => {})
      .finally(leave);
  };

  const navigate = (path: string) => {
    window.history.pushState(null, '', path);
    setRoute(parseRoute(path));
  };

  const go = (section: Section) => navigate(SECTION_PATHS[section]);

  if (offline && (user === undefined || !config)) {
    return (
      <main className="center">
        <div className="stack" style={{ alignItems: 'center' }}>
          <p className="muted">The server cannot be reached. Signing in needs the network.</p>
          <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  if (user === undefined || !config || landing) {
    return (
      <main className="center" aria-busy="true" />
    );
  }

  if (!user) {
    const params = new URLSearchParams(window.location.search);
    return (
      <LoginView
        config={config}
        invite={params.get('invite')?.trim() ?? ''}
        initialError={params.get('error') ?? ''}
        onSignedIn={(signedIn) => {
          setUser(signedIn);
          navigate('/');
        }}
      />
    );
  }

  const account = { user, signedIn, onSignIn: () => void api.signIn().catch(() => {}), onLogout: signOut };

  if (route.name === 'admin' && user.role === 'admin') {
    return <AdminView account={account} onGo={go} />;
  }

  if (route.name === 'project') {
    if (desktop) return <DesktopTalk desktop={desktop} user={user} id={route.id} />;
    const { preloaded, updateTheme } = opened?.id === route.id ? opened : {};
    return <WorkspaceView user={user} projectId={route.id} preloaded={preloaded} updateTheme={updateTheme} onBack={() => { setOpened(null); navigate('/'); }} />;
  }

  return (
    <DashboardView
      account={account}
      first={askedDashboard}
      onGo={go}
      onOpenProject={(id, talk) => {
        if (desktop) return openTalk(desktop, id, talk?.updateTheme);
        setOpened({ id, ...talk });
        navigate(`/project/${encodeURIComponent(id)}`);
      }}
    />
  );
}
