import { useEffect, useState } from 'react';
import { api, HttpError, onUnauthorized, type AppConfig, type User } from './api.ts';
import { AdminView } from './components/AdminView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { WorkspaceView } from './components/WorkspaceView.tsx';
import { bindAccountCache, clearAccountCaches } from './offline.ts';

const accounts = typeof BroadcastChannel === 'function' ? new BroadcastChannel('beeson-slides-account') : null;

type Route = { name: 'dashboard' } | { name: 'admin' } | { name: 'project'; id: string } | { name: 'login' };

function parseRoute(pathname: string): Route {
  if (pathname === '/admin') return { name: 'admin' };
  if (pathname === '/login') return { name: 'login' };
  const m = /^\/project\/([^/]+)/.exec(pathname);
  if (m) return { name: 'project', id: decodeURIComponent(m[1]) };
  return { name: 'dashboard' };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<'dark' | 'light'>(() => (localStorage.getItem('beeson-app-mode') === 'light' ? 'light' : 'dark'));

  useEffect(() => {
    document.documentElement.dataset.theme = mode;
    localStorage.setItem('beeson-app-mode', mode);
  }, [mode]);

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

  if (offline && (user === undefined || !config)) {
    return (
      <div className="login-wrap">
        <div className="stack" style={{ alignItems: 'center' }}>
          <p className="muted">Beeson Slides cannot reach the server. Signing in needs the network.</p>
          <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (user === undefined || !config) {
    return (
      <div className="login-wrap">
        <p className="muted">Loading Beeson Slides…</p>
      </div>
    );
  }

  if (!user) {
    const params = new URLSearchParams(window.location.search);
    return (
      <LoginView
        config={config}
        initialInvite={params.get('invite') ?? ''}
        initialError={params.get('error') ?? ''}
        onSignedIn={(signedIn) => {
          setUser(signedIn);
          navigate('/');
        }}
      />
    );
  }

  if (route.name === 'admin' && user.role === 'admin') {
    return <AdminView onBack={() => navigate('/')} onOpenProject={(id) => navigate(`/project/${encodeURIComponent(id)}`)} />;
  }

  if (route.name === 'project') {
    return <WorkspaceView projectId={route.id} config={config} onBack={() => navigate('/')} />;
  }

  return (
    <DashboardView
      user={user}
      config={config}
      mode={mode}
      onToggleMode={() => setMode((m) => (m === 'dark' ? 'light' : 'dark'))}
      onOpenProject={(id) => navigate(`/project/${encodeURIComponent(id)}`)}
      onOpenAdmin={() => navigate('/admin')}
      onLogout={signOut}
    />
  );
}
