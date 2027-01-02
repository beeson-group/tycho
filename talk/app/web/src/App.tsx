import { useEffect, useState } from 'react';
import { api, HttpError, onUnauthorized, type AppConfig, type User } from './api.ts';
import { desktop, openTalk, type Desktop, type DesktopCommand, type TalkPart } from './desktop.ts';
import { AdminView } from './components/AdminView.tsx';
import { CloneDialog } from './components/CloneDialog.tsx';
import { DashboardView, type OpenTalk } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { SettingsDialog } from './components/SettingsDialog.tsx';
import { SECTION_PATHS, type Section } from './components/Shell.tsx';
import { failure, Toast, useLatest } from './components/ui.tsx';
import { updateText } from './components/UpdateButton.tsx';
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
  const [shown, setShown] = useState<'settings' | 'clone' | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const run = useLatest(async (command: DesktopCommand) => {
    if (command.name === 'settings' || command.name === 'clone') return setShown((now) => now ?? command.name);
    if (command.name === 'checked') return setMessage({ text: updateText(command.update) });
    if (command.name !== 'open') return;
    try {
      const { id, mark } = await api.openFolder(command.folder);
      if (mark === 'update') desktop.showHome();
      else openTalk(desktop, id);
    } catch (err) {
      setMessage({ text: failure(err, 'The folder could not be opened'), error: true });
    }
  });
  useEffect(() => desktop.onCommand((command) => void run.current(command)), []);
  return (
    <>
      {shown === 'settings' && <SettingsDialog desktop={desktop} onClose={() => setShown(null)} />}
      {shown === 'clone' && <CloneDialog desktop={desktop} onError={(text) => setMessage(text ? { text, error: true } : null)} onClose={() => setShown(null)} />}
      {message && <Toast {...message} onDone={() => setMessage(null)} />}
    </>
  );
}

function DesktopTalk({ desktop, user, id }: { desktop: Desktop; user: User; id: string }) {
  useEffect(() => {
    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(withoutFrames);
    };
    const drawn = () => {
      stop();
      desktop.talkDrawn(id);
    };
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(drawn)));
    const withoutFrames = setTimeout(drawn, 1000);
    return stop;
  }, [id]);
  return <WorkspaceView user={user} projectId={id} part={window.location.search.slice(1) as TalkPart} onBack={() => desktop.showHome()} />;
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
    const { preloaded, part, updateTheme } = opened?.id === route.id ? opened : {};
    return <WorkspaceView key={route.id} user={user} projectId={route.id} preloaded={preloaded} part={part} updateTheme={updateTheme} onBack={() => { setOpened(null); navigate('/'); }} />;
  }

  return (
    <DashboardView
      account={account}
      first={askedDashboard}
      onGo={go}
      onOpenProject={(id, talk) => {
        if (desktop) return openTalk(desktop, id, talk?.part);
        setOpened({ id, ...talk });
        navigate(`/project/${encodeURIComponent(id)}`);
      }}
    />
  );
}
