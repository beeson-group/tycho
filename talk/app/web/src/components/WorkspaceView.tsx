import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, type ExportJob, type FileEntry, type Member, type Project } from '../api.ts';
import { getOfflineProjectIds, markRecentlyOpened, setProjectOffline } from '../offline.ts';

type Props = {
  projectId: string;
  onBack: () => void;
};

type DrawerKind = null | 'files' | 'exports' | 'git';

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

export function WorkspaceView({ projectId, onBack }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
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
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState('');
  const [frameKey, setFrameKey] = useState(0);

  const canEdit = project ? project.role === 'admin' || project.role === 'owner' || project.role === 'editor' : false;
  const canManage = project ? project.role === 'admin' || project.role === 'owner' : false;

  const loadMeta = async () => {
    try {
      const res = await api.getProject(projectId);
      setProject(res.project);
      setUpgradeAvailable(res.upgradeAvailable);
      setCurrentThemeVersion(res.currentThemeVersion);
      setSizeWarning(res.sizeWarning);
      setShowLinkUrl(res.project.showLinkEnabled && res.project.showLinkToken ? `${window.location.origin}/s/${res.project.showLinkToken}/` : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open project');
    }
  };

  useEffect(() => {
    markRecentlyOpened(projectId);
    void loadMeta();
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type === 'slides:share') void openShare();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [projectId]);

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
    setSelectedFile(path);
    setFileDirty(false);
    try {
      const res = await api.readFile(projectId, path);
      setFileIsText(res.isText);
      setFileText(res.text ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read file');
    }
  };

  const saveFile = async () => {
    if (!selectedFile || !canEdit) return;
    try {
      await api.writeFile(projectId, selectedFile, fileText);
      setFileDirty(false);
      setStatusNote(`Saved ${selectedFile}`);
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save file');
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
      await loadMeta();
      setFrameKey((k) => k + 1);
      setStatusNote(`Upgraded theme to ${currentThemeVersion}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Theme upgrade failed');
    }
  };

  const openTransfer = async () => {
    setShowTransfer(true);
    try {
      const dash = await api.dashboard();
      const others = dash.projects.filter((p) => p.id !== projectId);
      setOtherProjects(others);
      if (others.length && !sourceProjectId) {
        setSourceProjectId(others[0].id);
        const deck = await api.readFile(others[0].id, 'index.html');
        setSourceSlides(extractSlides(deck.text ?? ''));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load projects for slide copy');
    }
  };

  const selectTransferSource = async (id: string) => {
    setSourceProjectId(id);
    try {
      const deck = await api.readFile(id, 'index.html');
      setSourceSlides(extractSlides(deck.text ?? ''));
    } catch {
      setSourceSlides([]);
    }
  };

  const copySlideIntoDeck = async (slideHtml: string) => {
    if (!sourceProjectId || !canEdit) return;
    try {
      const transferred = await api.transferSlide(projectId, sourceProjectId, slideHtml);
      const current = await api.readFile(projectId, 'index.html');
      const deckText = current.text ?? '';
      const marker = '</div>\n  </div>';
      const at = deckText.lastIndexOf('</div>');
      const slidesClose = deckText.includes(marker) ? deckText.indexOf(marker) : deckText.lastIndexOf('</section>') + '</section>'.length;
      const insertAt = slidesClose > 0 ? slidesClose : at;
      const updated = `${deckText.slice(0, insertAt)}\n${transferred.slideHtml}\n${deckText.slice(insertAt)}`;
      await api.writeFile(projectId, 'index.html', updated);
      setShowTransfer(false);
      setStatusNote(`Copied slide (${transferred.copiedMedia.length} media, ${transferred.copiedFigures.length} figures, ${transferred.addedCitations.length} citations, ${transferred.addedMacros.length} macros)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Slide copy failed');
    }
  };

  const openExports = async () => {
    setDrawer(drawer === 'exports' ? null : 'exports');
    try {
      const res = await api.listExports(projectId);
      setExportJobs(res.jobs);
    } catch {}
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
    const next = await setProjectOffline(projectId, !offline);
    setOffline(next.has(projectId));
  };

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
        {upgradeAvailable && canEdit && (
          <button type="button" className="btn violet sm" onClick={openUpgrade}>
            Upgrade theme
          </button>
        )}
        <button type="button" className="btn sm" onClick={toggleOffline}>
          {offline ? 'Offline ready' : 'Make offline'}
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
        <iframe
          key={frameKey}
          ref={iframeRef}
          className="editor-frame"
          src={`/p/${encodeURIComponent(projectId)}/index.html?edit&session`}
          title={project?.title ?? 'Slides editor'}
          allow="fullscreen; clipboard-read; clipboard-write"
        />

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
                      <button type="button" className="btn primary sm" disabled={!fileDirty} onClick={saveFile}>
                        Save
                      </button>
                    )}
                  </div>
                  <textarea
                    className="code-editor"
                    readOnly={!canEdit}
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
                    src={`/p/${encodeURIComponent(projectId)}/${selectedFile}`}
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
                    <button type="button" className="btn sm" onClick={() => void navigator.clipboard?.writeText(showLinkUrl)}>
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
                <select className="field" value={sourceProjectId} onChange={(e) => void selectTransferSource(e.target.value)}>
                  {otherProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
                <div className="stack" style={{ maxHeight: 280, overflowY: 'auto' }}>
                  {sourceSlides.map((s) => (
                    <div className="row" key={s.index} style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                      <span>
                        {s.index + 1}. {s.heading}
                      </span>
                      <button type="button" className="btn primary sm" onClick={() => void copySlideIntoDeck(s.html)}>
                        Copy slide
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
