import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { api, type PendingInvite, type Project, type User } from '../api.ts';
import { Shell, type Section } from './Shell.tsx';
import { ago, Dialog, Menu, Segmented, Toast, useMenu } from './ui.tsx';

type Props = {
  user: User;
  section: Exclude<Section, 'admin'>;
  onGo: (section: Section) => void;
  onOpenProject: (id: string) => void;
  onLogout: () => void;
};

const ROLE_NAMES = { owner: 'an owner', editor: 'an editor', viewer: 'a viewer' } as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024 * 1024) return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function DashboardView({ user, section, onGo, onOpenProject, onLogout }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [warnBytes, setWarnBytes] = useState(2 * 1024 * 1024 * 1024);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<'talk' | 'poster'>('talk');
  const [newTemplate, setNewTemplate] = useState<'blank' | 'demo'>('blank');
  const [creating, setCreating] = useState(false);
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

  const mine = projects.filter((p) => p.ownerId === user.id);
  const shared = projects.filter((p) => p.ownerId !== user.id);
  const shown = section === 'mine' ? mine : section === 'shared' ? shared : projects;
  const sorted = [...shown].sort((a, b) => b.updatedAt - a.updatedAt);

  const notes = (p: Project) =>
    [
      currentThemeVersion && p.themeVersion !== currentThemeVersion && p.role !== 'viewer' && 'Theme update',
      p.sizeBytes >= warnBytes && formatBytes(p.sizeBytes),
      p.role === 'viewer' && 'View only',
    ].filter(Boolean) as string[];

  const tileItems = (p: Project) => [
    { label: 'Open', onSelect: () => onOpenProject(p.id) },
    { label: 'Present', onSelect: () => void window.open(`/p/${encodeURIComponent(p.id)}/index.html`, '_blank', 'noopener') },
    null,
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
                <Thumb project={p} onOpen={() => onOpenProject(p.id)} />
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
          <div className="choices">
            <span className="muted">Start from</span>
            <Segmented label="Start from" value={newTemplate} options={[['blank', 'Blank'], ['demo', 'Template']]} onChange={setNewTemplate} />
            <span className="muted">Kind</span>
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

      {error ? <Toast text={error} error onDone={() => setError('')} /> : note ? <Toast text={note} onDone={() => setNote('')} /> : null}
    </Shell>
  );
}

const LIGHT = matchMedia('(prefers-color-scheme: light)');
const onScheme = (changed: () => void) => {
  LIGHT.addEventListener('change', changed);
  return () => LIGHT.removeEventListener('change', changed);
};

function Thumb({ project: p, onOpen }: { project: Project; onOpen: () => void }) {
  const [shown, setShown] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => {
      setWaiting(false);
      setAttempt((n) => n + 1);
    }, attempt < 20 ? 3000 : 30000);
    return () => window.clearTimeout(timer);
  }, [waiting, attempt]);
  const mode = useSyncExternalStore(onScheme, () => LIGHT.matches) ? 'light' : 'dark';
  return (
    <button type="button" className={`thumb${p.kind === 'poster' ? ' poster' : ''}${shown ? ' drawn' : ''}`} onClick={onOpen} aria-label={`Open ${p.title}`}>
      <img
        src={`/api/projects/${encodeURIComponent(p.id)}/thumb?mode=${mode}&at=${p.updatedAt}.${attempt}`}
        alt=""
        hidden={!shown}
        onLoad={() => setShown(true)}
        onError={() => {
          setShown(false);
          setWaiting(true);
        }}
      />
      {!shown && <strong>{p.title}</strong>}
    </button>
  );
}
