import { useEffect, useState } from 'react';
import { api, copyText, type DeletedProject, type ListedProject, type User } from '../api.ts';
import { Shell, type Section } from './Shell.tsx';
import { Action, Dropdown, Toast, ago, failure } from './ui.tsx';

type Props = {
  user: User;
  onGo: (section: Section) => void;
  onLogout: () => void;
};

export function AdminView({ user, onGo, onLogout }: Props) {
  const [users, setUsers] = useState<User[]>([]);
  const [projects, setProjects] = useState<ListedProject[]>([]);
  const [allowlist, setAllowlist] = useState<{ id: string; login: string; note?: string }[]>([]);
  const [invites, setInvites] = useState<{ id: string; token: string; maxUses: number; usedCount: number; revoked: boolean }[]>([]);
  const [allowLogin, setAllowLogin] = useState('');
  const [allowNote, setAllowNote] = useState('');
  const [inviteUses, setInviteUses] = useState(1);
  const [lastInviteUrl, setLastInviteUrl] = useState('');
  const [deleted, setDeleted] = useState<DeletedProject[]>([]);
  const [error, setError] = useState('');

  const [reassigned, setReassigned] = useState<{ id: string; text: string; error: boolean } | null>(null);

  const load = async () => {
    const [u, p, a, i, d] = await Promise.all([api.adminUsers(), api.adminProjects(), api.adminAllowlist(), api.adminInvites(), api.dashboard()]);
    setUsers(u.users);
    setProjects(p.projects);
    setAllowlist(a.allowlist);
    setInvites(i.invites);
    setDeleted(d.deleted);
  };

  useEffect(() => {
    load().catch((err) => setError(failure(err, 'The group could not be loaded')));
  }, []);

  const act = async (run: () => Promise<unknown>, failed: string) => {
    setError('');
    try {
      await run();
      await load();
    } catch (err) {
      setError(failure(err, failed));
    }
  };

  const reassign = async (p: ListedProject, newOwnerId: string) => {
    if (!newOwnerId) return;
    setReassigned({ id: p.id, text: 'Moving…', error: false });
    try {
      await api.adminReassign(p.id, newOwnerId);
      await load();
      setReassigned({ id: p.id, text: 'Owner changed', error: false });
    } catch (err) {
      setReassigned({ id: p.id, text: failure(err, 'The owner could not be changed'), error: true });
    }
  };

  const addAllow = async () => {
    if (!allowLogin.trim()) throw new Error('Type a GitHub username first');
    const login = allowLogin.trim();
    await api.adminAddAllowlist(login, allowNote.trim() || undefined);
    setAllowLogin('');
    setAllowNote('');
    await load();
    return `@${login} can sign in`;
  };

  const makeInvite = async () => {
    const res = await api.adminCreateInvite(inviteUses, 14);
    setLastInviteUrl(res.url);
    await load();
    return 'Link created, copy it below';
  };

  return (
    <Shell user={user} deleted={deleted} onRestored={load} onGo={onGo} onLogout={onLogout}>
      <div className="admin">
        <h1>Group administration</h1>
        <section>
          <h2>Talks</h2>
          <div className="table">
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Owner</th>
                  <th>Theme</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id}>
                    <td>{p.title}</td>
                    <td>
                      {p.sharedWith.length ? (
                        <select className="field" value={p.ownerId} disabled={reassigned?.id === p.id && reassigned.text === 'Moving…'} onChange={(e) => void reassign(p, e.target.value)} aria-label={`Owner of ${p.title}`}>
                          {[{ id: p.ownerId, name: p.ownerName, login: p.ownerLogin }, ...p.sharedWith].map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} (@{u.login})
                            </option>
                          ))}
                        </select>
                      ) : (
                        `${p.ownerName} (@${p.ownerLogin})`
                      )}
                      {reassigned?.id === p.id && (
                        <span className={`result${reassigned.error ? ' error' : ''}`} role={reassigned.error ? 'alert' : 'status'}>
                          {reassigned.text}
                        </span>
                      )}
                    </td>
                    <td className="mono" data-label="Theme">{p.themeVersion}</td>
                    <td data-label="Updated">{ago(p.updatedAt)}</td>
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
                    <td className="act">
                      {u.status === 'active' ? (
                        <Dropdown
                          label={`Actions on ${u.name}`}
                          items={[{ label: 'Disable', danger: true, onSelect: () => act(() => api.adminSetUserStatus(u.id, 'disabled'), 'The account could not be changed') }]}
                          end
                        />
                      ) : (
                        <Action className="btn plain" run={() => api.adminSetUserStatus(u.id, 'active').then(load)} failed="The account could not be changed">
                          Enable
                        </Action>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <h2>GitHub logins outside the organization</h2>
          <form className="row wrap" onSubmit={(e) => e.preventDefault()}>
            <input className="field" value={allowLogin} onChange={(e) => setAllowLogin(e.target.value)} placeholder="Username" aria-label="GitHub username" />
            <input className="field" value={allowNote} onChange={(e) => setAllowNote(e.target.value)} placeholder="Note" aria-label="Note" />
            <Action type="submit" run={addAllow} failed="The login could not be added">
              Add
            </Action>
          </form>
          {allowlist.length > 0 && (
            <div className="table">
              <table>
                <tbody>
                  {allowlist.map((a) => (
                    <tr key={a.id}>
                      <td className="mono">@{a.login}</td>
                      <td className="muted">{a.note}</td>
                      <td className="act">
                        <Dropdown label={`Actions on @${a.login}`} items={[{ label: 'Remove', danger: true, onSelect: () => act(() => api.adminRemoveAllowlist(a.id), 'The login could not be removed') }]} end />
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
          <p className="muted">A sign-up link lets people outside the organization of the group on GitHub sign in, without adding each login above. It works for 14 days.</p>
          <form className="row wrap" onSubmit={(e) => e.preventDefault()}>
            <label className="row" style={{ flex: '0 1 auto' }}>
              <span>People who can sign up with this link</span>
              <input className="field" type="number" min={1} max={50} style={{ flex: '0 0 72px' }} value={inviteUses} onChange={(e) => setInviteUses(Number(e.target.value) || 1)} />
            </label>
            <Action type="submit" run={makeInvite} failed="The link could not be created">
              Create link
            </Action>
          </form>
          {lastInviteUrl && (
            <form className="row" onSubmit={(e) => e.preventDefault()}>
              <input className="field mono" readOnly value={lastInviteUrl} aria-label="Invite link" />
              <Action run={() => copyText(lastInviteUrl).then(() => 'Copied')} failed="The link could not be copied">
                Copy
              </Action>
            </form>
          )}
          {invites.length > 0 && (
            <div className="table">
              <table>
                <tbody>
                  {invites.map((i) => (
                    <tr key={i.id}>
                      <td className="mono">{i.token.slice(0, 10)}…</td>
                      <td className="muted uses">
                        {i.revoked ? 'Revoked' : `${i.usedCount} of ${i.maxUses} used`}
                      </td>
                      <td className="act">
                        {!i.revoked && (
                          <Dropdown
                            label={`Actions on ${i.token.slice(0, 10)}…`}
                            items={[{ label: 'Revoke', danger: true, onSelect: () => act(() => api.adminRevokeInvite(i.id), 'The link could not be revoked') }]}
                            end
                          />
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
      </div>
    </Shell>
  );
}
