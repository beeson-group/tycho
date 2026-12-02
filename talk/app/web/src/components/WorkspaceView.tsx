import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, copyText, HttpError, type AppConfig, type ExportJob, type FileEntry, type GitCommitEntry, type GitStatusInfo, type Member, type Project } from '../api.ts';
import { clearProjectCache, getOfflineProjectIds, removeProjectOffline, saveProjectOffline } from '../offline.ts';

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
      if (ev.data?.type === 'slides:share') void openShare();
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
      setStatusNote(`Upgraded theme to ${currentThemeVersion}`);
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
      setStatusNote(`Copied slide (${transferred.copiedMedia.length} media, ${transferred.copiedFigures.length} figures, ${transferred.addedCitations.length} citations, ${transferred.addedMacros.length} macros)`);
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
    setDrawer(drawer === 'exports' ? null : 'exports');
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
    setSavingOffline(true);
    try {
      const answer = offline ? await removeProjectOffline(projectId) : await saveProjectOffline(projectId, config);
      if (!answer.ok) setError(answer.error ?? 'The project could not be saved for offline use');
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
    const next = drawer === 'git' ? null : 'git';
    setDrawer(next);
    if (next === 'git') await loadGit();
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

  if (missing)
    return (
      <div className="workspace">
        <header className="workspace-bar">
          <button type="button" className="btn sm" onClick={onBack}>
            Projects
          </button>
        </header>
        <div className="empty-state" style={{ margin: 16 }}>
          This project does not exist, or it is not shared with you.
        </div>
      </div>
    );

  return (
    <div className="workspace">
      <header className="workspace-bar">
        <button type="button" className="btn sm" onClick={onBack}>
          Projects
        </button>
        <span className="workspace-title serif">{project?.title ?? 'Loading…'}</span>
        {project && <span className="chip">{project.role}</span>}
        {sizeWarning && <span className="chip warn">Large project</span>}
        {statusNote && <span className="chip accent">{statusNote}</span>}
        <div className="workspace-spacer" />
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            const next = drawer === 'files' ? null : 'files';
            setDrawer(next);
            if (next === 'files') void loadFiles();
          }}
        >
          Files
        </button>
        {canEdit && (
          <button type="button" className="btn sm" onClick={openTransfer}>
            Copy slide
          </button>
        )}
        <button type="button" className="btn sm" onClick={openExports}>
          Export
        </button>
        <button type="button" className="btn sm" onClick={openGit}>
          Git{gitInfo?.dirty ? ` (${gitInfo.files.length})` : ''}
        </button>
        {upgradeAvailable && canEdit && (
          <button type="button" className="btn violet sm" onClick={openUpgrade}>
            Upgrade theme
          </button>
        )}
        <button type="button" className="btn sm" disabled={savingOffline} onClick={() => void toggleOffline()} title={offline ? 'Remove the offline copy of this project' : 'Keep this project in this browser for offline use'}>
          {savingOffline ? 'Saving…' : offline ? 'Offline ready' : 'Save for offline'}
        </button>
        <button type="button" className="btn primary sm" onClick={openShare}>
          Share
        </button>
      </header>

      {error && (
        <div className="error-line" style={{ margin: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <button type="button" className="btn ghost sm" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}

      <div className="workspace-body">
        {frameSrc ? (
          <iframe
            key={frameKey}
            ref={iframeRef}
            className="editor-frame"
            src={frameSrc}
            title={project?.title ?? 'Slides editor'}
            allow="fullscreen; clipboard-read; clipboard-write"
          />
        ) : (
          <div className="editor-frame" />
        )}

        {drawer === 'files' && (
          <aside className="drawer" aria-label="Project files">
            <div className="drawer-head">
              <h3>Project files</h3>
              <div className="row">
                {canEdit && (
                  <label className="btn sm">
                    Upload
                    <input type="file" hidden onChange={uploadFile} />
                  </label>
                )}
                <button type="button" className="btn ghost sm" onClick={() => setDrawer(null)}>
                  Close
                </button>
              </div>
            </div>
            <div className="drawer-body">
              <div className="stack">
                {files.map((f) => (
                  <div className={`file-row ${selectedFile === f.path ? 'selected' : ''}`} key={f.path}>
                    <button type="button" className="file-name mono" onClick={() => void openFile(f.path)}>
                      {f.path}
                    </button>
                    <span className="muted" style={{ fontSize: 11 }}>
                      {Math.max(1, Math.round(f.size / 1024))} KB
                    </span>
                    {canEdit && f.path.includes('/') && (
                      <button type="button" className="btn ghost sm" onClick={() => void deleteFile(f.path)}>
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {selectedFile && fileIsText && (
                <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong className="mono">{selectedFile}</strong>
                    {canEdit && (
                      <button type="button" className="btn primary sm" disabled={!fileDirty || fileLoading || !fileVersion} onClick={saveFile}>
                        Save
                      </button>
                    )}
                  </div>
                  <textarea
                    className="code-editor"
                    readOnly={!canEdit || fileLoading}
                    value={fileText}
                    onChange={(e) => {
                      setFileText(e.target.value);
                      setFileDirty(true);
                    }}
                  />
                </div>
              )}
              {selectedFile && !fileIsText && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(selectedFile) && (
                <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                  <img
                    src={api.rawFileUrl(projectId, selectedFile)}
                    alt={selectedFile}
                    style={{ maxWidth: '100%', borderRadius: 6, border: '1px solid var(--line)' }}
                  />
                </div>
              )}
            </div>
          </aside>
        )}

        {drawer === 'exports' && (
          <aside className="drawer" aria-label="Exports">
            <div className="drawer-head">
              <h3>Export</h3>
              <button type="button" className="btn ghost sm" onClick={() => setDrawer(null)}>
                Close
              </button>
            </div>
            <div className="drawer-body">
              <div className="row">
                <span className="muted">Mode</span>
                <button type="button" className={`btn sm ${exportMode === 'dark' ? 'primary' : ''}`} onClick={() => setExportMode('dark')}>
                  Dark
                </button>
                <button type="button" className={`btn sm ${exportMode === 'light' ? 'primary' : ''}`} onClick={() => setExportMode('light')}>
                  Light
                </button>
              </div>
              <div className="stack">
                <button type="button" className="btn" onClick={() => void triggerExport('pdf')}>
                  Export PDF ({exportMode})
                </button>
                <button type="button" className="btn" onClick={() => void triggerExport('pptx')}>
                  Export PowerPoint ({exportMode})
                </button>
                <button type="button" className="btn" onClick={() => void triggerExport('single')}>
                  Export Single Web Page (.html)
                </button>
                <button type="button" className="btn" onClick={() => void triggerExport('zip')}>
                  Export Talk Folder (.zip)
                </button>
              </div>
              {exportJobs.length > 0 && (
                <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                  <strong style={{ fontSize: 13 }}>Recent jobs</strong>
                  {exportJobs.map((job) => (
                    <div className="stack" key={job.id} style={{ padding: 8, border: '1px solid var(--line)', borderRadius: 7 }}>
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <span>
                          {job.format.toUpperCase()} ({job.mode})
                        </span>
                        <span className={`chip ${job.status === 'failed' ? 'warn' : job.status === 'done' ? 'accent' : ''}`}>{job.status}</span>
                      </div>
                      {job.status === 'running' && (
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${Math.round(job.progress)}%` }} />
                        </div>
                      )}
                      {job.message && <span className="muted" style={{ fontSize: 12 }}>{job.message}</span>}
                      {job.error && <span style={{ color: 'var(--red)', fontSize: 12 }}>{job.error}</span>}
                      {job.status === 'done' && (
                        <a className="btn primary sm" href={`/api/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(job.id)}/download`}>
                          Download {job.fileName || job.format}
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}

        {drawer === 'git' && (
          <aside className="drawer" aria-label="Git sync">
            <div className="drawer-head">
              <h3>Git &amp; GitHub</h3>
              <div className="row">
                <button type="button" className="btn ghost sm" onClick={() => void loadGit(true)}>
                  Refresh
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setDrawer(null)}>
                  Close
                </button>
              </div>
            </div>
            <div className="drawer-body">
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <span className="chip">{gitInfo?.branch || project?.githubBranch || 'main'}</span>
                {gitFetchError ? (
                  <span className="chip warn" title={gitFetchError}>
                    Fetch failed
                  </span>
                ) : gitInfo?.dirty ? (
                  <span className="chip warn">{gitInfo.files.length} changed</span>
                ) : (
                  <span className="chip accent">Clean</span>
                )}
                {gitInfo && gitInfo.ahead > 0 && <span className="chip">↑{gitInfo.ahead}</span>}
                {gitInfo && gitInfo.behind > 0 && <span className="chip">↓{gitInfo.behind}</span>}
              </div>

              {gitFetchError && <div className="error-line">Could not fetch from GitHub: {gitFetchError}</div>}

              {gitConflict && (
                <div className="error-line">
                  Remote pull conflicted. Local slides were preserved on branch <code className="mono">{gitConflict.branch}</code> with no conflict markers written into index.html.
                  {gitConflict.pushed ? ' The branch was pushed to GitHub.' : ' The branch exists on this server only, since it could not be pushed.'}
                </div>
              )}

              {canEdit && (
                <div className="stack">
                  <input
                    className="field"
                    value={gitMessage}
                    onChange={(e) => setGitMessage(e.target.value)}
                    placeholder="Commit message (optional)"
                  />
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <button type="button" className="btn primary sm" disabled={gitBusy || !project?.githubRepo} onClick={() => void runGitCommit(true)}>
                      Commit &amp; Sync
                    </button>
                    <button type="button" className="btn sm" disabled={gitBusy} onClick={() => void runGitCommit(false)}>
                      Commit
                    </button>
                    <button type="button" className="btn sm" disabled={gitBusy || !project?.githubRepo} onClick={() => void runGitPull()}>
                      Pull
                    </button>
                    <button type="button" className="btn sm" disabled={gitBusy || !project?.githubRepo} onClick={() => void runGitPush()}>
                      Push
                    </button>
                  </div>
                </div>
              )}

              {gitInfo && gitInfo.files.length > 0 && (
                <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: 13 }}>Changed files</strong>
                    <button type="button" className="btn ghost sm" onClick={() => void toggleGitDiff()}>
                      {gitShowDiff ? 'Hide diff' : 'View diff'}
                    </button>
                  </div>
                  {gitInfo.files.map((f) => (
                    <div className="row mono" key={f.path} style={{ fontSize: 12, justifyContent: 'space-between' }}>
                      <span>{f.path}</span>
                      <span className="chip">{f.status}</span>
                    </div>
                  ))}
                  {gitShowDiff && (
                    <pre className="code-editor" style={{ margin: 0, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                      {gitDiffText}
                    </pre>
                  )}
                </div>
              )}

              {canManage && (
                <form className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }} onSubmit={saveGitLink}>
                  <strong style={{ fontSize: 13 }}>GitHub remote</strong>
                  <input className="field mono" value={gitRepoInput} onChange={(e) => setGitRepoInput(e.target.value)} placeholder="owner/repo (optional)" />
                  <div className="row">
                    <input className="field mono" style={{ flex: 1 }} value={gitBranchInput} onChange={(e) => setGitBranchInput(e.target.value)} placeholder="main" />
                    <select className="field" style={{ width: 120 }} value={gitAutoMinutes} onChange={(e) => setGitAutoMinutes(Number(e.target.value))}>
                      <option value={0}>Auto: Off</option>
                      <option value={5}>Every 5 min</option>
                      <option value={15}>Every 15 min</option>
                      <option value={30}>Every 30 min</option>
                      <option value={60}>Every 60 min</option>
                    </select>
                  </div>
                  <button type="submit" className="btn sm" disabled={gitBusy}>
                    Save remote settings
                  </button>
                </form>
              )}

              <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                <strong style={{ fontSize: 13 }}>Commit log</strong>
                {gitCommits.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12 }}>
                    No git commits yet. Fine-grained edits stay in Version History.
                  </span>
                ) : (
                  gitCommits.map((c) => (
                    <div className="stack" key={c.hash} style={{ gap: 2, paddingBottom: 6, borderBottom: '1px solid var(--line)' }}>
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <strong style={{ fontSize: 12 }}>{c.subject}</strong>
                        <span className="mono muted" style={{ fontSize: 11 }}>
                          {c.hash.slice(0, 7)}
                        </span>
                      </div>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {c.authorName} · {new Date(c.date).toLocaleString()}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {showShare && (
        <div className="modal-backdrop" onClick={() => setShowShare(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="serif">Share project</h2>
            {canManage && (
              <form className="row" onSubmit={inviteMember}>
                <input className="field" style={{ flex: 1, minWidth: 140 }} value={inviteLogin} onChange={(e) => setInviteLogin(e.target.value)} placeholder="GitHub username" />
                <select className="field" style={{ width: 110 }} value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'editor' | 'viewer')}>
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button type="submit" className="btn primary">
                  Invite
                </button>
              </form>
            )}
            <div className="stack">
              {members.map((m) => (
                <div className="row" key={m.userId} style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{m.name}</strong> <span className="muted">@{m.login}</span> <span className="chip">{m.role}</span>
                    {m.status === 'pending' && <span className="chip violet">pending</span>}
                  </div>
                  {canManage && m.role !== 'owner' && (
                    <button type="button" className="btn danger sm" onClick={() => void revoke(m.userId)}>
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
            {canManage && (
              <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>Show link</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      View and present only without signing in, without editing or commenting.
                    </div>
                  </div>
                  <button type="button" className="btn sm" onClick={() => void toggleShowLink(!showLinkUrl)}>
                    {showLinkUrl ? 'Disable' : 'Enable'}
                  </button>
                </div>
                {showLinkUrl && (
                  <div className="row">
                    <input className="field mono" style={{ flex: 1 }} readOnly value={showLinkUrl} />
                    <button type="button" className="btn sm" onClick={() => void copyText(showLinkUrl).catch((err: Error) => setError(err.message))}>
                      Copy
                    </button>
                    <button type="button" className="btn sm" onClick={() => void toggleShowLink(true, true)}>
                      Rotate
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setShowShare(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {showUpgrade && (
        <div className="modal-backdrop" onClick={() => setShowUpgrade(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="serif">Upgrade theme to {currentThemeVersion}</h2>
            <p className="muted" style={{ margin: 0 }}>
              A Version History snapshot is saved before upgrading, legacy classes from GLOSSARY.md are migrated, and tex.js is regenerated.
            </p>
            {upgradeHits.length ? (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {upgradeHits.map((h) => (
                  <li key={h.rule}>
                    {h.rule} ({h.count})
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                No legacy class migrations needed. Only the pinned theme version will update.
              </p>
            )}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setShowUpgrade(false)}>
                Cancel
              </button>
              <button type="button" className="btn primary" onClick={confirmUpgrade}>
                Upgrade now
              </button>
            </div>
          </div>
        </div>
      )}

      {showTransfer && (
        <div className="modal-backdrop" onClick={() => setShowTransfer(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="serif">Copy slide from another project</h2>
            <p className="muted" style={{ margin: 0 }}>
              Referenced media, TikZ figures, CSV data files, BibTeX entries, and LaTeX macros transfer automatically.
            </p>
            {otherProjects.length === 0 ? (
              <p className="muted">No other projects available.</p>
            ) : (
              <>
                <select className="field" value={sourceProjectId} disabled={copying} onChange={(e) => void loadCopySourceSlides(e.target.value)}>
                  {otherProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
                <div className="stack" style={{ maxHeight: 280, overflowY: 'auto' }}>
                  {slidesLoading && <p className="muted">Loading slides…</p>}
                  {sourceSlides.map((s) => (
                    <div className="row" key={s.index} style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                      <span>
                        {s.index + 1}. {s.heading}
                      </span>
                      <button type="button" className="btn primary sm" disabled={slidesLoading || copying} onClick={() => void copySlideIntoDeck(s.html)}>
                        {copying ? 'Copying…' : 'Copy slide'}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setShowTransfer(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
