import { useEffect, useRef, useState } from 'react';
import { inInches, LONGEST, PAPERS, paperText, parsePaper, SHORTEST } from '../../../../src/paper.ts';
import { inkOf, toneOf } from '../../../../src/session/protocol.ts';
import { api, copyText, HttpError, type DeletedProject, type PendingInvite, type PreloadedProject, type Project, type ProjectLaunch } from '../api.ts';
import { cacheTalk, desktop, type Desktop, type TalkPart } from '../desktop.ts';
import { LABELS } from '../desktop-labels.ts';
import { CoverDialog, useCovers } from './CoverDialog.tsx';
import { DeviceMark } from './DeviceMark.tsx';
import { GitHubMark, useMarks } from './GitHubMark.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { Shell, type Account, type Section } from './Shell.tsx';
import { Action, ago, Avatar, Dialog, Dropdown, failure, Icon, type MenuEntry, Picture, Segmented, Toast, useLatest } from './ui.tsx';

export type OpenTalk = { preloaded?: PreloadedProject; part?: TalkPart };

type Props = {
  account: Account;
  first: typeof api.dashboard;
  onGo: (section: Section) => void;
  onOpenProject: (id: string, talk?: OpenTalk) => void;
};

type Start = 'blank' | 'demo' | 'poster';
type PosterTemplate = { id: string; name: string; paper?: string };
const POSTERS: PosterTemplate[] = [{ id: 'better', name: 'Better Poster' }, { id: 'manifolds', name: 'Manifolds' }];
type Shown = { kind: 'share' | 'cover' | 'rename'; project: Project };
type Note = { id: number; text: string; error?: boolean; undo?: string };

const isNewer = (p: Project) => p.mark === 'update';

export function DashboardView({ account, first, onGo, onOpenProject }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [launches, setLaunches] = useState<Record<string, { launch: ProjectLaunch; issuedAt: number }>>({});
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [deleted, setDeleted] = useState<DeletedProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [arriving, setArriving] = useState(false);
  const [listed, setListed] = useState<object | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [duplicating, setDuplicating] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [menuOf, setMenuOf] = useState<string | null>(null);
  const notes = useRef(0);
  const asks = useRef(0);

  const choosing = shown?.kind === 'cover';
  const covers = useCovers(choosing ? shown.project.id : menuOf, choosing, (text) => fail(text));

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
      setArriving(data.arriving === true);
      if (!desktop) return;
      setListed(data);
      cacheTalk(desktop, data.projects.filter((p) => !isNewer(p)));
    } catch (err) {
      fail(failure(err, 'The talks could not be loaded'));
    } finally {
      setLoading(false);
    }
  };

  useMarks(listed, setProjects);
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

  const openProject = (p: Project, part?: TalkPart) => {
    if (isNewer(p)) return;
    const entry = launches[p.id];
    onOpenProject(p.id, { preloaded: entry && { project: p, ...entry.launch, issuedAt: entry.issuedAt }, part });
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
                  <Picture src={`/api/projects/${encodeURIComponent(p.id)}/thumb`} at={p.thumbRev ?? String(p.updatedAt)} old={p.thumbOld} />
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
                  </div>
                  {shown?.kind === 'rename' && shown.project.id === p.id && <NameField name={p.title} onDone={(title) => void rename(p, title)} />}
                  <div className="meta">
                    {desktop && p.githubRepo && <GitHubMark saved={p.saved} onOpen={() => openProject(p, 'history')} />}
                    {desktop && p.mark && <DeviceMark mark={p.mark} onClick={() => openProject(p)} />}
                    {duplicating === p.id ? (
                      <span className="result busy" role="status">
                        Duplicating…
                      </span>
                    ) : (
                      ago(p.updatedAt)
                    )}
                  </div>
                </div>
                <Dropdown label={`Actions on ${p.title}`} items={menuItems(p)} onOpen={(open) => p.role !== 'viewer' && setMenuOf((id) => (open ? p.id : id === p.id ? null : id))} />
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

      {choosing && <CoverDialog project={shown.project} {...covers} onSet={() => void load()} onError={fail} onClose={() => setShown(null)} />}

      {showNew && <NewTalkDialog onError={fail} onCreated={(id) => { setShowNew(false); onOpenProject(id); }} onClose={() => setShowNew(false)} />}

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

const sideOf = (text: string, before: number): number => {
  const value = Number(text.replace(',', '.'));
  return text.trim() && Number.isFinite(value) ? Math.round(Math.min(Math.max(value, SHORTEST), LONGEST) * 100) / 100 : before;
};

function PaperSize({ paper, onChange }: { paper: string; onChange: (paper: string) => void }) {
  const [chosen, setCustom] = useState(false);
  const custom = chosen || !PAPERS.some((p) => p.paper === paper);
  const sides = inInches(parsePaper(paper)!);
  const set = (side: Partial<typeof sides>) => onChange(paperText({ ...sides, ...side, unit: 'in' }));
  return (
    <>
      <span>Size</span>
      <Dropdown
        label="Size"
        className="boxed"
        items={[
          ...PAPERS.map((p) => ({ label: p.name, checked: !custom && p.paper === paper, onSelect: () => (setCustom(false), onChange(p.paper)) })),
          { label: 'Custom…', checked: custom, onSelect: () => setCustom(true) },
        ]}
      >
        <span className="value">{custom ? 'Custom…' : PAPERS.find((p) => p.paper === paper)?.name}</span>
      </Dropdown>
      <span className="sides" hidden={!custom}>
        <SideField label="Width" value={sides.width} onChange={(width) => set({ width })} />
        <SideField label="Height" value={sides.height} onChange={(height) => set({ height })} />
      </span>
    </>
  );
}

function SideField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <label>
      {label}
      <input
        className="field"
        inputMode="decimal"
        autoComplete="off"
        value={typed ?? value.toFixed(2)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(sideOf(e.target.value, value));
        }}
        onBlur={() => setTyped(null)}
      />
      in
    </label>
  );
}

