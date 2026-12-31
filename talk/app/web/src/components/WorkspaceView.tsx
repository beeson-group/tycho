import { useEffect, useRef, useState } from 'react';
import { api, copyText, HttpError, type ExportJob, type FileEntry, type GitPullResult, type Member, type PreloadedProject, type Project } from '../api.ts';
import type { Move } from '../../../../src/references.ts';
import { kindOf } from '../../../../src/files/tree.ts';
import { uncovered } from '../tree.ts';
import { Files } from './Files.tsx';
import { FileView, type Draft } from './FileView.tsx';
import { Action, Dialog, failure, HomeLogo, Segmented, Toast } from './ui.tsx';

const listed = (n: string[]) => (n.length < 3 ? n.join(' and ') : `${n.slice(0, -1).join(', ')}, and ${n.at(-1)}`);

const SERVER_FILES = new Set(['project.json', 'tex.js']);

type Props = {
  projectId: string;
  preloaded?: PreloadedProject;
  onBack: () => void;
};

const COPY_ATTEMPTS = 3;

type DrawerKind = null | 'exports';

type Rect = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type FromDeck = { type?: unknown; id?: unknown; op?: unknown; args?: unknown; shown?: unknown; rect?: unknown; main?: unknown; covers?: unknown; ok?: unknown; error?: unknown };

const PHONE = '(max-width: 599.98px)';

const rectOf = (value: unknown): Rect | null => {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  const fields = [r.x, r.y, r.width, r.height];
  return fields.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) ? { x: r.x as number, y: r.y as number, width: r.width as number, height: r.height as number } : null;
};

