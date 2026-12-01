import { useState, type FormEvent } from 'react';
import { api, type AppConfig, type User } from '../api.ts';

type Props = {
  config: AppConfig;
  initialInvite: string;
  initialError: string;
  onSignedIn: (user: User) => void;
};

export function LoginView({ config, initialInvite, initialError, onSignedIn }: Props) {
  const [invite, setInvite] = useState(initialInvite);
  const [devLogin, setDevLogin] = useState('');
  const [devName, setDevName] = useState('');
  const [orgMember, setOrgMember] = useState(true);
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  const startGithub = () => {
    const query = invite.trim() ? `?invite=${encodeURIComponent(invite.trim())}` : '';
    window.location.href = `/api/auth/github${query}`;
  };

  const submitDev = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const { user } = await api.devLogin({
        login: devLogin.trim(),
        name: devName.trim() || devLogin.trim(),
        inviteToken: invite.trim() || undefined,
        isOrgMember: orgMember,
      });
      onSignedIn(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-box">
        <h1 className="serif">Beeson Slides</h1>
        <p className="muted" style={{ margin: 0 }}>
          Sign in with your GitHub account to open or create lab talk projects. New members start with zero projects until shared.
        </p>
        {error && <div className="error-line" role="alert">{error}</div>}
        <label className="stack">
          <span className="muted">Invite code (optional for non-organization accounts)</span>
          <input className="field" value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="Paste invite token" />
        </label>
        {config.githubEnabled && (
          <button type="button" className="btn primary" onClick={startGithub}>
            Continue with GitHub
          </button>
        )}
        {config.devAuth && (
          <form className="stack" onSubmit={submitDev} style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
            <span className="muted">Local development sign in</span>
            <input className="field" value={devLogin} onChange={(e) => setDevLogin(e.target.value)} placeholder="GitHub username" required />
            <input className="field" value={devName} onChange={(e) => setDevName(e.target.value)} placeholder="Display name" />
            <label className="row" style={{ fontSize: 13 }}>
              <input type="checkbox" checked={orgMember} onChange={(e) => setOrgMember(e.target.checked)} />
              <span>Lab GitHub organization member</span>
            </label>
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in locally'}
            </button>
          </form>
        )}
        {!config.githubEnabled && !config.devAuth && (
          <div className="error-line">GitHub OAuth is not configured on this server yet.</div>
        )}
      </div>
    </div>
  );
}
