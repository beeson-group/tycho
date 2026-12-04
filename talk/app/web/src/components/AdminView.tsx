import { useEffect, useState, type FormEvent } from 'react';
import { api, copyText, type Project, type User } from '../api.ts';
import { Shell, type Section } from './Shell.tsx';
import { Toast } from './ui.tsx';

type Props = {
  user: User;
  onGo: (section: Section) => void;
  onOpenProject: (id: string) => void;
  onLogout: () => void;
};

export function AdminView({ user, onGo, onOpenProject, onLogout }: Props) {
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
      setError(err instanceof Error ? err.message : 'The lab could not be loaded');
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
    <Shell user={user} section="admin" onGo={onGo} onLogout={onLogout}>
      <section>
        <h2>Talks</h2>
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Owner</th>
                <th>Theme</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id}>
                  <td>{p.title}</td>
                  <td>
                    <select className="field" value={p.ownerId} onChange={(e) => void reassign(p.id, e.target.value)} aria-label={`Owner of ${p.title}`}>
                      {activeUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} (@{u.login})
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="mono" data-label="Theme">{p.themeVersion}</td>
                  <td>
                    <button type="button" className="btn plain" onClick={() => onOpenProject(p.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>Members</h2>
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Login</th>
                <th>Role</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td className="mono">@{u.login}</td>
                  <td>{u.role === 'admin' ? 'Admin' : 'Member'}</td>
                  <td>
                    <button type="button" className={`btn plain${u.status === 'active' ? ' danger' : ''}`} onClick={() => void toggleStatus(u)}>
                      {u.status === 'active' ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>GitHub logins outside the organization</h2>
        <form className="row" onSubmit={addAllow}>
          <input className="field" value={allowLogin} onChange={(e) => setAllowLogin(e.target.value)} placeholder="Username" aria-label="GitHub username" />
          <input className="field" value={allowNote} onChange={(e) => setAllowNote(e.target.value)} placeholder="Note" aria-label="Note" />
          <button type="submit" className="btn">
            Add
          </button>
        </form>
        {allowlist.length > 0 && (
          <div className="table">
            <table>
              <tbody>
                {allowlist.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">@{a.login}</td>
                    <td className="muted">{a.note}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button type="button" className="btn plain danger" onClick={() => void api.adminRemoveAllowlist(a.id).then(load, (err: Error) => setError(err.message || 'The login could not be removed'))}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2>Invite links</h2>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void makeInvite();
          }}
        >
          <input className="field" type="number" min={1} max={50} style={{ flex: '0 0 72px' }} value={inviteUses} onChange={(e) => setInviteUses(Number(e.target.value) || 1)} aria-label="Uses" />
          <span className="muted">uses</span>
          <button type="submit" className="btn">
            Create link
          </button>
        </form>
        {lastInviteUrl && (
          <form className="row" onSubmit={(e) => e.preventDefault()}>
            <input className="field mono" readOnly value={lastInviteUrl} aria-label="Invite link" />
            <button type="button" className="btn" onClick={() => void copyText(lastInviteUrl).catch((err: Error) => setError(err.message))}>
              Copy
            </button>
          </form>
        )}
        {invites.length > 0 && (
          <div className="table">
            <table>
              <tbody>
                {invites.map((i) => (
                  <tr key={i.id}>
                    <td className="mono">{i.token.slice(0, 10)}…</td>
                    <td className="muted">
                      {i.revoked ? 'Revoked' : `${i.usedCount} of ${i.maxUses} used`}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {!i.revoked && (
                        <button type="button" className="btn plain danger" onClick={() => void api.adminRevokeInvite(i.id).then(load, (err: Error) => setError(err.message || 'The invite could not be revoked'))}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {error && <Toast text={error} error onDone={() => setError('')} />}
    </Shell>
  );
}