function usePhone(): boolean {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches);
  useEffect(() => {
    const query = matchMedia(PHONE);
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
}

function slidesEnd(deck: string): number {
  const doc = new DOMParser().parseFromString(deck, 'text/html');
  const sections = doc.querySelectorAll('.reveal .slides > section').length;
  if (!sections) return -1;
  let depth = 0;
  let seen = 0;
  const tags = /<(\/?)section\b[^>]*>/gi;
  for (const m of deck.matchAll(tags)) {
    if (m[1]) {
      depth--;
      if (depth === 0 && ++seen === sections) return m.index + m[0].length;
    } else depth++;
  }
  return -1;
}

function extractSlides(html: string): { index: number; heading: string; html: string }[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const sections = [...doc.querySelectorAll('.reveal .slides > section')];
  return sections.map((sec, i) => ({
    index: i,
    heading: sec.querySelector('h1, h2')?.textContent?.trim() || `Slide ${i + 1}`,
    html: sec.outerHTML,
  }));
}

const FAR_MS = 250;

function far(): string {
  const trips = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((entry) => new URL(entry.name).pathname.startsWith('/api/') && entry.responseStart > 0)
    .map((entry) => entry.responseStart - entry.requestStart);
  return trips.length && Math.min(...trips) >= FAR_MS ? '&far' : '';
}

function directFrameUrl(projectId: string, deckOrigin: string, ticket: string, themeVersion: string): string {
  return `${deckOrigin}/p/${encodeURIComponent(projectId)}/index.html?ticket=${encodeURIComponent(ticket)}&edit&session&tv=${encodeURIComponent(themeVersion)}${far()}`;
}

const EXPORT_STATES = { queued: 'Waiting', running: 'Building' } as const;

function ExportRow({ job, href, onAgain }: { job: ExportJob; href: string; onAgain: () => Promise<null> }) {
  const name = (
    <span className="grow">
      {job.format.toUpperCase()}, {job.mode}
    </span>
  );
  if (job.status === 'failed')
    return (
      <details className="export">
        <summary className="row">
          {name}
          <span className="btn plain danger">Failed…</span>
        </summary>
        <p className="error">{job.error}</p>
      </details>
    );
  return (
    <div className="export">
      <div className="row">
        {name}
        {job.status === 'done' && (
          <a className="btn primary" href={href}>
            Download
          </a>
        )}
        {job.status === 'expired' && (
          <>
            <span className="muted">Expired</span>
            <Action run={onAgain}>Export Again</Action>
          </>
        )}
        {(job.status === 'queued' || job.status === 'running') && <span className="muted">{EXPORT_STATES[job.status]}</span>}
      </div>
      {job.status === 'running' && (
        <div className="progress">
          <div style={{ width: `${Math.round(job.progress)}%` }} />
        </div>
      )}
    </div>
  );
}

const KEEPS_BAR = /^0\.([0-8]\.|9\.0-beta\.[12]\b)/;

export function WorkspaceView({ projectId, preloaded, onBack }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const slidesRequest = useRef(0);
  const initialLaunch = useRef<string | null | undefined>(undefined);
  if (initialLaunch.current === undefined) {
    initialLaunch.current =
      preloaded && preloaded.ticket && Date.now() - preloaded.issuedAt < 45_000
        ? directFrameUrl(projectId, new URL(preloaded.deckOrigin).origin, preloaded.ticket, preloaded.project.themeVersion)
        : null;
  }
  const usedInitial = useRef(false);
  const [deckOrigin, setDeckOrigin] = useState<string | null>(() => (preloaded ? new URL(preloaded.deckOrigin).origin : null));
  const [frameSrc, setFrameSrc] = useState<string | null>(() => initialLaunch.current ?? null);
  const [slidesLoading, setSlidesLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [project, setProject] = useState<Project | null>(() => preloaded?.project ?? null);
  const [upgradeAvailable, setUpgradeAvailable] = useState(false);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [sizeWarning, setSizeWarning] = useState(false);
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [tree, setTree] = useState<{ shown: boolean; rect: Rect | null; main: Rect | null; covers: Rect[] }>({ shown: false, rect: null, main: null, covers: [] });
  const phone = usePhone();
  const [opened, setOpened] = useState<string | null>(null);
  const drafts = useRef(new Map<string, Draft>());
  const renames = useRef<Move[]>([]);
  const [openFolders] = useState(() => new Set<string>());
  const [showShare, setShowShare] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [inviteLogin, setInviteLogin] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [showLinkUrl, setShowLinkUrl] = useState<string | null>(() => preloaded?.showLinkUrl ?? null);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [upgradeHits, setUpgradeHits] = useState<{ rule: string; count: number }[]>([]);
  const [showTransfer, setShowTransfer] = useState(false);
  const [otherProjects, setOtherProjects] = useState<Project[]>([]);
  const [sourceProjectId, setSourceProjectId] = useState('');
  const [sourceSlides, setSourceSlides] = useState<{ index: number; heading: string; html: string }[]>([]);
  const [exportMode, setExportMode] = useState<'dark' | 'light'>('dark');
  const [exportJobs, setExportJobs] = useState<ExportJob[]>([]);
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState('');
  const [frameKey, setFrameKey] = useState(0);
  const [missing, setMissing] = useState(false);
  const [ready, setReady] = useState(false);
  const [waited, setWaited] = useState(false);
  const fromDeck = useRef<(data: FromDeck) => void>(() => {});
  const inserts = useRef({ asked: 0, waiting: new Map<number, { done(): void; fail(e: Error): void }>() });

  const canEdit = project ? project.role === 'owner' || project.role === 'editor' : false;
  const canManage = project ? project.role === 'owner' : false;

  const loadMeta = async () => {
    try {
      const res = await api.getProject(projectId);
      setProject(res.project);
      setUpgradeAvailable(res.upgradeAvailable);
      setCurrentThemeVersion(res.currentThemeVersion);
      setSizeWarning(res.sizeWarning);
      setDeckOrigin(new URL(res.deckOrigin).origin);
      setShowLinkUrl(res.showLinkUrl);
    } catch (err) {
      if (err instanceof HttpError && (err.status === 403 || err.status === 404)) setMissing(true);
      else setError(err instanceof Error ? err.message : 'Could not open project');
    }
  };

  useEffect(() => {
    void loadMeta();
  }, [projectId]);

  useEffect(() => {
    if (!deckOrigin) return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== deckOrigin || !iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      if (ev.data && typeof ev.data === 'object') fromDeck.current(ev.data);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [deckOrigin]);

  const themeVersion = project?.themeVersion ?? null;
  const fallbackTicket = useRef<Promise<{ launchUrl: string; ticket: string }> | null>(null);
  useEffect(() => {
    if (!initialLaunch.current) {
      fallbackTicket.current = api.createProjectTicket(projectId);
      fallbackTicket.current.catch(() => {});
    }
  }, [projectId]);

  useEffect(() => {
    if (!themeVersion || !deckOrigin) return;
    if (frameKey === 0 && !usedInitial.current && initialLaunch.current && preloaded && preloaded.project.themeVersion === themeVersion && new URL(preloaded.deckOrigin).origin === deckOrigin) {
      usedInitial.current = true;
      return;
    }
    let live = true;
    const tv = `&tv=${encodeURIComponent(themeVersion)}${far()}`;
    setFrameSrc(null);
    setReady(false);
    setWaited(false);
    const pending = frameKey === 0 && fallbackTicket.current ? fallbackTicket.current : api.createProjectTicket(projectId);
    fallbackTicket.current = null;
    pending.then(
      ({ launchUrl, ticket }) => {
        if (live) setFrameSrc(ticket ? directFrameUrl(projectId, deckOrigin, ticket, themeVersion) : `${launchUrl}&edit&session${tv}`);
      },
      (err: unknown) => {
        if (!live) return;
        if (deckOrigin === window.location.origin && !(err instanceof HttpError)) setFrameSrc(`/p/${encodeURIComponent(projectId)}/index.html?edit&session${tv}`);
        else setError(err instanceof Error ? err.message : 'The deck could not be opened');
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, themeVersion, frameKey, deckOrigin]);

  const loadFiles = async () => {
    try {
      const res = await api.listFiles(projectId);
      setFiles(res.files);
      setFolders(res.folders);
      setSizeWarning(res.sizeWarning);
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load files');
      return null;
    }
  };

  const openShare = async () => {
    setShowShare(true);
    try {
      const res = await api.listMembers(projectId);
      setMembers(res.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load members');
    }
  };

  const inviteMember = async () => {
    const login = inviteLogin.trim();
    if (!login) throw new Error('Type a GitHub username first');
    await api.shareProject(projectId, login, inviteRole);
    setInviteLogin('');
    const res = await api.listMembers(projectId);
    setMembers(res.members);
    return `Invited @${login}`;
  };


  const pending = showShare && members.some((m) => m.status === 'pending');
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => {
      api.listMembers(projectId).then((res) => setMembers(res.members), () => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [pending, projectId]);

  const revoke = async (m: Member) => {
    if (!window.confirm(`Remove ${m.name || m.login} from this talk?`)) return null;
    await api.revokeMember(projectId, m.userId);
    const res = await api.listMembers(projectId);
    setMembers(res.members);
    return null;
  };

  const toggleShowLink = async (enabled: boolean, rotate = false) => {
    const res = await api.setShowLink(projectId, enabled, rotate);
    setShowLinkUrl(res.url);
    await loadMeta();
    return rotate ? 'Replaced, the old link stops working' : enabled ? 'On' : 'Off';
  };

  const openUpgrade = async () => {
    setShowUpgrade(true);
    try {
      const res = await api.previewUpgrade(projectId);
      setUpgradeHits(res.hits);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not preview theme upgrade');
    }
  };

  const confirmUpgrade = async () => {
    await api.runUpgrade(projectId, currentThemeVersion);
    setShowUpgrade(false);
    setFrameSrc(null);
    await loadMeta();
    setFrameKey((k) => k + 1);
    setStatusNote(`The theme is now ${currentThemeVersion}`);
    return null;
  };

  const loadCopySourceSlides = async (id: string) => {
    const request = ++slidesRequest.current;
    setSourceProjectId(id);
    setSourceSlides([]);
    setSlidesLoading(true);
    try {
      const deck = await api.readFile(id, 'index.html');
      if (request === slidesRequest.current) setSourceSlides(extractSlides(deck.text ?? ''));
    } catch (err) {
      if (request === slidesRequest.current) setError(err instanceof Error ? err.message : 'Could not read the slides of that project');
    } finally {
      if (request === slidesRequest.current) setSlidesLoading(false);
    }
  };

  const openTransfer = async () => {
    setShowTransfer(true);
    try {
      const dash = await api.dashboard();
      const others = dash.projects.filter((p) => p.id !== projectId);
      setOtherProjects(others);
      if (others.length && !sourceProjectId) await loadCopySourceSlides(others[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the talks to import from');
    }
  };

  const copySlideIntoDeck = async (slideHtml: string) => {
    if (!sourceProjectId || !canEdit || slidesLoading || copying) return null;
    setCopying(true);
    try {
      const transferred = await api.transferSlide(projectId, sourceProjectId, slideHtml);
      for (let attempt = 1; ; attempt++) {
        const current = await api.readFile(projectId, 'index.html');
        const deckText = current.text ?? '';
        const insertAt = slidesEnd(deckText);
        if (insertAt < 0) throw new Error('The deck has no slides container to import the slide into');
        const updated = `${deckText.slice(0, insertAt)}\n${transferred.slideHtml}\n${deckText.slice(insertAt)}`;
        try {
          await api.writeFile(projectId, 'index.html', updated, current.version);
          break;
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 412) || attempt >= COPY_ATTEMPTS) throw err;
        }
      }
      const own = transferred.ownFiles;
      if (own) {
        const files = [...own.styles, ...own.scripts];
        const n = own.classes.length > 1;
        const shown = own.classes.length > 5 ? [...own.classes.slice(0, 5), `${own.classes.length - 5} more`] : own.classes;
        setError(`The class${n ? 'es' : ''} ${listed(shown)} of the imported slide ${n ? 'are' : 'is'} styled or displayed by ${listed(files)} of the other talk, which this talk does not load. Copy ${files.length > 1 ? 'these files' : 'this file'} into this talk and link ${files.length > 1 ? 'them' : 'it'} in its head, or the slide is not displayed as there.`);
      }
      return 'Imported at the end of the talk';
    } catch (err) {
      throw err instanceof HttpError && err.status === 412 ? new Error('The deck kept changing while the slide was imported. Try again.') : err;
    } finally {
      setCopying(false);
    }
  };

  useEffect(() => {
    if (drawer !== 'exports') return;
    const hasPending = exportJobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void api.listExports(projectId).then((res) => setExportJobs(res.jobs)).catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [drawer, exportJobs, projectId]);

  const openExports = async () => {
    setDrawer('exports');
    try {
      const res = await api.listExports(projectId);
      setExportJobs(res.jobs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load exports');
    }
  };

  const triggerExport = async (format: 'pdf' | 'pptx' | 'single' | 'zip') => {
    await api.startExport(projectId, format, exportMode);
    const res = await api.listExports(projectId);
    setExportJobs(res.jobs);
    return 'Started, see Recent';
  };

  const exportAgain = async (jobId: string) => {
    try {
      await api.exportAgain(projectId, jobId);
      setExportJobs((await api.listExports(projectId)).jobs);
    } catch (err) {
      setError(failure(err, 'The export could not be started'));
    }
    return null;
  };

  const treeShown = tree.shown && (phone || !!tree.rect);
  useEffect(() => {
    if (treeShown) void loadFiles();
    else setOpened(null);
  }, [treeShown]);
  const openedFile = treeShown && opened ? (files.find((f) => f.path === opened) ?? null) : null;
  useEffect(() => {
    if (ready) toDeck({ type: 'slides:files', open: !!openedFile });
  }, [ready, !!openedFile]);

  const showTree = (shown: boolean) => {
    setTree((t) => ({ ...t, shown }));
    toDeck({ type: 'slides:files', shown });
  };

  const openFromTree = (path: string) => {
    const deck = kindOf(path) === 'deck';
    setOpened(deck ? null : path);
    if (deck && phone) showTree(false);
  };

  const inFrame = (at: Point) => {
    const r = iframeRef.current?.getBoundingClientRect();
    if (!r || at.x < r.left || at.y < r.top || at.x >= r.right || at.y >= r.bottom) return null;
    return { x: at.x - r.left, y: at.y - r.top };
  };
  const hintOnSlide = (path: string, at: Point | null) => toDeck({ type: 'slides:insert-hint', path, at: at && !openedFile ? inFrame(at) : null });
  const insertOnSlide = (path: string, at: Point | null) =>
    new Promise<void>((done, fail) => {
      const point = at && !openedFile ? inFrame(at) : null;
      if (at && !point) return done();
      if (!at) {
        setOpened(null);
        if (phone) showTree(false);
      }
      const id = ++inserts.current.asked;
      inserts.current.waiting.set(id, { done, fail });
      const folder = path.slice(0, path.lastIndexOf('/') + 1);
      const near = files.map((f) => f.path).filter((p) => p.startsWith(folder) && !p.slice(folder.length).includes('/'));
      toDeck({ type: 'slides:insert', id, path, near, at: point });
    }).catch((err: unknown) => {
      if (phone) setError(failure(err, 'That did not work'));
      throw err;
    });

  const appState = () => ({
    type: 'slides:app',
    title: project?.title ?? '',
    shown: [canEdit && 'slides', 'files', 'git', upgradeAvailable && canEdit && 'theme', 'exports'].filter(Boolean),
    sheet: phone,
  });
  const toDeck = (message: object) => {
    if (deckOrigin) iframeRef.current?.contentWindow?.postMessage(message, deckOrigin);
  };
  const tellDeck = () => {
    if (project) toDeck(appState());
  };
  useEffect(() => {
    if (ready) tellDeck();
  }, [ready, project, upgradeAvailable, phone]);

  const COMMANDS: Record<string, () => unknown> = {
    slides: openTransfer,
    git: openUpgrade,
    theme: openUpgrade,
    exports: openExports,
  };
  fromDeck.current = (data) => {
    if (data.type === 'slides:ready') {
      setReady(true);
      tellDeck();
    } else if (data.type === 'slides:back') onBack();
    else if (data.type === 'slides:files' && typeof data.shown === 'boolean') {
      const covers = Array.isArray(data.covers) ? data.covers.map(rectOf).filter((r): r is Rect => !!r) : [];
      setTree({ shown: data.shown, rect: rectOf(data.rect), main: rectOf(data.main), covers });
    } else if (data.type === 'slides:share') void openShare();
    else if (data.type === 'slides:renew')
      void api.createProjectTicket(projectId).then(
        ({ ticket }) => toDeck({ type: 'slides:ticket', ticket }),
        () => toDeck({ type: 'slides:ticket', ticket: null }),
      );
    else if (data.type === 'slides:insert' && typeof data.id === 'number') {
      const w = inserts.current.waiting.get(data.id);
      inserts.current.waiting.delete(data.id);
      if (data.ok === true) w?.done();
      else w?.fail(new Error(typeof data.error === 'string' && data.error ? data.error : 'That did not work'));
    } else if (data.type === 'slides:command' && typeof data.id === 'string' && Object.hasOwn(COMMANDS, data.id)) void COMMANDS[data.id]!();
    else if (data.type === 'slides:git' && typeof data.id === 'number' && typeof data.op === 'string' && Object.hasOwn(GIT, data.op)) {
      const reply = (answer: object) => toDeck({ type: 'slides:git', id: data.id, ...answer });
      GIT[data.op]!(data.args && typeof data.args === 'object' ? (data.args as Record<string, unknown>) : {}).then(
        (value) => reply({ ok: true, value }),
        (err: unknown) => reply({ ok: false, error: failure(err, 'That did not work') }),
      );
    }
  };

  const conflictOf = (pull?: GitPullResult) => (pull?.status === 'conflict' ? pull.message : null);
  const GIT: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
    load: async ({ fetch }) => {
      const [st, lg] = await Promise.all([api.gitStatus(projectId, fetch === true), api.gitLog(projectId)]);
      return {
        branch: st.status.branch || st.githubBranch || 'main',
        changes: st.status.files.filter((f) => !SERVER_FILES.has(f.path)),
        clean: st.status.initialized && !st.status.dirty,
        ahead: st.status.ahead,
        behind: st.status.behind,
        fetchError: st.fetchError,
        offline: st.offline,
        title: project?.title ?? '',
        repo: st.githubRepo ?? '',
        linkedBranch: st.githubBranch || 'main',
        autoBackupMinutes: st.autoBackupMinutes ?? 0,
        linked: !!st.githubRepo,
        url: st.githubUrl,
        conflicts: st.conflicts,
        commits: lg.commits,
        canEdit,
        canManage,
      };
    },
    rename: async ({ path, to, folder }) => {
      await (folder === true ? api.renameFolder : api.renameFile)(projectId, String(path), String(to));
      renames.current.push({ from: String(path), to: String(to), folder: folder === true });
      await loadFiles();
    },
    diff: () => api.gitDiff(projectId),
    branches: () => api.gitBranches(projectId),
    deck: ({ ref }) => api.gitDeck(projectId, String(ref)),
    resolve: ({ sha, slide, use }) => api.gitResolve(projectId, { sha: String(sha), slide: Number(slide), use: String(use) }),
    repositories: ({ query }) => api.gitRepositories(projectId, String(query ?? '')),
    create: ({ name }) => api.gitCreateRepository(projectId, String(name)),
    connect: async ({ repo, branch, autoBackupMinutes }) => {
      await api.gitLink(projectId, { repo: String(repo), branch: typeof branch === 'string' && branch ? branch : 'main', autoBackupMinutes: typeof autoBackupMinutes === 'number' ? autoBackupMinutes : undefined });
      await loadMeta();
    },
    disconnect: async () => {
      await api.gitUnlink(projectId);
      await loadMeta();
    },
    commit: async ({ message, sync }) => {
      const res = await api.gitCommit(projectId, { message: typeof message === 'string' && message ? message : undefined, sync: sync === true });
      if (res.pushError) throw new Error(`${res.commit.committed ? 'Committed' : 'Nothing to commit'}, but not pushed: ${res.pushError}`);
      const conflict = conflictOf(res.pull);
      const text = conflict ? conflict : !res.commit.committed ? (sync && res.pushed ? 'Nothing to commit, synced' : 'Nothing to commit') : sync && res.pushed ? `Committed and synced ${res.commit.message}` : `Committed ${res.commit.message}`;
      return { text, conflict, committed: res.commit.committed };
    },
    pull: async () => {
      const res = await api.gitPull(projectId);
      return { text: res.pull.message, conflict: conflictOf(res.pull) };
    },
    push: async () => ({ text: `Pushed ${(await api.gitPush(projectId)).pushed.branch}` }),
    link: async ({ repo, branch, autoBackupMinutes }) => {
      const target = typeof repo === 'string' ? repo.trim() : '';
      if (!window.confirm(target ? `Back up this talk to ${target} on GitHub?` : 'Unlink this talk from its GitHub repository?')) return { text: null };
      if (target) await api.gitLink(projectId, { repo: target, branch: typeof branch === 'string' && branch ? branch : 'main', autoBackupMinutes: typeof autoBackupMinutes === 'number' && autoBackupMinutes >= 0 ? autoBackupMinutes : undefined });
      else await api.gitUnlink(projectId);
      await loadMeta();
      return { text: target ? `Linked ${target}` : 'Unlinked' };
    },
  };

  const over = !missing && !KEEPS_BAR.test(themeVersion ?? '');
  const titled = !over || waited;
  const titlebar = (
    <header className={over ? 'titlebar over' : 'titlebar'}>
      <button type="button" className="back" onClick={onBack} title="Back to the talks" aria-label="Back to the talks">
        <HomeLogo />
      </button>
      {titled && project && <strong>{project.title}</strong>}
      {titled && upgradeAvailable && canEdit && (
        <button type="button" className="btn plain" onClick={() => void openUpgrade()}>
          Update theme…
        </button>
      )}
    </header>
  );

  if (missing)
    return (
      <div className="workspace">
        {titlebar}
        <p className="center muted">This project does not exist, or it is not shared with you.</p>
      </div>
    );

  const closeDrawer = () => setDrawer(null);
  const frameRect = (r: Rect) => {
    const at = iframeRef.current?.getBoundingClientRect();
    return { left: (at?.left ?? 0) + r.x, top: (at?.top ?? 0) + r.y, width: r.width, height: r.height };
  };

  return (
    <div className="workspace">
      {!ready && titlebar}
      {frameSrc ? (
        <iframe key={frameKey} ref={iframeRef} src={frameSrc} title={project?.title ?? 'Slides editor'} allow="fullscreen; clipboard-read; clipboard-write" onLoad={({ currentTarget: frame }) => void setTimeout(() => frame.isConnected && setWaited(true), 5000)} />
      ) : (
        <div className="frame" />
      )}

      {treeShown && (
        <Files
          projectId={projectId}
          files={files}
          folders={folders}
          canEdit={canEdit}
          sheet={phone}
          warning={sizeWarning ? 'The project is large. Remove media that the deck does not use.' : undefined}
          place={phone || !tree.rect ? undefined : { ...frameRect(tree.rect), clipPath: uncovered(tree.rect, tree.covers) }}
          onOpen={openFromTree}
          onChanged={loadFiles}
          onClose={() => showTree(false)}
          onRenamed={(path, to, folder) => {
            renames.current.push({ from: path, to, folder });
            toDeck({ type: 'slides:renamed', path, to, folder });
          }}
          onHistory={(redo) => toDeck({ type: 'slides:history', redo })}
          onInsert={insertOnSlide}
          onHint={hintOnSlide}
          open={openFolders}
        />
      )}

      {openedFile && (
        <FileView
          key={openedFile.path}
          projectId={projectId}
          path={openedFile.path}
          size={openedFile.size}
          canEdit={canEdit}
          sheet={phone}
          style={phone || !tree.main ? undefined : { ...frameRect(tree.main), clipPath: uncovered(tree.main, tree.covers) }}
          drafts={drafts.current}
          renames={renames.current}
          onClose={() => setOpened(null)}
          onSaved={loadFiles}
        />
      )}

      {drawer === 'exports' && (
        <Dialog title="Export on the server" onClose={closeDrawer}>
          <p className="muted">The server builds the file, also for a phone or a browser that cannot.</p>
          <Segmented label="Mode" value={exportMode} options={[['dark', 'Dark'], ['light', 'Light']]} onChange={setExportMode} />
          <div className="list">
            {(
              [
                ['pdf', 'PDF'],
                ['pptx', 'PowerPoint'],
                ['single', 'Single web page'],
                ['zip', 'Talk folder'],
              ] as const
            ).map(([format, name]) => (
              <div key={format}>
                <span className="grow">{name}</span>
                <Action run={() => triggerExport(format)} failed="The export could not be started">
                  Export
                </Action>
              </div>
            ))}
          </div>
          {exportJobs.length > 0 && (
            <>
              <h4>Recent</h4>
              <div className="list">
                {exportJobs.map((job) => (
                  <ExportRow
                    key={job.id}
                    job={job}
                    href={`/api/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(job.id)}/download`}
                    onAgain={() => exportAgain(job.id)}
                  />
                ))}
              </div>
            </>
          )}
          <div className="end">
            <button type="button" className="btn" onClick={closeDrawer}>
              Done
            </button>
          </div>
        </Dialog>
      )}

      {showShare && (
        <Dialog title="Share" onClose={() => setShowShare(false)}>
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
            <button type="button" className="btn" onClick={() => setShowShare(false)}>
              Done
            </button>
          </div>
        </Dialog>
      )}

      {showUpgrade && (
        <Dialog title="Update theme" onClose={() => setShowUpgrade(false)}>
          <p>
            The talk moves to the theme {currentThemeVersion}. Its classes are renamed where the theme renamed them, and a version is kept in the history first.
          </p>
          {upgradeHits.length > 0 && (
            <div className="list">
              {upgradeHits.map((h) => (
                <div key={h.rule}>
                  <span className="grow mono">{h.rule}</span>
                  <span className="muted">{h.count}</span>
                </div>
              ))}
            </div>
          )}
          <div className="end">
            <button type="button" className="btn" onClick={() => setShowUpgrade(false)}>
              Cancel
            </button>
            <Action className="btn primary" run={confirmUpgrade} failed="The theme could not be updated">
              Update
            </Action>
          </div>
        </Dialog>
      )}

      {showTransfer && (
        <Dialog title="Import a slide from another talk" onClose={() => setShowTransfer(false)}>
          {otherProjects.length === 0 ? (
            <p className="muted">There is no other talk to import from.</p>
          ) : (
            <>
              <select className="field" value={sourceProjectId} disabled={copying} onChange={(e) => void loadCopySourceSlides(e.target.value)} aria-label="Talk">
                {otherProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <div className="list" style={{ maxHeight: 300, overflowY: 'auto' }}>
                {slidesLoading && <p className="muted">Loading…</p>}
                {sourceSlides.map((sl) => (
                  <div key={sl.index}>
                    <span className="grow">
                      {sl.index + 1}. {sl.heading}
                    </span>
                    <Action disabled={slidesLoading} run={() => copySlideIntoDeck(sl.html)} failed="The slide could not be imported">
                      Import
                    </Action>
                  </div>
                ))}
              </div>
              <p className="muted">Its media, figures, citations, and macros are imported with it.</p>
            </>
          )}
          <div className="end">
            <button type="button" className="btn" onClick={() => setShowTransfer(false)}>
              Done
            </button>
          </div>
        </Dialog>
      )}

      {error ? <Toast text={error} error onDone={() => setError('')} /> : statusNote ? <Toast text={statusNote} onDone={() => setStatusNote('')} /> : null}
    </div>
  );
}
