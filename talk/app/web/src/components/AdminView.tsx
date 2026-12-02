import { useEffect, useState, type FormEvent } from 'react';
import { api, copyText, type Project, type User } from '../api.ts';

type Props = {
  onBack: () => void;
  onOpenProject: (id: string) => void;
};

export function AdminView({ onBack, onOpenProject }: Props) {
  const [users, setUsers] = useState<User[]>([]);
  const [projects, setProjects] = useState<(Project & { ownerName: string; ownerLogin: string })[]>([]);
  const [allowlist, setAllowlist] = useState<{ id: string; login: string; note?: string }[]>([]);
  const [invites, setInvites] = useState<{ id: string; token: string; maxUses: number; usedCount: number; revoked: boolean }[]>([]);
  const [allowLogin, setAllowLogin] = useState('');
  const [allowNote, setAllowNote] = useState('');
  const [inviteUses, setInviteUses] = useState(1);
  const [lastInviteUrl, setLastInviteUrl] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    setError('');
    try {
      const [u, p, a, i] = await Promise.all([api.adminUsers(), api.adminProjects(), api.adminAllowlist(), api.adminInvites()]);
      setUsers(u.users);
      setProjects(p.projects);
      setAllowlist(a.allowlist);
      setInvites(i.invites);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin load failed');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleStatus = async (u: User) => {
    try {
      await api.adminSetUserStatus(u.id, u.status === 'active' ? 'disabled' : 'active');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    }
  };

  const reassign = async (projectId: string, newOwnerId: string) => {
    if (!newOwnerId) return;
    try {
      await api.adminReassign(projectId, newOwnerId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reassignment failed');
    }
  };

  const addAllow = async (e: FormEvent) => {
    e.preventDefault();
    if (!allowLogin.trim()) return;
    try {
      await api.adminAddAllowlist(allowLogin.trim(), allowNote.trim() || undefined);
      setAllowLogin('');
      setAllowNote('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Allowlist update failed');
    }
  };

  const makeInvite = async () => {
    try {
      const res = await api.adminCreateInvite(inviteUses, 14);
      setLastInviteUrl(res.url);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invite creation failed');
    }
  };

  const activeUsers = users.filter((u) => u.status === 'active');

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand-mark">
          <button type="button" className="btn sm" onClick={onBack}>
            Back
          </button>
          <h1 className="serif">Lab administration</h1>
        </div>
      </header>

      {error && <div className="error-line" style={{ marginBottom: 16 }}>{error}</div>}

      <section className="section-block">
        <h2 className="serif">All lab projects ({projects.length})</h2>
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Owner</th>
                <th>Theme</th>
                <th>Reassign owner</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id}>
                  <td>{p.title}</td>
                  <td>
                    {p.ownerName} <span className="muted">(@{p.ownerLogin})</span>
                  </td>
                  <td className="mono">{p.themeVersion}</td>
                  <td>
                    <select className="field" value={p.ownerId} onChange={(e) => void reassign(p.id, e.target.value)}>
                      {activeUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} (@{u.login})
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button type="button" className="btn sm" onClick={() => onOpenProject(p.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section-block">
        <h2 className="serif">Members ({users.length})</h2>
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Login</th>
                <th>Role</th>
                <th>Status</th>
                <th>Account</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td className="mono">@{u.login}</td>
                  <td>{u.role}</td>
                  <td>
                    <span className={`chip ${u.status === 'disabled' ? 'warn' : ''}`}>{u.status}</span>
                  </td>
                  <td>
                    <button type="button" className="btn sm" onClick={() => void toggleStatus(u)}>
                      {u.status === 'active' ? 'Disable' : 'Re-enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section-block">
        <h2 className="serif">GitHub allowlist</h2>
        <form className="row" onSubmit={addAllow} style={{ marginBottom: 12 }}>
          <input className="field" style={{ flex: 1, minWidth: 160 }} value={allowLogin} onChange={(e) => setAllowLogin(e.target.value)} placeholder="GitHub username" />
          <input className="field" style={{ flex: 1, minWidth: 160 }} value={allowNote} onChange={(e) => setAllowNote(e.target.value)} placeholder="Note (optional)" />
          <button type="submit" className="btn primary">
            Add
          </button>
        </form>
        <div className="stack">
          {allowlist.map((a) => (
            <div className="row" key={a.id} style={{ justifyContent: 'space-between' }}>
              <div>
                <strong className="mono">@{a.login}</strong> {a.note && <span className="muted">· {a.note}</span>}
              </div>
              <button type="button" className="btn danger sm" onClick={() => void api.adminRemoveAllowlist(a.id).then(load, (err: Error) => setError(err.message || 'Could not remove the login'))}>
                Remove
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="section-block">
        <h2 className="serif">Invite links</h2>
        <div className="row" style={{ marginBottom: 12 }}>
          <label className="row">
            <span className="muted">Max uses</span>
            <input className="field" type="number" min={1} max={50} style={{ width: 80 }} value={inviteUses} onChange={(e) => setInviteUses(Number(e.target.value) || 1)} />
          </label>
          <button type="button" className="btn primary" onClick={makeInvite}>
            Create invite link
          </button>
        </div>
        {lastInviteUrl && (
          <div className="row" style={{ marginBottom: 12 }}>
            <input className="field mono" style={{ flex: 1 }} readOnly value={lastInviteUrl} />
            <button type="button" className="btn sm" onClick={() => void copyText(lastInviteUrl).catch((err: Error) => setError(err.message))}>
              Copy link
            </button>
          </div>
        )}
        <div className="stack">
          {invites.map((i) => (
            <div className="row" key={i.id} style={{ justifyContent: 'space-between' }}>
              <div className="mono">
                {i.token.slice(0, 10)}… ({i.usedCount}/{i.maxUses}) {i.revoked && <span className="chip warn">revoked</span>}
              </div>
              {!i.revoked && (
                <button type="button" className="btn danger sm" onClick={() => void api.adminRevokeInvite(i.id).then(load, (err: Error) => setError(err.message || 'Could not revoke the invite'))}>
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
