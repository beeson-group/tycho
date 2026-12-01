import { useEffect, useState } from 'react';
import { api, type AppConfig, type User } from './api.ts';
import { AdminView } from './components/AdminView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { WorkspaceView } from './components/WorkspaceView.tsx';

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

  useEffect(() => {
    void Promise.all([api.config(), api.me()])
      .then(([cfg, me]) => {
        setConfig(cfg);
        setUser(me.user);
      })
      .catch(() => {
        setUser(null);
      });
  }, []);

  const navigate = (path: string) => {
    window.history.pushState(null, '', path);
    setRoute(parseRoute(path));
  };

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
    return <WorkspaceView projectId={route.id} onBack={() => navigate('/')} />;
  }

  return (
    <DashboardView
      user={user}
      mode={mode}
      onToggleMode={() => setMode((m) => (m === 'dark' ? 'light' : 'dark'))}
      onOpenProject={(id) => navigate(`/project/${encodeURIComponent(id)}`)}
      onOpenAdmin={() => navigate('/admin')}
      onLogout={() => void api.logout().then(() => setUser(null))}
    />
  );
}