function NewTalkDialog({ onCreated, onClose, onError }: { onCreated: (id: string) => void; onClose: () => void; onError: (text: string) => void }) {
  const [title, setTitle] = useState('');
  const [start, setStart] = useState<Start>('blank');
  const [poster, setPoster] = useState(POSTERS[0]);
  const [own, setOwn] = useState<PosterTemplate[]>([]);
  const [paper, setPaper] = useState(PAPERS[0].paper);
  useEffect(() => {
    void api.templates().then(({ templates }) => setOwn(templates), () => {});
  }, []);
  const choose = (p: PosterTemplate) => {
    setPoster(p);
    if (p.paper) setPaper(p.paper);
  };
  const remove = async () => {
    try {
      await api.deleteTemplate(poster.id);
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 404)) return onError('That did not work');
    }
    setOwn(own.filter((p) => p.id !== poster.id));
    setPoster(POSTERS[0]);
  };
  const entry = (p: PosterTemplate) => ({ label: p.name, checked: p.id === poster.id, onSelect: () => choose(p) });
  const create = async () => {
    const { project } = await api.createProject(start === 'poster' ? { title, kind: start, template: poster.id, paper } : { title, template: start });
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
          ['poster', <><span className="slide poster"><Picture src={`/api/template/${poster.id}/thumb`} at="" /></span>Poster</>],
        ]}
        onChange={setStart}
      />
      {start === 'poster' && (
        <div className="paper">
          <Dropdown
            label="Poster"
            className="boxed"
            items={[
              ...POSTERS.map(entry),
              ...(own.length ? [null, ...own.map(entry)] : []),
              ...(own.some((p) => p.id === poster.id) ? [{ label: 'Delete Template', danger: true, onSelect: remove }] : []),
            ]}
          >
            <span className="value">{poster.name}</span>
          </Dropdown>
          <PaperSize paper={paper} onChange={setPaper} />
        </div>
      )}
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
