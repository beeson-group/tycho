import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, type PendingInvite, type PreloadedProject, type Project, type ProjectLaunch, type User } from '../api.ts';
import { Shell, type Section } from './Shell.tsx';
import { Action, ago, Dialog, failure, Menu, Segmented, Toast, useMenu } from './ui.tsx';

type Props = {
  user: User;
  section: Exclude<Section, 'admin'>;
  first: typeof api.dashboard;
  onGo: (section: Section) => void;
  onOpenProject: (id: string, preloaded?: PreloadedProject) => void;
  onLogout: () => void;
};

const ROLE_NAMES = { owner: 'an owner', editor: 'an editor', viewer: 'a viewer' } as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024 * 1024) return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function DashboardView({ user, section, first, onGo, onOpenProject, onLogout }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [launches, setLaunches] = useState<Record<string, { launch: ProjectLaunch; issuedAt: number }>>({});
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [warnBytes, setWarnBytes] = useState(2 * 1024 * 1024 * 1024);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tileNotes, setTileNotes] = useState<Record<string, { text: string; error?: boolean; busy?: boolean }>>({});
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<'talk' | 'poster'>('talk');
  const [newTemplate, setNewTemplate] = useState<'blank' | 'demo'>('blank');
  const [menuFor, setMenuFor] = useState<Project | null>(null);
  const tileMenu = useMenu();

  const load = async (ask = api.dashboard) => {
    try {
      const data = await ask();
      const issuedAt = Date.now();
      setProjects(data.projects);
      setLaunches(Object.fromEntries(Object.entries(data.launches ?? {}).map(([id, launch]) => [id, { launch, issuedAt }])));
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
    void load(first);
  }, []);

  const create = async () => {
    const { project } = await api.createProject({ title: newTitle.trim() || 'Your Title', kind: newKind, template: newTemplate });
    setShowNew(false);
    setNewTitle('');
    onOpenProject(project.id);
    return 'Created, opening it';
  };

  const respond = async (projectId: string, action: 'accept' | 'decline') => {
    await api.respondInvite(projectId, action);
    await load();
    return null;
  };

  const onTile = async (p: Project, doing: string, run: () => Promise<string>, failed: string) => {
    setTileNotes((n) => ({ ...n, [p.id]: { text: doing, busy: true } }));
    let note: { text: string; error?: boolean };
    try {
      note = { text: await run() };
    } catch (err) {
      note = { text: failure(err, failed), error: true };
    }
    setTileNotes((n) => ({ ...n, [p.id]: note }));
    if (!note.error)
      window.setTimeout(
        () =>
          setTileNotes((n) => {
            const { [p.id]: _, ...rest } = n;
            return rest;
          }),
        4000,
      );
  };

  const duplicate = (p: Project) =>
    onTile(
      p,
      'Duplicating…',
      async () => {
        await api.duplicateProject(p.id, `${p.title} (Copy)`);
        await load();
        return `Duplicated as ${p.title} (Copy)`;
      },
      'The talk could not be duplicated',
    );

  const remove = (p: Project) => {
    if (!window.confirm(`Delete “${p.title}” and all its files?`)) return;
    return onTile(
      p,
      'Deleting…',
      async () => {
        await api.deleteProject(p.id);
        await load();
        return 'Deleted';
      },
      'The talk could not be deleted',
    );
  };

  const yours = projects.filter((p) => p.ownerId === user.id);
  const openProject = (p: Project) => {
    const entry = launches[p.id];
    onOpenProject(p.id, entry ? { project: p, ...entry.launch, issuedAt: entry.issuedAt } : undefined);
  };
  const shared = projects.filter((p) => p.ownerId !== user.id);
  const shown = section === 'yours' ? yours : section === 'shared' ? shared : projects;
  const sorted = [...shown].sort((a, b) => b.updatedAt - a.updatedAt);

  const notes = (p: Project) =>
    [
      currentThemeVersion && p.themeVersion !== currentThemeVersion && p.role !== 'viewer' && 'Theme update',
      p.sizeBytes >= warnBytes && formatBytes(p.sizeBytes),
      p.role === 'viewer' && 'View only',
    ].filter(Boolean) as string[];

  const tileItems = (p: Project) => [
    { label: 'Open', onSelect: () => openProject(p) },
    { label: 'Present', onSelect: () => void window.open(`/p/${encodeURIComponent(p.id)}/index.html`, '_blank', 'noopener') },
    null,
    { label: 'Duplicate', onSelect: () => void duplicate(p) },
    ...(p.role === 'owner' ? [null, { label: 'Delete…', onSelect: () => void remove(p) }] : []),
  ];

  return (
    <Shell
      user={user}
      section={section}
      counts={{ all: projects.length, yours: yours.length, shared: shared.length }}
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
                <Action run={() => respond(inv.projectId, 'decline')} failed="The invitation could not be declined">
                  Decline
                </Action>
                <Action className="btn primary" run={() => respond(inv.projectId, 'accept')} failed="The invitation could not be accepted">
                  Accept
                </Action>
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
            const tile = tileNotes[p.id];
            return (
              <article className="tile" key={p.id}>
                <Thumb project={p} onOpen={() => openProject(p)} />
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
                  {tile ? (
                    <span className={`meta result${tile.error ? ' error' : ''}${tile.busy ? ' busy' : ''}`} role={tile.error ? 'alert' : 'status'}>
                      {tile.text}
                    </span>
                  ) : (
                    <span className="meta">
                      Edited {ago(p.updatedAt)}
                      {extra.length > 0 && <span className="note">, {extra.join(', ').toLowerCase()}</span>}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {tileMenu.anchor && menuFor && <Menu anchor={tileMenu.anchor} label={`Actions on ${menuFor.title}`} onClose={tileMenu.close} items={tileItems(menuFor)} />}

      {showNew && (
        <Dialog title="New talk" onClose={() => setShowNew(false)} onSubmit={(e) => e.preventDefault()}>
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
            <Action type="submit" className="btn primary" run={create} failed="The talk could not be created">
              Create
            </Action>
          </div>
        </Dialog>
      )}

      {error && <Toast text={error} error onDone={() => setError('')} />}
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
    }, attempt < 20 ? Math.min(3000, 250 * 2 ** attempt) : 30000);
    return () => window.clearTimeout(timer);
  }, [waiting, attempt]);
  const at = attempt === 0 && p.thumbRev ? p.thumbRev : `${p.updatedAt}.${attempt}`;
  const mode = useSyncExternalStore(onScheme, () => LIGHT.matches) ? 'light' : 'dark';
  return (
    <button type="button" className={`thumb${p.kind === 'poster' ? ' poster' : ''}${shown ? ' drawn' : ''}`} onClick={onOpen} aria-label={`Open ${p.title}`}>
      <img
        src={`/api/projects/${encodeURIComponent(p.id)}/thumb?mode=${mode}&at=${at}`}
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
