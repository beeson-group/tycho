import { useEffect, useState } from 'react';
import { api, HttpError, onUnauthorized, type AppConfig, type User } from './api.ts';
import { AdminView } from './components/AdminView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { SECTION_PATHS, type Section } from './components/Shell.tsx';
import { WorkspaceView } from './components/WorkspaceView.tsx';
import { bindAccountCache, clearAccountCaches } from './offline.ts';

const accounts = typeof BroadcastChannel === 'function' ? new BroadcastChannel('beeson-slides-account') : null;

type Route = { name: 'dashboard'; section: 'all' | 'mine' | 'shared' } | { name: 'admin' } | { name: 'project'; id: string } | { name: 'login' };

function parseRoute(pathname: string): Route {
  if (pathname === '/admin') return { name: 'admin' };
  if (pathname === '/yours') return { name: 'dashboard', section: 'mine' };
  if (pathname === '/shared') return { name: 'dashboard', section: 'shared' };
  if (pathname === '/login') return { name: 'login' };
  const m = /^\/project\/([^/]+)/.exec(pathname);
  if (m) return { name: 'project', id: decodeURIComponent(m[1]) };
  return { name: 'dashboard', section: 'all' };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const leave = () => {
    void clearAccountCaches();
    accounts?.postMessage(null);
    setUser(null);
  };

  useEffect(() => {
    setOffline(false);
    void api.config().then(setConfig, () => setOffline(true));
    void api.me().then(
      (me) => (me.user ? setUser(me.user) : leave()),
      (err: unknown) => {
        if (err instanceof HttpError) setUser(null);
        else setOffline(true);
      },
    );
  }, [attempt]);

  const userId = user === undefined ? undefined : (user?.id ?? null);
  useEffect(() => {
    if (userId) {
      void bindAccountCache(userId);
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

  if (user === undefined || !config) {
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
    return <AdminView user={user} onGo={go} onOpenProject={(id) => navigate(`/project/${encodeURIComponent(id)}`)} onLogout={signOut} />;
  }

  if (route.name === 'project') {
    return <WorkspaceView projectId={route.id} config={config} onBack={() => navigate('/')} />;
  }

  return (
    <DashboardView
      user={user}
      config={config}
      section={route.name === 'dashboard' ? route.section : 'all'}
      onGo={go}
      onOpenProject={(id) => navigate(`/project/${encodeURIComponent(id)}`)}
      onLogout={signOut}
    />
  );
}
