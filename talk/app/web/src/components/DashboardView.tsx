import { useEffect, useState, type FormEvent } from 'react';
import { api, copyText, type AppConfig, type PendingInvite, type Project, type User } from '../api.ts';
import { getOfflineProjectIds, offlineUnavailable, removeProjectOffline, saveProjectOffline } from '../offline.ts';
import { Shell, type Section } from './Shell.tsx';
import { ago, Dialog, Menu, Segmented, Toast, useMenu } from './ui.tsx';

type Props = {
  user: User;
  config: AppConfig;
  section: Exclude<Section, 'admin'>;
  onGo: (section: Section) => void;
  onOpenProject: (id: string) => void;
  onLogout: () => void;
};

type Token = { id: string; name: string; revoked: boolean; createdAt: number; lastUsedAt?: number };

const ROLE_NAMES = { owner: 'an owner', editor: 'an editor', viewer: 'a viewer' } as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024 * 1024) return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function DashboardView({ user, config, section, onGo, onOpenProject, onLogout }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [warnBytes, setWarnBytes] = useState(2 * 1024 * 1024 * 1024);
  const [offlineIds, setOfflineIds] = useState<Set<string>>(() => getOfflineProjectIds());
  const [savingOffline, setSavingOffline] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<'talk' | 'poster'>('talk');
  const [newTemplate, setNewTemplate] = useState<'blank' | 'demo'>('blank');
  const [creating, setCreating] = useState(false);
  const [showCli, setShowCli] = useState(false);
  const [cliTokens, setCliTokens] = useState<Token[]>([]);
  const [cliName, setCliName] = useState('');
  const [cliError, setCliError] = useState('');
  const [createdToken, setCreatedToken] = useState('');
  const [menuFor, setMenuFor] = useState<Project | null>(null);
  const tileMenu = useMenu();

  const load = async () => {
    setError('');
    try {
      const data = await api.dashboard();
      setProjects(data.projects);
      setInvites(data.pendingInvites);
      setCurrentThemeVersion(data.currentThemeVersion);
      setWarnBytes(data.projectWarnBytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The talks could not be loaded');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const { project } = await api.createProject({ title: newTitle.trim() || 'Your Title', kind: newKind, template: newTemplate });
      setShowNew(false);
      setNewTitle('');
      onOpenProject(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The talk could not be created');
    } finally {
      setCreating(false);
    }
  };

  const respond = async (projectId: string, action: 'accept' | 'decline') => {
    try {
      await api.respondInvite(projectId, action);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The invitation could not be answered');
    }
  };

  const duplicate = async (p: Project) => {
    try {
      await api.duplicateProject(p.id, `${p.title} (Copy)`);
      await load();
      setNote(`Duplicated ${p.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The talk could not be duplicated');
    }
  };

  const remove = async (p: Project) => {
    if (!window.confirm(`Delete “${p.title}” and all its files?`)) return;
    try {
      await api.deleteProject(p.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The talk could not be deleted');
    }
  };

  const toggleOffline = async (p: Project) => {
    setSavingOffline(p.id);
    setError('');
    try {
      const kept = offlineIds.has(p.id);
      const answer = kept ? await removeProjectOffline(p.id) : await saveProjectOffline(p.id, config);
      if (!answer.ok) setError(answer.error ?? 'The talk could not be kept offline');
      else setNote(kept ? `${p.title} is no longer kept offline` : `${p.title} is kept offline`);
    } finally {
      setOfflineIds(getOfflineProjectIds());
      setSavingOffline(null);
    }
  };

  const loadTokens = async () => {
    const { tokens } = await api.listCliTokens();
    setCliTokens(tokens);
  };

  const openCli = async () => {
    setShowCli(true);
    setCreatedToken('');
    setCliError('');
    try {
      await loadTokens();
    } catch (err) {
      setCliError(err instanceof Error ? err.message : 'The tokens could not be loaded');
    }
  };

  const createToken = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.createCliToken(cliName.trim() || 'Laptop');
      setCreatedToken(res.token);
      setCliName('');
      await loadTokens();
    } catch (err) {
      setCliError(err instanceof Error ? err.message : 'The token could not be created');
    }
  };

  const revokeToken = async (id: string) => {
    setCliError('');
    try {
      await api.revokeCliToken(id);
      await loadTokens();
    } catch (err) {
      setCliError(err instanceof Error ? err.message : 'The token could not be revoked');
    }
  };

  const mine = projects.filter((p) => p.ownerId === user.id);
  const shared = projects.filter((p) => p.ownerId !== user.id);
  const shown = section === 'mine' ? mine : section === 'shared' ? shared : projects;
  const sorted = [...shown].sort((a, b) => b.updatedAt - a.updatedAt);

  const notes = (p: Project) =>
    [
      offlineIds.has(p.id) && 'Kept offline',
      currentThemeVersion && p.themeVersion !== currentThemeVersion && p.role !== 'viewer' && 'Theme update',
      p.sizeBytes >= warnBytes && formatBytes(p.sizeBytes),
      p.role === 'viewer' && 'View only',
    ].filter(Boolean) as string[];

  const tileItems = (p: Project) => [
    { label: 'Open', onSelect: () => onOpenProject(p.id) },
    { label: 'Present', onSelect: () => void window.open(`/p/${encodeURIComponent(p.id)}/index.html`, '_blank', 'noopener') },
    null,
    ...(offlineIds.has(p.id) || !offlineUnavailable(config)
      ? [{ label: savingOffline === p.id ? 'Saving…' : 'Keep offline', checked: offlineIds.has(p.id), disabled: savingOffline !== null, onSelect: () => void toggleOffline(p) }]
      : []),
    { label: 'Duplicate', onSelect: () => void duplicate(p) },
    ...(p.role === 'owner' || p.role === 'admin' ? [null, { label: 'Delete…', onSelect: () => void remove(p) }] : []),
  ];

  return (
    <Shell
      user={user}
      section={section}
      counts={{ all: projects.length, mine: mine.length, shared: shared.length }}
      onGo={onGo}
      onLogout={onLogout}
      onTokens={() => void openCli()}
      tools={
        <button type="button" className="btn primary" onClick={() => setShowNew(true)}>
          New talk
        </button>
      }
    >
      {invites.length > 0 && (
        <section className="invites" aria-label="Invitations">
          {invites.map((inv) => (
            <div className="invite" key={inv.projectId}>
              <p>
                {inv.invitedBy} shared <strong>{inv.title}</strong> with you as {ROLE_NAMES[inv.role]}.
              </p>
              <div className="row">
                <button type="button" className="btn" onClick={() => void respond(inv.projectId, 'decline')}>
                  Decline
                </button>
                <button type="button" className="btn primary" onClick={() => void respond(inv.projectId, 'accept')}>
                  Accept
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {!loading && sorted.length === 0 && (
        <div className="empty">
          <p>{section === 'shared' ? 'No talk is shared with you yet.' : 'You have no talks yet.'}</p>
          {section !== 'shared' && (
            <button type="button" className="btn primary" onClick={() => setShowNew(true)}>
              New talk
            </button>
          )}
        </div>
      )}

      {sorted.length > 0 && (
        <div className="grid">
          {sorted.map((p) => {
            const extra = notes(p);
            return (
              <article className="tile" key={p.id}>
                <button type="button" className={`thumb${p.kind === 'poster' ? ' poster' : ''}`} onClick={() => onOpenProject(p.id)} aria-label={`Open ${p.title}`}>
                  <strong>{p.title}</strong>
                </button>
                <div className="cap">
                  <span className="title" title={p.title}>
                    {p.title}
                  </span>
                  <button
                    type="button"
                    className="more"
                    aria-label={`Actions on ${p.title}`}
                    aria-haspopup="menu"
                    aria-expanded="false"
                    onClick={(e) => {
                      setMenuFor(p);
                      tileMenu.toggle(e.currentTarget);
                    }}
                  >
                    ⋯
                  </button>
                  <span className="meta">
                    Edited {ago(p.updatedAt)}
                    {extra.length > 0 && <span className="note">, {extra.join(', ').toLowerCase()}</span>}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {tileMenu.anchor && menuFor && <Menu anchor={tileMenu.anchor} label={`Actions on ${menuFor.title}`} onClose={tileMenu.close} items={tileItems(menuFor)} />}

      {showNew && (
        <Dialog title="New talk" onClose={() => setShowNew(false)} onSubmit={create}>
          <input className="field" name="title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Your Title" aria-label="Title" />
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Segmented label="Start from" value={newTemplate} options={[['blank', 'Blank'], ['demo', 'Template']]} onChange={setNewTemplate} />
            <Segmented label="Kind" value={newKind} options={[['talk', 'Talk'], ['poster', 'Poster']]} onChange={setNewKind} />
          </div>
          <div className="end">
            <button type="button" className="btn" onClick={() => setShowNew(false)}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={creating}>
              Create
            </button>
          </div>
        </Dialog>
      )}

      {showCli && (
        <Dialog title="CLI tokens" onClose={() => setShowCli(false)} onSubmit={createToken}>
          <p className="muted">
            A token signs in the <code className="mono">slides</code> command on a laptop, with <code className="mono">slides login</code>.
          </p>
          <div className="row">
            <input className="field" value={cliName} onChange={(e) => setCliName(e.target.value)} placeholder="Laptop" aria-label="Token name" />
            <button type="submit" className="btn">
              Create
            </button>
          </div>
          {createdToken && (
            <div className="stack">
              <p className="muted">Copy the token now. It is not shown again.</p>
              <div className="row">
                <input className="field mono" readOnly value={createdToken} aria-label="New token" />
                <button type="button" className="btn" onClick={() => void copyText(createdToken).catch((err: Error) => setCliError(err.message))}>
                  Copy
                </button>
              </div>
            </div>
          )}
          {cliError && <p className="error">{cliError}</p>}
          {cliTokens.length > 0 && (
            <div className="list">
              {cliTokens.map((t) => (
                <div key={t.id}>
                  <span className="grow">{t.name}</span>
                  <span className="muted">{t.revoked ? 'Revoked' : t.lastUsedAt ? `Used ${ago(t.lastUsedAt)}` : 'Never used'}</span>
                  {!t.revoked && (
                    <button type="button" className="btn plain danger" onClick={() => void revokeToken(t.id)}>
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="end">
            <button type="button" className="btn" onClick={() => setShowCli(false)}>
              Done
            </button>
          </div>
        </Dialog>
      )}

      {error ? <Toast text={error} error onDone={() => setError('')} /> : note ? <Toast text={note} onDone={() => setNote('')} /> : null}
    </Shell>
  );
}
