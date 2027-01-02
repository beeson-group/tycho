import { createHash } from 'node:crypto';
import { closeSync, constants, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { cp, lstat, open, readdir, rm } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { deckFigures, parseFigure } from '../../scripts/figures.mjs';
import { NO_FOLLOW, readChecked } from '../../src/edit/disk.ts';
import { assertSafeProjectPath, editablePath, listProjectTree, ProjectPathError, under, type ProjectFileEntry } from '../../src/edit/files.ts';
import { segmentsOf, servedSegment } from '../../src/edit/http.ts';
import { decodeAttr, LOGO_ATTRS, tokenize } from '../../src/editor/tokens.ts';
import { FOLDERS, inLayout, ROLE_FOLDERS } from '../../src/layout.mjs';
import type { ProjectKind } from '../../src/edit/project.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import type { NewLogos } from './logos.ts';
import { bodyTag, placeFigures, posterSlide, type NewPoster } from './posters.ts';
import { writeProjectMeta } from './themes.ts';

export {
  assertSafeProjectPath,
  deleteProjectFile,
  deleteProjectSubfolder,
  editablePath,
  figureFile,
  listProjectTree,
  makeProjectFolder,
  normalizeRelPath,
  ProjectPathError,
  writeProjectFile,
  type ProjectFileEntry,
} from '../../src/edit/files.ts';
export { renameAllInProject, renameInProject } from '../../src/edit/rename.ts';

const TEXT_EXTS = new Set(['.html', '.tex', '.bib', '.csv', '.tsv', '.txt', '.json', '.svg', '.sty', '.cls', '.md', '.py', '.js', '.mjs', '.ts']);
const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function projectFolder(projectsRoot: string, projectId: string): string {
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new ProjectPathError(404, 'project not found');
  if (!existsSync(projectsRoot)) mkdirSync(projectsRoot, { recursive: true });
  const dir = join(realpathSync.native(projectsRoot), projectId);
  let info;
  try {
    info = lstatSync(dir);
  } catch {
    return dir;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new ProjectPathError(403, 'the project folder is not a folder of the projects root');
  return dir;
}

export function writeSafeProjectFileSync(root: string, relPath: string, text: string, options: { allowMeta?: boolean } = {}): void {
  const { full } = assertSafeProjectPath(root, relPath, { allowCreate: true, ...options });
  const fd = openSync(full, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW, 0o644);
  try {
    writeFileSync(fd, text, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function deckHtml(title: string, mode: 'dark' | 'light', body: string, slides: string): string {
  return `<!doctype html>
<html lang="en" data-theme="${mode}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${titleTag(title)}
<link rel="icon" href="brand/favicon-32x32.png" sizes="32x32" type="image/png">
<link rel="icon" href="brand/favicon-192x192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="brand/apple-touch-icon-180x180.png">
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/vendor/fonts/stix-two-text.css">
<link rel="stylesheet" href="theme/beeson.css">
<script>
try {
  const t = new URLSearchParams(location.search).get('theme') || localStorage.getItem('beeson-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
</script>
<script src="tex.js"></script>
<script src="theme/mathjax-config.js"></script>
<script src="theme/vendor/mathjax/tex-svg.js"></script>
</head>
${body}
<div class="reveal">
<div class="slides">
${slides}
</div>
</div>
<script src="theme/vendor/reveal/reveal.js"></script>
<script src="theme/vendor/reveal/notes.js"></script>
<script src="theme/vendor/reveal/highlight.js"></script>
<script src="theme/vendor/tycho/tycho.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start({});</script>
</body>
</html>
`;
}

export function blankDeckHtml(title: string, ofLab = false): string {
  const safe = escapeHtml(title.trim() || 'Your Title');
  return deckHtml(title, 'dark', '<body>', `<section class="title">
  <div class="backdrop" data-trajectories="brand/transfer.js" data-duration="20" data-cx="-0.84" data-cy="0" data-half="1.128"></div>
  <div class="title-text">
    <h1>${safe}</h1>${ofLab ? '\n    <p class="sub">Beeson Group</p>' : ''}
  </div>
</section>
<section>
  <h2>First slide</h2>
  <p>Start editing here.</p>
</section>`);
}

const NEW_LOGOS = { lockup: 'title-logo', logo: 'slide-logo' } as const;
const newLogoFile = (name: keyof typeof NEW_LOGOS, ext: string): string => `${ROLE_FOLDERS.logo}/${NEW_LOGOS[name]}.${ext}`;

function placeLogos(targetDir: string, logos: NewLogos): void {
  const names = ['lockup', 'logo'] as const;
  const none = names.filter((name) => logos[name] === 'none').map((name) => `no-${name}`);
  const attrs = none.length ? [`class="${none.join(' ')}"`] : [];
  for (const name of names) {
    const own = logos[name];
    if (typeof own === 'string') continue;
    const file = newLogoFile(name, own.ext);
    mkdirSync(join(targetDir, ROLE_FOLDERS.logo), { recursive: true });
    writeFileSync(join(targetDir, file), own.bytes);
    attrs.push(`data-${name}="${file}"`);
  }
  if (!attrs.length) return;
  const deck = join(targetDir, 'index.html');
  writeFileSync(deck, readFileSync(deck, 'utf8').replace(/<body\b/, `<body ${attrs.join(' ')}`), 'utf8');
}

const titleTag = (title: string): string => `<title>${escapeHtml(title.trim() || 'Your Title')}</title>`;
export const withTitle = (html: string, title: string): string => html.replace(/<title>(?:(?!<title>)[\s\S])*?<\/title>/i, () => titleTag(title));

export function initProjectFolder(
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string; template?: 'blank' | 'demo'; poster?: NewPoster; repoRoot: string; logos?: NewLogos; ofLab?: boolean },
): void {
  mkdirSync(targetDir);
  makeFolders(targetDir);
  if (options.template === 'demo' && !options.poster && existsSync(join(options.repoRoot, 'index.html'))) {
    const raw = readFileSync(join(options.repoRoot, 'index.html'), 'utf8');
    const titled = withTitle(raw.replace(' with-logo', ''), options.title);
    writeFileSync(join(targetDir, 'index.html'), titled, 'utf8');
    for (const file of ['preamble.tex', 'references.bib', 'tex.js', ...deckFiles(options.repoRoot, raw)]) {
      const src = join(options.repoRoot, file);
      if (!lstatSync(src, { throwIfNoEntry: false })?.isFile()) continue;
      mkdirSync(dirname(join(targetDir, file)), { recursive: true });
      cpSync(src, join(targetDir, file));
    }
  } else {
    if (options.poster) {
      const { paper } = options.poster;
      const logo = options.logos?.lockup;
      const slide = posterSlide(options.poster, logo === 'none' ? null : logo === undefined || logo === 'default' ? undefined : newLogoFile('lockup', logo.ext));
      writeFileSync(join(targetDir, 'index.html'), deckHtml(options.title, 'light', bodyTag(paper), slide.html), 'utf8');
      placeFigures(options.repoRoot, targetDir, slide);
    } else writeFileSync(join(targetDir, 'index.html'), blankDeckHtml(options.title, options.ofLab), 'utf8');
    writeFileSync(join(targetDir, 'preamble.tex'), '', 'utf8');
    writeFileSync(join(targetDir, 'references.bib'), '', 'utf8');
    writeFileSync(join(targetDir, 'tex.js'), 'window.beesonTex = { macros: {}, references: {} };\n', 'utf8');
  }
  if (options.logos) placeLogos(targetDir, options.logos);
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
  mkdirSync(join(targetDir, '.session'), { recursive: true });
  writeFileSync(createdTreeFile(targetDir), `${JSON.stringify(Object.fromEntries(treePaths(targetDir).map((path) => [path, digestOf(targetDir, path)])))}\n`, 'utf8');
}

const makeFolders = (dir: string): void => {
  for (const folder of FOLDERS) mkdirSync(join(dir, folder), { recursive: true });
};

const LOADED = new Set(['src', 'poster', 'data-pdf', 'data-trajectories', ...LOGO_ATTRS]);

function deckFiles(root: string, html: string): string[] {
  const out = new Set<string>();
  const add = (path: string) => {
    const rel = segmentsOf(path.replace(/[?#].*$/, '').replace(/^\.\//, ''))?.join('/');
    if (rel?.includes('/') && inLayout(rel)) out.add(rel);
  };
  for (const t of tokenize(html)) {
    if (t.type !== 'start') continue;
    for (const a of t.attrs) if (LOADED.has(a.name) && a.value !== null) add(decodeAttr(a.value).trim());
  }
  for (const { name } of deckFigures(html) as { name: string | null }[]) {
    if (!name || !/^[\w-]+$/.test(name)) continue;
    add(`${ROLE_FOLDERS.tikz}/${name}.tex`);
    add(`${ROLE_FOLDERS.tikz}/${name}.js`);
    const script = join(root, ROLE_FOLDERS.tikz, `${name}.js`);
    const text = lstatSync(script, { throwIfNoEntry: false })?.isFile() ? readFileSync(script, 'utf8') : null;
    const figure = text === null ? null : (parseFigure(text, name) as { inputs?: unknown } | null);
    for (const input of Array.isArray(figure?.inputs) ? figure.inputs : []) if (typeof input === 'string') add(input);
  }
  return [...out];
}

const OUTSIDE_TREE = new Set(['.git', '.session', '.slides-sync', '.gitignore', '.DS_Store']);
const createdTreeFile = (root: string): string => join(root, '.session', 'created.json');

const treePaths = (root: string, rel = ''): string[] =>
  readdirSync(join(root, rel), { withFileTypes: true }).flatMap((entry) => {
    if (OUTSIDE_TREE.has(entry.name)) return [];
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    return entry.isDirectory() ? treePaths(root, path) : [path];
  });

const digestOf = (root: string, path: string): string =>
  lstatSync(join(root, path)).isFile() ? createHash('sha256').update(readFileSync(join(root, path))).digest('hex') : 'not a file';

export function untouchedCreatedFiles(root: string): string[] | null {
  let created: Record<string, string>;
  try {
    created = JSON.parse(readFileSync(createdTreeFile(root), 'utf8'));
  } catch {
    return null;
  }
  const paths = treePaths(root);
  if (paths.length !== Object.keys(created).length || paths.some((path) => !created[path] || created[path] !== digestOf(root, path))) return null;
  return paths;
}

export function forgetCreatedTree(root: string): void {
  rmSync(createdTreeFile(root), { force: true });
}

const SKIPPED_IN_COPY = new Set(['project.json', 'check', 'slides.pdf', 'slides.pptx']);

export async function duplicateProjectFolder(
  sourceDir: string,
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string; deck?: Buffer; checkDeck?: DeckCheck },
): Promise<void> {
  if (options.deck) options.checkDeck?.(options.deck.toString('utf8'));
  const deck = options.deck ?? readChecked(join(sourceDir, 'index.html'), options.checkDeck, constants.O_RDONLY | NO_FOLLOW);
  mkdirSync(targetDir);
  for (const name of readdirSync(sourceDir)) {
    if (!servedSegment(name) || SKIPPED_IN_COPY.has(name)) continue;
    const from = join(sourceDir, name);
    if (lstatSync(from).isSymbolicLink()) continue;
    await cp(from, join(targetDir, name), { recursive: true, filter: (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === false });
  }
  writeFileSync(join(targetDir, 'index.html'), deck);
  makeFolders(targetDir);
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
}

export const mediaFile = (rel: string): boolean => under(rel, [ROLE_FOLDERS.image, ROLE_FOLDERS.video, 'media']);

export async function listProjectFiles(root: string): Promise<ProjectFileEntry[]> {
  return (await listProjectTree(root)).files;
}

export async function projectSizeBytes(root: string): Promise<number> {
  const walk = async (dir: string): Promise<number> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const sizes = await Promise.all(
      entries.map(async (entry) => {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.isSymbolicLink()) return 0;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return entry.isFile() ? ((await lstat(full).catch(() => null))?.size ?? 0) : 0;
      }),
    );
    return sizes.reduce((sum, size) => sum + size, 0);
  };
  return walk(root);
}

export async function statProjectFile(root: string, relPath: string): Promise<{ full: string; rel: string; size: number; isText: boolean } | null> {
  const rel = editablePath(relPath);
  if (!rel) return null;
  try {
    const { full } = assertSafeProjectPath(root, rel);
    const info = lstatSync(full);
    if (!info.isFile()) return null;
    return { full, rel, size: info.size, isText: TEXT_EXTS.has(extname(rel).toLowerCase()) };
  } catch (e) {
    if (e instanceof ProjectPathError) return null;
    throw e;
  }
}

export async function readProjectFile(root: string, relPath: string, maxBytes = Infinity): Promise<{ bytes: Buffer; isText: boolean } | null> {
  const found = await statProjectFile(root, relPath);
  if (!found) return null;
  if (found.size > maxBytes) throw new ProjectPathError(413, 'the file is too large to be read here, download it with raw=1');
  const handle = await open(found.full, constants.O_RDONLY | NO_FOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > maxBytes) throw new ProjectPathError(413, 'the file is too large to be read here, download it with raw=1');
    return { bytes: await handle.readFile(), isText: found.isText };
  } finally {
    await handle.close();
  }
}

export const readOnlyNoFollow = constants.O_RDONLY | NO_FOLLOW;

export async function deleteProjectFolder(dir: string): Promise<void> {
  let info;
  try {
    info = lstatSync(dir);
  } catch {
    return;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new ProjectPathError(403, 'the project folder is not a folder of the projects root');
  await rm(dir, { recursive: true, force: true });
}
