import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, copyText, HttpError, type AppConfig, type ExportJob, type FileEntry, type GitCommitEntry, type GitStatusInfo, type Member, type Project } from '../api.ts';
import { clearProjectCache, getOfflineProjectIds, offlineUnavailable, removeProjectOffline, saveProjectOffline } from '../offline.ts';
import { Dialog, Segmented, Toast } from './ui.tsx';

type Props = {
  projectId: string;
  config: AppConfig;
  onBack: () => void;
};

const COPY_ATTEMPTS = 3;

type DrawerKind = null | 'files' | 'exports' | 'git';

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

export function WorkspaceView({ projectId, config, onBack }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const fileRequest = useRef(0);
  const slidesRequest = useRef(0);
  const deckOrigin = new URL(config.deckOrigin ?? window.location.origin).origin;
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [savingOffline, setSavingOffline] = useState(false);
  const [fileVersion, setFileVersion] = useState('');
  const [fileLoading, setFileLoading] = useState(false);
  const [slidesLoading, setSlidesLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [project, setProject] = useState<Project | null>(null);
  const [upgradeAvailable, setUpgradeAvailable] = useState(false);
  const [currentThemeVersion, setCurrentThemeVersion] = useState('');
  const [sizeWarning, setSizeWarning] = useState(false);
  const [offline, setOffline] = useState(() => getOfflineProjectIds().has(projectId));
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileText, setFileText] = useState('');
  const [fileIsText, setFileIsText] = useState(false);
  const [fileDirty, setFileDirty] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [inviteLogin, setInviteLogin] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [showLinkUrl, setShowLinkUrl] = useState<string | null>(null);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [upgradeHits, setUpgradeHits] = useState<{ rule: string; count: number }[]>([]);
  const [showTransfer, setShowTransfer] = useState(false);
  const [otherProjects, setOtherProjects] = useState<Project[]>([]);
  const [sourceProjectId, setSourceProjectId] = useState('');
  const [sourceSlides, setSourceSlides] = useState<{ index: number; heading: string; html: string }[]>([]);
  const [exportMode, setExportMode] = useState<'dark' | 'light'>('dark');
  const [exportJobs, setExportJobs] = useState<ExportJob[]>([]);
  const [gitInfo, setGitInfo] = useState<GitStatusInfo | null>(null);
  const [gitRepoInput, setGitRepoInput] = useState('');
  const [gitBranchInput, setGitBranchInput] = useState('main');
  const [gitAutoMinutes, setGitAutoMinutes] = useState(0);
  const [gitMessage, setGitMessage] = useState('');
  const [gitDiffText, setGitDiffText] = useState('');
  const [gitShowDiff, setGitShowDiff] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitCommitEntry[]>([]);
  const [gitConflict, setGitConflict] = useState<{ branch: string; pushed: boolean } | null>(null);
  const [gitFetchError, setGitFetchError] = useState<string | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState('');
  const [frameKey, setFrameKey] = useState(0);
  const [missing, setMissing] = useState(false);
  const [ready, setReady] = useState(false);
  const fromDeck = useRef<(data: { type?: unknown; id?: unknown }) => void>(() => {});

  const canEdit = project ? project.role === 'admin' || project.role === 'owner' || project.role === 'editor' : false;
  const canManage = project ? project.role === 'admin' || project.role === 'owner' : false;

  const loadMeta = async () => {
    try {
      const res = await api.getProject(projectId);
      setProject(res.project);
      setUpgradeAvailable(res.upgradeAvailable);
      setCurrentThemeVersion(res.currentThemeVersion);
      setSizeWarning(res.sizeWarning);
      setShowLinkUrl(res.project.showLinkEnabled && res.project.showLinkToken ? `${config.deckOrigin ?? window.location.origin}/s/${res.project.showLinkToken}/` : null);
    } catch (err) {
      if (err instanceof HttpError && (err.status === 403 || err.status === 404)) setMissing(true);
      else setError(err instanceof Error ? err.message : 'Could not open project');
    }
  };

  useEffect(() => {
    void loadMeta();
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== deckOrigin || !iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      if (ev.data && typeof ev.data === 'object') fromDeck.current(ev.data);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [projectId, deckOrigin]);

  const themeVersion = project?.themeVersion ?? null;
  useEffect(() => {
    if (!themeVersion) return;
    let live = true;
    const tv = `&tv=${encodeURIComponent(themeVersion)}`;
    setFrameSrc(null);
    setReady(false);
    api.createProjectTicket(projectId).then(
      ({ launchUrl }) => {
        if (live) setFrameSrc(`${launchUrl}&edit&session${tv}`);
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
      setSizeWarning(res.sizeWarning);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load files');
    }
  };

  const openFile = async (path: string) => {
    const id = ++fileRequest.current;
    setSelectedFile(path);
    setFileIsText(false);
    setFileDirty(false);
    setFileText('');
    setFileVersion('');
    setFileLoading(true);
    try {
      const res = await api.readFile(projectId, path);
      if (id !== fileRequest.current) return;
      setFileIsText(res.isText);
      setFileText(res.text ?? '');
      setFileVersion(res.version);
    } catch (err) {
      if (id === fileRequest.current) setError(err instanceof Error ? err.message : 'Could not read file');
    } finally {
      if (id === fileRequest.current) setFileLoading(false);
    }
  };

  const saveFile = async () => {
    if (!selectedFile || !canEdit || fileLoading || !fileIsText || !fileVersion) return;
    const id = fileRequest.current;
    const path = selectedFile;
    try {
      await api.writeFile(projectId, path, fileText, fileVersion || undefined);
      if (id !== fileRequest.current) return;
      setFileDirty(false);
      setStatusNote(`Saved ${path}`);
      await loadFiles();
      if (id === fileRequest.current) void openFile(path);
    } catch (err) {
      if (err instanceof HttpError && err.status === 412) setError(`${path} was changed by someone else since you opened it. Copy your text, open the file again, and redo your change.`);
      else setError(err instanceof Error ? err.message : 'Could not save file');
    }
  };

  const uploadFile = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || !canEdit) return;
    const folder = /\.(tex|csv|sty)$/i.test(file.name) ? 'figures' : 'media';
    const target = `${folder}/${file.name}`;
    try {
      await api.writeFile(projectId, target, file);
      setStatusNote(`Uploaded ${target}`);
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  const deleteFile = async (path: string) => {
    if (!canEdit || !window.confirm(`Delete ${path}?`)) return;
    try {
      await api.deleteFile(projectId, path);
      if (selectedFile === path) setSelectedFile(null);
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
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

  const inviteMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!inviteLogin.trim()) return;
    try {
      await api.shareProject(projectId, inviteLogin.trim(), inviteRole);
      setInviteLogin('');
      const res = await api.listMembers(projectId);
      setMembers(res.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not invite member');
    }
  };

  const revoke = async (userId: string) => {
    try {
      await api.revokeMember(projectId, userId);
      const res = await api.listMembers(projectId);
      setMembers(res.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke member');
    }
  };

  const toggleShowLink = async (enabled: boolean, rotate = false) => {
    try {
      const res = await api.setShowLink(projectId, enabled, rotate);
      setShowLinkUrl(res.url);
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update Show link');
    }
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
    try {
      await api.runUpgrade(projectId, currentThemeVersion);
      setShowUpgrade(false);
      setFrameSrc(null);
      await clearProjectCache(projectId);
      await loadMeta();
      setFrameKey((k) => k + 1);
      setStatusNote(`The theme is now ${currentThemeVersion}`);
      if (offline) {
        const answer = await saveProjectOffline(projectId, config);
        if (!answer.ok) {
          setOffline(getOfflineProjectIds().has(projectId));
          setError(answer.error ?? 'The upgraded project could not be saved for offline use');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Theme upgrade failed');
    }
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
      setError(err instanceof Error ? err.message : 'Could not load projects for slide copy');
    }
  };

  const copySlideIntoDeck = async (slideHtml: string) => {
    if (!sourceProjectId || !canEdit || slidesLoading || copying) return;
    setCopying(true);
    try {
      const transferred = await api.transferSlide(projectId, sourceProjectId, slideHtml);
      for (let attempt = 1; ; attempt++) {
        const current = await api.readFile(projectId, 'index.html');
        const deckText = current.text ?? '';
        const insertAt = slidesEnd(deckText);
        if (insertAt < 0) throw new Error('The deck has no slides container to copy the slide into');
        const updated = `${deckText.slice(0, insertAt)}\n${transferred.slideHtml}\n${deckText.slice(insertAt)}`;
        try {
          await api.writeFile(projectId, 'index.html', updated, current.version);
          break;
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 412) || attempt >= COPY_ATTEMPTS) throw err;
        }
      }
      setShowTransfer(false);
      setStatusNote('The slide was copied to the end of the talk');
    } catch (err) {
      setError(err instanceof HttpError && err.status === 412 ? 'The deck kept changing while the slide was copied. Try again.' : err instanceof Error ? err.message : 'Slide copy failed');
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
    try {
      await api.startExport(projectId, format, exportMode);
      const res = await api.listExports(projectId);
      setExportJobs(res.jobs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export is not available yet');
    }
  };

  const toggleOffline = async () => {
    if (savingOffline) return;
    setSavingOffline(true);
    const title = project?.title ?? 'The talk';
    if (!offline) setStatusNote(`Saving ${title} for offline use…`);
    try {
      const answer = offline ? await removeProjectOffline(projectId) : await saveProjectOffline(projectId, config);
      if (!answer.ok) setError(answer.error ?? 'The project could not be saved for offline use');
      else setStatusNote(offline ? `${title} is no longer kept offline` : `${title} is kept offline`);
    } finally {
      setOffline(getOfflineProjectIds().has(projectId));
      setSavingOffline(false);
    }
  };

  const loadGit = async (fetch = false) => {
    try {
      const [st, lg] = await Promise.all([api.gitStatus(projectId, fetch), api.gitLog(projectId)]);
      setGitInfo(st.status);
      setGitFetchError(st.fetchError);
      setGitRepoInput(st.githubRepo ?? '');
      setGitBranchInput(st.githubBranch || 'main');
      setGitAutoMinutes(st.autoBackupMinutes ?? 0);
      setGitCommits(lg.commits);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load git status');
    }
  };

  const openGit = async () => {
    setDrawer('git');
    await loadGit();
  };

  const openFiles = async () => {
    setDrawer('files');
    await loadFiles();
  };

  const appState = () => ({
    type: 'slides:app',
    title: project?.title ?? '',
    shown: [canEdit && 'slides', 'files', 'git', (offline || !offlineUnavailable(config)) && 'offline', upgradeAvailable && canEdit && 'theme', 'exports'].filter(Boolean),
    checked: offline ? ['offline'] : [],
  });
  const tellDeck = () => {
    if (project) iframeRef.current?.contentWindow?.postMessage(appState(), deckOrigin);
  };
  useEffect(() => {
    if (ready) tellDeck();
  }, [ready, project, offline, upgradeAvailable]);

  const COMMANDS: Record<string, () => unknown> = {
    slides: openTransfer,
    files: openFiles,
    git: openGit,
    offline: toggleOffline,
    theme: openUpgrade,
    exports: openExports,
  };
  fromDeck.current = (data) => {
    if (data.type === 'slides:ready') {
      setReady(true);
      tellDeck();
    } else if (data.type === 'slides:back') onBack();
    else if (data.type === 'slides:share') void openShare();
    else if (data.type === 'slides:command' && typeof data.id === 'string' && Object.hasOwn(COMMANDS, data.id)) void COMMANDS[data.id]!();
  };

  const saveGitLink = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setGitBusy(true);
    try {
      if (gitRepoInput.trim()) await api.gitLink(projectId, { repo: gitRepoInput.trim(), branch: gitBranchInput.trim() || 'main', autoBackupMinutes: gitAutoMinutes });
      else await api.gitUnlink(projectId);
      await loadMeta();
      await loadGit();
      setStatusNote(gitRepoInput.trim() ? `Linked ${gitRepoInput.trim()}` : 'Unlinked GitHub repository');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update GitHub link');
    } finally {
      setGitBusy(false);
    }
  };

  const runGitCommit = async (sync: boolean) => {
    if (!canEdit) return;
    setGitBusy(true);
    try {
      const res = await api.gitCommit(projectId, { message: gitMessage.trim() || undefined, sync });
      setGitMessage('');
      setGitInfo(res.status);
      setGitConflict(res.pull?.conflictBranch ? { branch: res.pull.conflictBranch, pushed: !!res.pull.conflictBranchPushed } : null);
      if (res.pushError) setError(`Committed, but not pushed: ${res.pushError}`);
      setStatusNote(res.pull?.conflictBranch ? `Saved conflict branch ${res.pull.conflictBranch}` : sync && res.pushed ? 'Committed and synced' : res.commit.message);
      await loadGit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git commit failed');
    } finally {
      setGitBusy(false);
    }
  };

  const runGitPull = async () => {
    if (!canEdit) return;
    setGitBusy(true);
    try {
      const res = await api.gitPull(projectId);
      setGitInfo(res.status);
      setGitConflict(res.pull.conflictBranch ? { branch: res.pull.conflictBranch, pushed: !!res.pull.conflictBranchPushed } : null);
      setStatusNote(res.pull.message);
      await loadGit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git pull failed');
    } finally {
      setGitBusy(false);
    }
  };

  const runGitPush = async () => {
    if (!canEdit) return;
    setGitBusy(true);
    try {
      const res = await api.gitPush(projectId);
      setGitInfo(res.status);
      setStatusNote(`Pushed ${res.pushed.branch}`);
      await loadGit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git push failed');
    } finally {
      setGitBusy(false);
    }
  };

  const toggleGitDiff = async () => {
    const next = !gitShowDiff;
    setGitShowDiff(next);
    if (next) {
      try {
        const res = await api.gitDiff(projectId);
        setGitDiffText(res.diff || 'No working tree changes.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load git diff');
      }
    }
  };


  const titlebar = (
    <header className="titlebar">
      <button type="button" className="back" onClick={onBack} title="Back to the talks" aria-label="Back to the talks">
        <img src="/brand/favicon-192x192.png" alt="" />
      </button>
      {project && <strong>{project.title}</strong>}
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
  const gitLinked = !!project?.githubRepo;

  return (
    <div className="workspace">
      {!ready && titlebar}
      {frameSrc ? (
        <iframe key={frameKey} ref={iframeRef} src={frameSrc} title={project?.title ?? 'Slides editor'} allow="fullscreen; clipboard-read; clipboard-write" />
      ) : (
        <div className="frame" />
      )}

      {drawer === 'files' && (
        <Dialog title="Files" wide onClose={closeDrawer}>
          <div className="files">
            <div className="tree" role="list">
              {files.map((f) => (
                <button type="button" role="listitem" key={f.path} aria-current={selectedFile === f.path} title={`${f.path}, ${Math.max(1, Math.round(f.size / 1024))} KB`} onClick={() => void openFile(f.path)}>
                  {f.path}
                </button>
              ))}
            </div>
            <div className="stack">
              {!selectedFile && <p className="muted">{sizeWarning ? 'The project is large. Remove media that the deck does not use.' : 'Choose a file to read or change it.'}</p>}
              {selectedFile && fileIsText && (
                <textarea
                  className="code"
                  aria-label={selectedFile}
                  readOnly={!canEdit || fileLoading}
                  value={fileText}
                  onChange={(e) => {
                    setFileText(e.target.value);
                    setFileDirty(true);
                  }}
                />
              )}
              {selectedFile && !fileIsText && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(selectedFile) && <img src={api.rawFileUrl(projectId, selectedFile)} alt={selectedFile} />}
              {selectedFile && canEdit && (
                <div className="row">
                  {selectedFile.includes('/') && (
                    <button type="button" className="btn plain danger" onClick={() => void deleteFile(selectedFile)}>
                      Delete
                    </button>
                  )}
                  <span style={{ flex: 1 }} />
                  {fileIsText && (
                    <button type="button" className="btn primary" disabled={!fileDirty || fileLoading || !fileVersion} onClick={() => void saveFile()}>
                      Save
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="end">
            {canEdit && (
              <label className="btn">
                Upload…
                <input type="file" hidden onChange={uploadFile} />
              </label>
            )}
            <button type="button" className="btn" onClick={closeDrawer}>
              Done
            </button>
          </div>
        </Dialog>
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
                <button type="button" className="btn" onClick={() => void triggerExport(format)}>
                  Export
                </button>
              </div>
            ))}
          </div>
          {exportJobs.length > 0 && (
            <>
              <h4>Recent</h4>
              <div className="list">
                {exportJobs.map((job) => (
                  <div key={job.id} className="stack" style={{ alignItems: 'stretch' }}>
                    <div className="row">
                      <span className="grow">
                        {job.format.toUpperCase()}, {job.mode}
                      </span>
                      {job.status === 'done' ? (
                        <a className="btn primary" href={`/api/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(job.id)}/download`}>
                          Download
                        </a>
                      ) : (
                        <span className={job.status === 'failed' ? 'error' : 'muted'}>{job.status === 'failed' ? 'Failed' : job.status === 'queued' ? 'Waiting' : 'Building'}</span>
                      )}
                    </div>
                    {job.status === 'running' && (
                      <div className="progress">
                        <div style={{ width: `${Math.round(job.progress)}%` }} />
                      </div>
                    )}
                    {job.error && <span className="error">{job.error}</span>}
                  </div>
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

      {drawer === 'git' && (
        <Dialog title="Git and GitHub" wide onClose={closeDrawer}>
          <p className="muted">
            On <span className="mono">{gitInfo?.branch || project?.githubBranch || 'main'}</span>
            {gitInfo?.dirty ? `, ${gitInfo.files.length} changed ${gitInfo.files.length === 1 ? 'file' : 'files'}` : ', nothing to commit'}
            {gitInfo && gitInfo.ahead > 0 ? `, ${gitInfo.ahead} to push` : ''}
            {gitInfo && gitInfo.behind > 0 ? `, ${gitInfo.behind} to pull` : ''}.
          </p>
          {gitFetchError && <p className="error">GitHub could not be reached: {gitFetchError}</p>}
          {gitConflict && (
            <p className="error">
              The pull conflicted. Your slides were kept on the branch <span className="mono">{gitConflict.branch}</span>
              {gitConflict.pushed ? ', which was pushed to GitHub.' : ', which is on this server only.'}
            </p>
          )}
          {canEdit && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <input className="field" style={{ flex: '1 1 200px' }} value={gitMessage} onChange={(e) => setGitMessage(e.target.value)} placeholder="Commit message" aria-label="Commit message" />
              <button type="button" className="btn" disabled={gitBusy} onClick={() => void runGitCommit(false)}>
                Commit
              </button>
              {gitLinked && (
                <>
                  <button type="button" className="btn" disabled={gitBusy} onClick={() => void runGitPull()}>
                    Pull
                  </button>
                  <button type="button" className="btn" disabled={gitBusy} onClick={() => void runGitPush()}>
                    Push
                  </button>
                  <button type="button" className="btn primary" disabled={gitBusy} onClick={() => void runGitCommit(true)}>
                    Commit and sync
                  </button>
                </>
              )}
            </div>
          )}
          {gitInfo && gitInfo.files.length > 0 && (
            <>
              <div className="row">
                <h4 style={{ flex: 1 }}>Changes</h4>
                <button type="button" className="btn plain" onClick={() => void toggleGitDiff()}>
                  {gitShowDiff ? 'Hide diff' : 'Show diff'}
                </button>
              </div>
              <div className="list">
                {gitInfo.files.map((f) => (
                  <div key={f.path}>
                    <span className="grow mono">{f.path}</span>
                    <span className="muted">{f.status}</span>
                  </div>
                ))}
              </div>
              {gitShowDiff && <pre className="code">{gitDiffText}</pre>}
            </>
          )}
          {canManage && (
            <form className="stack" onSubmit={saveGitLink}>
              <h4>GitHub repository</h4>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <input className="field mono" style={{ flex: '2 1 180px' }} value={gitRepoInput} onChange={(e) => setGitRepoInput(e.target.value)} placeholder="owner/repo" aria-label="Repository" />
                <input className="field mono" style={{ flex: '1 1 90px' }} value={gitBranchInput} onChange={(e) => setGitBranchInput(e.target.value)} placeholder="main" aria-label="Branch" />
                <select className="field" style={{ flex: '1 1 130px' }} value={gitAutoMinutes} onChange={(e) => setGitAutoMinutes(Number(e.target.value))} aria-label="Automatic backup">
                  <option value={0}>No backups</option>
                  <option value={5}>Back up every 5 min</option>
                  <option value={15}>Back up every 15 min</option>
                  <option value={30}>Back up every 30 min</option>
                  <option value={60}>Back up every hour</option>
                </select>
                <button type="submit" className="btn" disabled={gitBusy}>
                  Save
                </button>
              </div>
            </form>
          )}
          <h4>History</h4>
          {gitCommits.length === 0 ? (
            <p className="muted">No commits yet. Every edit is kept in the version history of the editor.</p>
          ) : (
            <div className="list">
              {gitCommits.map((c) => (
                <div key={c.hash}>
                  <span className="grow">{c.subject}</span>
                  <span className="muted">
                    {c.authorName}, {new Date(c.date).toLocaleDateString()}
                  </span>
                  <span className="mono muted">{c.hash.slice(0, 7)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="end">
            <button type="button" className="btn plain" onClick={() => void loadGit(true)}>
              Fetch
            </button>
            <button type="button" className="btn" onClick={closeDrawer}>
              Done
            </button>
          </div>
        </Dialog>
      )}

      {showShare && (
        <Dialog title="Share" onClose={() => setShowShare(false)}>
          {canManage && (
            <form className="row" onSubmit={inviteMember}>
              <input className="field" value={inviteLogin} onChange={(e) => setInviteLogin(e.target.value)} placeholder="GitHub username" aria-label="GitHub username" />
              <Segmented label="Role" value={inviteRole} options={[['editor', 'Editor'], ['viewer', 'Viewer']]} onChange={setInviteRole} />
              <button type="submit" className="btn primary">
                Invite
              </button>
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
                  <button type="button" className="btn plain danger" onClick={() => void revoke(m.userId)}>
                    Remove
                  </button>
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
                <button type="button" className="btn" onClick={() => void toggleShowLink(!showLinkUrl)}>
                  {showLinkUrl ? 'Turn off' : 'Turn on'}
                </button>
              </div>
              {showLinkUrl && (
                <div className="row">
                  <input className="field mono" readOnly value={showLinkUrl} aria-label="Show link" />
                  <button type="button" className="btn" onClick={() => void copyText(showLinkUrl).catch((err: Error) => setError(err.message))}>
                    Copy
                  </button>
                  <button type="button" className="btn plain" title="Replace the link, so the old one stops working" onClick={() => void toggleShowLink(true, true)}>
                    Replace
                  </button>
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
            <button type="button" className="btn primary" onClick={() => void confirmUpgrade()}>
              Update
            </button>
          </div>
        </Dialog>
      )}

      {showTransfer && (
        <Dialog title="Copy a slide from another talk" onClose={() => setShowTransfer(false)}>
          {otherProjects.length === 0 ? (
            <p className="muted">There is no other talk to copy from.</p>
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
                    <button type="button" className="btn" disabled={slidesLoading || copying} onClick={() => void copySlideIntoDeck(sl.html)}>
                      Copy
                    </button>
                  </div>
                ))}
              </div>
              <p className="muted">Its media, figures, citations, and macros are copied with it.</p>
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
