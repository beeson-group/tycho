import { useEffect, useState } from 'react';
import { api, copyText, type Member } from '../api.ts';
import { Action, Dialog, failure, Segmented } from './ui.tsx';

type Props = {
  projectId: string;
  canManage: boolean;
  onShowLink?: () => Promise<void>;
  onError: (text: string) => void;
  onClose: () => void;
};

export function ShareDialog({ projectId, canManage, onShowLink, onError, onClose }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [showLinkUrl, setShowLinkUrl] = useState<string | null>(null);
  const [inviteLogin, setInviteLogin] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');

  const loadMembers = async () => setMembers((await api.listMembers(projectId)).members);

  useEffect(() => {
    loadMembers().catch((err) => onError(failure(err, 'Could not load members')));
    if (canManage) api.getProject(projectId).then((res) => setShowLinkUrl(res.showLinkUrl), (err) => onError(failure(err, 'Could not open project')));
  }, [projectId]);

  const pending = members.some((m) => m.status === 'pending');
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => void loadMembers().catch(() => {}), 3000);
    return () => window.clearInterval(timer);
  }, [pending, projectId]);

  const inviteMember = async () => {
    const login = inviteLogin.trim();
    if (!login) throw new Error('Type a GitHub username first');
    await api.shareProject(projectId, login, inviteRole);
    setInviteLogin('');
    await loadMembers();
    return `Invited @${login}`;
  };

  const revoke = async (m: Member) => {
    if (!window.confirm(`Remove ${m.name || m.login} from this talk?`)) return null;
    await api.revokeMember(projectId, m.userId);
    await loadMembers();
    return null;
  };

  const toggleShowLink = async (enabled: boolean, rotate = false) => {
    setShowLinkUrl((await api.setShowLink(projectId, enabled, rotate)).url);
    await onShowLink?.();
    return rotate ? 'Replaced, the old link stops working' : enabled ? 'On' : 'Off';
  };

  return (
    <Dialog title="Share" onClose={onClose}>
      {canManage && (
        <form className="row wrap" onSubmit={(e) => e.preventDefault()}>
          <input className="field" value={inviteLogin} onChange={(e) => setInviteLogin(e.target.value)} placeholder="GitHub username" aria-label="GitHub username" />
          <Segmented label="Role" value={inviteRole} options={[['editor', 'Editor'], ['viewer', 'Viewer']]} onChange={setInviteRole} />
          <Action type="submit" className="btn primary" run={inviteMember} failed="The invitation could not be sent">
            Invite
          </Action>
        </form>
      )}
      <div className="list">
        {members.map((m) => (
          <div key={m.userId}>
            <span className="grow">
              {m.name} <span className="muted">@{m.login}</span>
            </span>
            <span className="muted">{m.status === 'pending' ? 'Invited' : m.role[0]!.toUpperCase() + m.role.slice(1)}</span>
            {canManage && m.role !== 'owner' && (
              <Action className="btn plain danger" run={() => revoke(m)} failed="The person could not be removed">
                Remove
              </Action>
            )}
          </div>
        ))}
      </div>
      {canManage && (
        <>
          <div className="row">
            <div className="stack" style={{ flex: 1, gap: 2 }}>
              <h4 style={{ margin: 0 }}>Show link</h4>
              <span className="muted">Anyone with the link can watch the talk, without signing in.</span>
            </div>
            <Action run={() => toggleShowLink(!showLinkUrl)} failed="The show link could not be changed">
              {showLinkUrl ? 'Turn off' : 'Turn on'}
            </Action>
          </div>
          {showLinkUrl && (
            <div className="row wrap">
              <input className="field mono" readOnly value={showLinkUrl} aria-label="Show link" />
              <Action run={() => copyText(showLinkUrl).then(() => 'Copied')} failed="The link could not be copied">
                Copy
              </Action>
              <Action className="btn plain" title="Replace the link, so the old one stops working" run={() => toggleShowLink(true, true)} failed="The link could not be replaced">
                Replace
              </Action>
            </div>
          )}
        </>
      )}
      <div className="end">
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
