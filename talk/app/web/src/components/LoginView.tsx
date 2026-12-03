import { useState, type FormEvent } from 'react';
import { api, type AppConfig, type User } from '../api.ts';

type Props = {
  config: AppConfig;
  invite: string;
  initialError: string;
  onSignedIn: (user: User) => void;
};

export function LoginView({ config, invite, initialError, onSignedIn }: Props) {
  const [devLogin, setDevLogin] = useState('');
  const [orgMember, setOrgMember] = useState(true);
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  const startGithub = () => {
    window.location.href = `/api/auth/github${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;
  };

  const submitDev = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const login = devLogin.trim();
      const { user } = await api.devLogin({ login, name: login, inviteToken: invite || undefined, isOrgMember: orgMember });
      onSignedIn(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <div className="card">
        <img src="/brand/favicon-192x192.png" alt="" />
        <h1>Beeson Slides</h1>
        {invite && <p>You are invited. Sign in with GitHub to accept.</p>}
        {error && (
          <p className="muted" role="alert">
            {error}
          </p>
        )}
        {config.githubEnabled && (
          <button type="button" className="btn primary" onClick={startGithub}>
            Sign in with GitHub
          </button>
        )}
        {!config.githubEnabled && !config.devAuth && <p className="muted">GitHub sign-in is not set up on this server.</p>}
        {config.devAuth && (
          <details open={!config.githubEnabled}>
            <summary>Local sign-in</summary>
            <form className="stack" onSubmit={submitDev}>
              <input className="field" value={devLogin} onChange={(e) => setDevLogin(e.target.value)} placeholder="GitHub username" aria-label="GitHub username" required />
              <label className="check">
                <input type="checkbox" checked={orgMember} onChange={(e) => setOrgMember(e.target.checked)} />
                Lab member
              </label>
              <button type="submit" className="btn" disabled={busy}>
                Sign in
              </button>
            </form>
          </details>
        )}
      </div>
    </main>
  );
}
