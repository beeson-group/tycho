import { useEffect, useState, type FormEvent } from 'react';
import { api, copyText, type AppConfig, type PendingInvite, type Project, type User } from '../api.ts';
import { getOfflineProjectIds, removeProjectOffline, saveProjectOffline } from '../offline.ts';

type Props = {
  user: User;
  config: AppConfig;
  mode: 'dark' | 'light';
  onToggleMode: () => void;
  onOpenProject: (id: string) => void;
  onOpenAdmin: () => void;
  onLogout: () => void;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function DashboardView({ user, config, mode, onToggleMode, onOpenProject, onOpenAdmin, onLogout }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [warnBytes, setWarnBytes] = useState(2 * 1024 * 1024 * 1024);
  const [offlineIds, setOfflineIds] = useState<Set<string>>(() => getOfflineProjectIds());
  const [savingOffline, setSavingOffline] = useState<string | null>(null);
  const [cliError, setCliError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<'talk' | 'poster'>('talk');
  const [newTemplate, setNewTemplate] = useState<'blank' | 'demo'>('blank');
  const [showCli, setShowCli] = useState(false);
  const [cliTokens, setCliTokens] = useState<{ id: string; name: string; revoked: boolean; createdAt: number; lastUsedAt?: number }[]>([]);
  const [cliName, setCliName] = useState('');
  const [createdToken, setCreatedToken] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.dashboard();
      setProjects(data.projects);
      setInvites(data.pendingInvites);
      setCurrentThemeVersion(data.currentThemeVersion);
      setWarnBytes(data.projectWarnBytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load projects');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const { project } = await api.createProject({ title: newTitle.trim() || 'Untitled Talk', kind: newKind, template: newTemplate });
      setShowNew(false);
      setNewTitle('');
      onOpenProject(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create project');
    }
  };

  const respond = async (projectId: string, action: 'accept' | 'decline') => {
    try {
      await api.respondInvite(projectId, action);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not respond to invite');
    }
  };

  const duplicate = async (p: Project) => {
    try {
      await api.duplicateProject(p.id, `${p.title} (Copy)`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not duplicate project');
    }
  };

  const remove = async (p: Project) => {
    if (!window.confirm(`Delete "${p.title}"? This removes the project folder on the server.`)) return;
    try {
      await api.deleteProject(p.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete project');
    }
  };

  const toggleOffline = async (projectId: string) => {
    setSavingOffline(projectId);
    setError('');
    try {
      const answer = offlineIds.has(projectId) ? await removeProjectOffline(projectId) : await saveProjectOffline(projectId, config);
      if (!answer.ok) setError(answer.error ?? 'The project could not be saved for offline use');
    } finally {
      setOfflineIds(getOfflineProjectIds());
      setSavingOffline(null);
    }
  };

  const openCliModal = async () => {
    setShowCli(true);
    setCreatedToken('');
    setCliError('');
    try {
      const { tokens } = await api.listCliTokens();
      setCliTokens(tokens);
    } catch (err) {
      setCliError(err instanceof Error ? err.message : 'Could not load tokens');
    }
  };

  const createToken = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.createCliToken(cliName.trim() || 'Laptop CLI');
      setCreatedToken(res.token);
      setCliName('');
      const { tokens } = await api.listCliTokens();
      setCliTokens(tokens);
    } catch (err) {
      setCliError(err instanceof Error ? err.message : 'Could not create token');
    }
  };

  const revokeToken = async (id: string) => {
    setCliError('');
    try {
      await api.revokeCliToken(id);
      const { tokens } = await api.listCliTokens();
      setCliTokens(tokens);
    } catch (err) {
      setCliError(err instanceof Error ? err.message : 'Could not revoke the token');
    }
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand-mark">
          <h1 className="serif">Beeson Slides</h1>
          <span className="chip">{user.name}</span>
          {user.role === 'admin' && <span className="chip violet">Admin</span>}
        </div>
        <div className="topbar-actions">
          <button type="button" className="btn primary" onClick={() => setShowNew(true)}>
            New project
          </button>
          <button type="button" className="btn" onClick={openCliModal}>
            CLI tokens
          </button>
          {user.role === 'admin' && (
            <button type="button" className="btn violet" onClick={onOpenAdmin}>
              Admin
            </button>
          )}
          <button type="button" className="btn" onClick={onToggleMode}>
            {mode === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <button type="button" className="btn ghost" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </header>

      {error && <div className="error-line" style={{ marginBottom: 16 }}>{error}</div>}

      {invites.length > 0 && (
        <section className="banner" aria-label="Pending project shares">
          <h2>Pending shares</h2>
          {invites.map((inv) => (
            <div className="invite-row" key={inv.projectId}>
              <div>
                <strong>{inv.title}</strong>{' '}
                <span className="muted">
                  shared by {inv.invitedBy} as {inv.role}
                </span>
              </div>
              <div className="row">
                <button type="button" className="btn primary sm" onClick={() => respond(inv.projectId, 'accept')}>
                  Accept
                </button>
                <button type="button" className="btn sm" onClick={() => respond(inv.projectId, 'decline')}>
                  Decline
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {loading ? (
        <p className="muted">Loading projects…</p>
      ) : projects.length === 0 ? (
        <div className="empty-state">
          <p style={{ marginTop: 0 }}>You have no projects yet.</p>
          <button type="button" className="btn primary" onClick={() => setShowNew(true)}>
            Create your first talk
          </button>
        </div>
      ) : (
        <div className="grid">
          {projects.map((p) => {
            const upgradeable = currentThemeVersion && p.themeVersion !== currentThemeVersion;
            const offline = offlineIds.has(p.id);
            const large = p.sizeBytes >= warnBytes;
            return (
              <article className="project-tile" key={p.id}>
                <h2 className="project-title serif">{p.title}</h2>
                <div className="project-meta">
                  <span className="chip">{p.role}</span>
                  <span className="chip">{p.kind}</span>
                  <span className="chip">theme {p.themeVersion}</span>
                  {upgradeable && <span className="chip accent">Upgrade available</span>}
                  {offline && <span className="chip violet">Offline ready</span>}
                  {large && <span className="chip warn">{formatBytes(p.sizeBytes)}</span>}
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  Updated {new Date(p.updatedAt).toLocaleString()} · {formatBytes(p.sizeBytes)}
                </div>
                <div className="project-actions">
                  <button type="button" className="btn primary sm" onClick={() => onOpenProject(p.id)}>
                    Open
                  </button>
                  <a className="btn sm" href={`/p/${encodeURIComponent(p.id)}/index.html`} target="_blank" rel="noreferrer">
                    Present
                  </a>
                  <button type="button" className="btn sm" disabled={savingOffline !== null} onClick={() => void toggleOffline(p.id)}>
                    {savingOffline === p.id ? 'Saving…' : offline ? 'Remove offline' : 'Save for offline'}
                  </button>
                  <button type="button" className="btn sm" onClick={() => duplicate(p)}>
                    Duplicate
                  </button>
                  {(p.role === 'owner' || p.role === 'admin') && (
                    <button type="button" className="btn danger sm" onClick={() => remove(p)}>
                      Delete
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {showNew && (
        <div className="modal-backdrop" onClick={() => setShowNew(false)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={create}>
            <h2 className="serif">New project</h2>
            <label className="stack">
              <span className="muted">Title</span>
              <input className="field" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Periodic Orbits in Cislunar Space" autoFocus required />
            </label>
            <div className="row">
              <label className="stack" style={{ flex: 1 }}>
                <span className="muted">Start from</span>
                <select className="field" value={newTemplate} onChange={(e) => setNewTemplate(e.target.value as 'blank' | 'demo')}>
                  <option value="blank">Blank talk</option>
                  <option value="demo">Demo deck template</option>
                </select>
              </label>
              <label className="stack" style={{ flex: 1 }}>
                <span className="muted">Kind</span>
                <select className="field" value={newKind} onChange={(e) => setNewKind(e.target.value as 'talk' | 'poster')}>
                  <option value="talk">Talk</option>
                  <option value="poster">Poster (preview)</option>
                </select>
              </label>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setShowNew(false)}>
                Cancel
              </button>
              <button type="submit" className="btn primary">
                Create project
              </button>
            </div>
          </form>
        </div>
      )}

      {showCli && (
        <div className="modal-backdrop" onClick={() => setShowCli(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="serif">CLI tokens</h2>
            <p className="muted" style={{ margin: 0 }}>
              Use a personal token with <code className="mono">slides login</code> on your laptop to sync projects and run coding agents.
            </p>
            <form className="row" onSubmit={createToken}>
              <input className="field" style={{ flex: 1 }} value={cliName} onChange={(e) => setCliName(e.target.value)} placeholder="Token label (e.g. MacBook)" />
              <button type="submit" className="btn primary">
                Generate
              </button>
            </form>
            {createdToken && (
              <div className="section-block" style={{ margin: 0 }}>
                <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                  Copy this token now. It is not shown again.
                </div>
                <div className="row">
                  <input className="field mono" readOnly value={createdToken} />
                  <button type="button" className="btn sm" onClick={() => void copyText(createdToken).catch((err: Error) => setCliError(err.message))}>
                    Copy
                  </button>
                </div>
              </div>
            )}
            {cliError && <div className="error-line">{cliError}</div>}
            <div className="stack">
              {cliTokens.map((t) => (
                <div className="row" key={t.id} style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{t.name}</strong> {t.revoked && <span className="chip warn">revoked</span>}
                  </div>
                  {!t.revoked && (
                    <button type="button" className="btn danger sm" onClick={() => void revokeToken(t.id)}>
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setShowCli(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
