import { useEffect, useState } from 'react';
import { api, HttpError, onUnauthorized, type AppConfig, type User } from './api.ts';
import { AdminView } from './components/AdminView.tsx';
import { DashboardView, type OpenTalk } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { SECTION_PATHS, type Section } from './components/Shell.tsx';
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
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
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

  useEffect(() => {
    setOffline(false);
    void api.config().then(setConfig, () => setOffline(true));
    void api.me().then(
      (me) => (me.user ? setUser(me.user) : leave()),
      (err: unknown) => {
        if (err instanceof HttpError) {
          setFailed(true);
          setUser(null);
        } else setOffline(true);
      },
    );
  }, [attempt]);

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

  if (route.name === 'admin' && user.role === 'admin') {
    return <AdminView user={user} onGo={go} onLogout={signOut} />;
  }

  if (route.name === 'project') {
    const { preloaded, updateTheme } = opened?.id === route.id ? opened : {};
    return <WorkspaceView key={route.id} user={user} projectId={route.id} preloaded={preloaded} updateTheme={updateTheme} onBack={() => { setOpened(null); navigate('/'); }} />;
  }

  return (
    <DashboardView
      user={user}
      first={askedDashboard}
      onGo={go}
      onOpenProject={(id, talk) => {
        setOpened({ id, ...talk });
        navigate(`/project/${encodeURIComponent(id)}`);
      }}
      onLogout={signOut}
    />
  );
}
