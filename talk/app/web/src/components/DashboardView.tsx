import { useEffect, useRef, useState } from 'react';
import { inkOf, toneOf } from '../../../../src/session/protocol.ts';
import { api, copyText, type DeletedProject, type PendingInvite, type PreloadedProject, type Project, type ProjectLaunch } from '../api.ts';
import { cacheTalk, desktop, type Desktop } from '../desktop.ts';
import { LABELS } from '../desktop-labels.ts';
import { DeviceMark } from './DeviceMark.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { Shell, type Account, type Section } from './Shell.tsx';
import { Action, ago, Avatar, Dialog, Dropdown, failure, Icon, type MenuEntry, Picture, Segmented, Toast, useLatest } from './ui.tsx';

export type OpenTalk = { preloaded?: PreloadedProject; updateTheme?: boolean };

type Props = {
  account: Account;
  first: typeof api.dashboard;
  onGo: (section: Section) => void;
  onOpenProject: (id: string, talk?: OpenTalk) => void;
};

type Start = 'blank' | 'demo' | 'poster';
type Shown = { kind: 'share' | 'cover' | 'rename'; project: Project };
type Note = { id: number; text: string; error?: boolean; undo?: string };

const isNewer = (p: Project) => p.mark === 'update';

export function DashboardView({ account, first, onGo, onOpenProject }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [launches, setLaunches] = useState<Record<string, { launch: ProjectLaunch; issuedAt: number }>>({});
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [deleted, setDeleted] = useState<DeletedProject[]>([]);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [loading, setLoading] = useState(true);
  const [arriving, setArriving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [duplicating, setDuplicating] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const notes = useRef(0);
  const asks = useRef(0);

  const say = (text: string, more: Partial<Note> = {}) => setNote({ id: ++notes.current, text, ...more });
  const fail = (text: string) => say(text, { error: true });

  const load = async (ask = api.dashboard) => {
    const asked = ++asks.current;
    try {
      const data = await ask();
      if (asked !== asks.current) return;
      const issuedAt = Date.now();
      setProjects(data.projects);
      setLaunches(Object.fromEntries(Object.entries(data.launches ?? {}).map(([id, launch]) => [id, { launch, issuedAt }])));
      setInvites(data.pendingInvites);
      setDeleted(data.deleted);
      setCurrentThemeVersion(data.currentThemeVersion);
      setArriving(data.arriving === true);
      if (desktop) cacheTalk(desktop, data.projects.filter((p) => !isNewer(p)));
    } catch (err) {
      fail(failure(err, 'The talks could not be loaded'));
    } finally {
      setLoading(false);
    }
  };

  const reload = useLatest(load);
  useEffect(() => {
    void load(first);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    const quiet = desktop?.onCommand(({ name }) => {
      if (name === 'home') void reload.current();
      if (name === 'signInFailed') fail(LABELS.signInFailed);
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      quiet?.();
    };
  }, []);

  const attempt = async (run: () => Promise<unknown>, failed: string) => {
    try {
      await run();
      return true;
    } catch (err) {
      fail(failure(err, failed));
      return false;
    }
  };

  const respond = async (projectId: string, action: 'accept' | 'decline') => {
    await api.respondInvite(projectId, action);
    await load();
    return null;
  };

  const rename = async (p: Project, title: string) => {
    setShown(null);
    if (!title || title === p.title) return;
    setProjects((all) => all.map((q) => (q.id === p.id ? { ...q, title } : q)));
    await attempt(() => api.updateProject(p.id, { title }), 'The talk could not be renamed');
    await load();
  };

  const duplicate = async (p: Project) => {
    if (duplicating) return;
    setDuplicating(p.id);
    if (await attempt(() => api.duplicateProject(p.id, `${p.title} (Copy)`), 'The talk could not be duplicated')) await load();
    setDuplicating(null);
  };

  const remove = async (p: Project) => {
    if (!(await attempt(() => api.deleteProject(p.id), 'The talk could not be deleted'))) return;
    setProjects((all) => all.filter((q) => q.id !== p.id));
    setDeleted((all) => [{ id: p.id, title: p.title, deletedAt: Date.now() }, ...all]);
    say(`${p.title} deleted`, { undo: p.id });
  };

  const restored = async () => {
    setNote(null);
    await load();
  };

  const undo = async (id: string) => {
    if (await attempt(() => api.restoreProject(id), 'The talk could not be restored')) await restored();
  };

  const openProject = (p: Project, updateTheme = false) => {
    if (isNewer(p)) return;
    const entry = launches[p.id];
    onOpenProject(p.id, { preloaded: entry && { project: p, ...entry.launch, issuedAt: entry.issuedAt }, updateTheme });
  };

  const menuItems = (p: Project): MenuEntry[] => [
    ...(p.role === 'viewer' || isNewer(p)
      ? []
      : [
          { label: 'Rename', onSelect: () => setShown({ kind: 'rename', project: p }) },
          { label: 'Set Cover…', onSelect: () => setShown({ kind: 'cover', project: p }) },
        ]),
    ...(desktop ? [] : [{ label: 'Share', onSelect: () => setShown({ kind: 'share', project: p }) }]),
    { label: 'Duplicate', onSelect: () => void duplicate(p) },
    ...(desktop && p.folder ? folderItems(desktop, p, p.folder) : []),
    ...(p.role === 'owner' ? [{ label: 'Delete', danger: true, onSelect: () => void remove(p) }] : []),
  ];

  const folderItems = (on: Desktop, p: Project, folder: string): MenuEntry[] => [
    null,
    { label: LABELS.showInFinder, onSelect: () => void attempt(() => on.showInFinder(folder), 'The folder could not be shown') },
    { label: LABELS.copyPath, onSelect: () => void attempt(() => copyText(folder), 'The path could not be copied') },
    { label: LABELS.moveTo, onSelect: () => void attempt(() => move(on, p, folder), 'The talk could not be moved') },
  ];

  const move = async (on: Desktop, p: Project, folder: string) => {
    const to = await on.chooseFolder(folder);
    if (!to) return;
    await api.moveProject(p.id, to);
    await load();
  };

  const signIn = () => {
    setNote(null);
    account.onSignIn();
  };

  const newTalk = (
    <button type="button" className="btn primary" onClick={() => setShowNew(true)}>
      New Talk
    </button>
  );

  return (
    <Shell account={{ ...account, onSignIn: signIn }} deleted={deleted} onRestored={restored} onGo={onGo} tools={newTalk}>
      {invites.length > 0 && (
        <section className="invites" aria-label="Invitations">
          {invites.map((inv) => (
            <div className="invite" key={inv.projectId}>
              <Avatar name={inv.invitedBy} url={inv.inviterAvatarUrl} />
              {inv.role === 'viewer' ? (
                <p>
                  {inv.invitedBy} shared <strong>{inv.title}</strong> with you as a viewer.
                </p>
              ) : (
                <p>
                  {inv.invitedBy} invited you to edit <strong>{inv.title}</strong>
                </p>
              )}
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

      {!loading && !arriving && projects.length === 0 && (
        <div className="empty">
          <p>You have no talks yet.</p>
          {newTalk}
        </div>
      )}

      {projects.length > 0 && (
        <div className="grid">
          {[...projects]
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((p) => (
              <article className="tile" key={p.id}>
                <button type="button" className="thumb" onClick={() => openProject(p)} aria-label={`Open ${p.title}`} aria-disabled={isNewer(p) || undefined}>
                  <Picture src={`/api/projects/${encodeURIComponent(p.id)}/thumb`} at={p.thumbRev ?? String(p.updatedAt)} />
                </button>
                <div className="people">
                  {p.present.map((person, i) => (
                    <Avatar key={i} name={person.name} url={person.avatarUrl} tone={toneOf(person.color)} ink={inkOf(person.color)} />
                  ))}
                </div>
                <div className="cap">
                  <div className="name">
                    <span className="title">{p.title}</span>
                    {p.ownerId !== account.user.id ? p.owner.name && <Avatar name={p.owner.name} url={p.owner.avatarUrl} /> : p.shared && <Icon name="people" label="Shared" />}
                    {p.role === 'viewer' && <Icon name="eye" label="View only" />}
                    {currentThemeVersion && p.themeVersion !== currentThemeVersion && p.role !== 'viewer' && !isNewer(p) && (
                      <button type="button" className="update" aria-label="Update Theme" onClick={() => openProject(p, true)}>
                        <Icon name="update" />
                      </button>
                    )}
                  </div>
                  {shown?.kind === 'rename' && shown.project.id === p.id && <NameField name={p.title} onDone={(title) => void rename(p, title)} />}
                  <div className="meta">
                    {desktop && <DeviceMark mark={p.mark} onClick={() => openProject(p)} />}
                    {duplicating === p.id ? (
                      <span className="result busy" role="status">
                        Duplicating…
                      </span>
                    ) : (
                      ago(p.updatedAt)
                    )}
                  </div>
                </div>
                <Dropdown label={`Actions on ${p.title}`} items={menuItems(p)} />
              </article>
            ))}
        </div>
      )}

      {shown?.kind === 'share' && (
        <ShareDialog
          projectId={shown.project.id}
          title={shown.project.title}
          canManage={shown.project.role === 'owner'}
          onError={(text) => (text ? fail(text) : setNote((last) => (last?.error ? null : last)))}
          onClose={() => {
            setShown(null);
            void load();
          }}
        />
      )}

      {shown?.kind === 'cover' && <CoverDialog project={shown.project} onSet={() => void load()} onError={fail} onClose={() => setShown(null)} />}

      {showNew && <NewTalkDialog onCreated={(id) => { setShowNew(false); onOpenProject(id); }} onClose={() => setShowNew(false)} />}

      {note && <Toast key={note.id} text={note.text} error={note.error} undo={note.undo ? () => void undo(note.undo!) : undefined} onDone={() => setNote(null)} />}
    </Shell>
  );
}

function NameField({ name, onDone }: { name: string; onDone: (name: string) => void }) {
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const closed = useRef(false);
  useEffect(() => input.current?.select(), []);
  const done = (next: string) => {
    if (closed.current) return;
    closed.current = true;
    onDone(next.trim());
  };
  return (
    <input
      ref={input}
      className="field"
      value={value}
      aria-label="Name"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => done(value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') done(value);
        if (e.key === 'Escape') done(name);
      }}
    />
  );
}

function CoverDialog({ project, onSet, onError, onClose }: { project: Project; onSet: () => void; onError: (text: string) => void; onClose: () => void }) {
  const [slides, setSlides] = useState<{ count: number; cover: number; thumbRev: string | null }>({ count: 0, cover: 0, thumbRev: null });
  useEffect(() => {
    api.slides(project.id).then(setSlides, (err) => onError(failure(err, 'The slides could not be loaded')));
  }, [project.id]);
  const set = async (slide: number) => {
    onClose();
    try {
      await api.setCover(project.id, slide);
      onSet();
    } catch (err) {
      onError(failure(err, 'The cover could not be set'));
    }
  };
  return (
    <Dialog title={`Cover of ${project.title}`} size="covers-dialog" onClose={onClose}>
      <div className="covers">
        {Array.from({ length: slides.count }, (_, i) => i + 1).map((slide) => (
          <button key={slide} type="button" aria-pressed={slide === slides.cover} onClick={() => void set(slide)}>
            <span className="slide">
              <Picture src={`/api/projects/${encodeURIComponent(project.id)}/thumb?slide=${slide}`} at={slides.thumbRev ?? ''} />
            </span>
            {slide}
          </button>
        ))}
      </div>
    </Dialog>
  );
}

function NewTalkDialog({ onCreated, onClose }: { onCreated: (id: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [start, setStart] = useState<Start>('blank');
  const create = async () => {
    const { project } = await api.createProject({ title, kind: start === 'poster' ? 'poster' : 'talk', template: start === 'demo' ? 'demo' : 'blank' });
    onCreated(project.id);
    return null;
  };
  return (
    <Dialog title="New Talk" onClose={onClose} onSubmit={(e) => e.preventDefault()}>
      <input className="field" name="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name" aria-label="Name" />
      <Segmented
        label="Start from"
        className="starts"
        value={start}
        options={[
          ['blank', <><span className="slide" />Blank</>],
          ['demo', <><span className="slide"><Picture src="/api/template/thumb" at="" /></span>Template</>],
          ['poster', <><span className="slide"><PosterIcon /></span>Poster</>],
        ]}
        onChange={setStart}
      />
      <div className="end">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <Action type="submit" className="btn primary" run={create} failed="The talk could not be created">
          Create
        </Action>
      </div>
    </Dialog>
  );
}

function PosterIcon() {
  return (
    <svg viewBox="0 0 48 68" aria-hidden="true">
      <rect x="1" y="1" width="46" height="66" rx="2" fill="none" stroke="currentColor" />
      <path d="M6 7h36v15H6zM6 26h16v17H6zM26 26h16v17H26zM6 47h16v14H6zM26 47h16v14H26z" fill="currentColor" opacity="0.35" />
    </svg>
  );
}
