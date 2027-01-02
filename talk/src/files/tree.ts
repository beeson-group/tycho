import { FOLDERS, ROLE_FOLDERS, ROOT_FILES, SRC_FOLDERS, folderOf, folderRefusal, inLayout, isWritten, outsideLayout, writtenRefusal } from '../layout.mjs';

export type TreeNode = { name: string; path: string; folder: boolean; fixed: boolean; size: number; children: TreeNode[] };
export type Outcome = { path: string; error?: undefined } | { error: string; path?: undefined };

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
const hidden = (path: string, folder: boolean) => isWritten(folder ? `${path}/_` : path);
const FIXED: string[] = [...FOLDERS, ...SRC_FOLDERS.map((name) => `src/${name}`)];

export const pdfSlug = (path: string): string =>
  baseName(path)
    .replace(/\.pdf$/i, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '');

const TAILS = ['', '-page-\\d+'].flatMap((page) => ['', '-(?:[a-z0-9]{4}|\\d+)'].map((more) => new RegExp(`${page}-(?:dark|light)${more}\\.png$`)));

export function renderTail(path: string, pdfs: Set<string>): string | null {
  if (parentOf(path) !== ROLE_FOLDERS.image) return null;
  const name = baseName(path);
  for (const pattern of TAILS) {
    const tail = pattern.exec(name)?.[0];
    if (tail && pdfs.has(pdfSlug(name.slice(0, -tail.length)))) return tail;
  }
  return null;
}

export function treeOf(files: { path: string; size: number }[], folders: string[]): TreeNode[] {
  const top: TreeNode = { name: '', path: '', folder: true, fixed: true, size: 0, children: [] };
  const nodes = new Map<string, TreeNode>([['', top]]);
  const folder = (path: string): TreeNode => {
    const known = nodes.get(path);
    if (known) return known;
    const node: TreeNode = { name: baseName(path), path, folder: true, fixed: FIXED.includes(path), size: 0, children: [] };
    nodes.set(path, node);
    folder(parentOf(path)).children.push(node);
    return node;
  };
  for (const path of FIXED) folder(path);
  for (const path of folders) if (!hidden(path, true)) folder(path);
  const pdfs = new Set(files.filter((file) => /\.pdf$/i.test(file.path)).map((file) => pdfSlug(file.path)));
  for (const { path, size } of files) {
    if (hidden(path, false) || renderTail(path, pdfs) !== null) continue;
    folder(parentOf(path)).children.push({ name: baseName(path), path, folder: false, fixed: !path.includes('/'), size, children: [] });
  }
  const rank = (n: TreeNode) => {
    if (!n.fixed || n.path.split('/').length > 2) return Infinity;
    return n.folder ? FIXED.indexOf(n.path) : (ROOT_FILES as readonly string[]).indexOf(n.path);
  };
  const order = (list: TreeNode[]) => {
    list.sort((a, b) => Number(b.folder) - Number(a.folder) || rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const n of list) order(n.children);
  };
  order(top.children);
  return top.children;
}

const fileRefusal = (path: string) => (!inLayout(path) ? outsideLayout(path) : isWritten(path) ? writtenRefusal(path) : null);

export function dropped(name: string, folder: string | null): Outcome {
  const target = folder ?? folderOf(name);
  if (target === null) return { error: `Choose a folder for ${name}` };
  const path = join(target, name);
  const error = fileRefusal(path);
  return error ? { error } : { path };
}

export function droppedFolder(name: string, folder: string | null): Outcome {
  if (folder === null) return { error: `Choose a folder for ${name}` };
  const path = join(folder, name);
  const error = FIXED.includes(path) ? null : folderRefusal(path);
  return error ? { error } : { path };
}

export function made(folder: string, name: string, isFolder: boolean): Outcome {
  const clean = name.trim();
  if (!clean) return { error: 'Type a name' };
  if (clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') return { error: 'A name has no /' };
  if (!isFolder) return dropped(clean, folder || null);
  const path = join(folder, clean);
  const error = folderRefusal(path);
  return error ? { error } : { path };
}

export function moved(path: string, folder: string, isFolder: boolean): Outcome {
  const to = join(folder, baseName(path));
  if (isFolder && (folder === path || folder.startsWith(`${path}/`))) return { error: `${path} cannot be moved into itself` };
  const error = isFolder ? (folderRefusal(path) ?? folderRefusal(to)) : fileRefusal(to);
  return error ? { error } : { path: to };
}

export function renamed(path: string, name: string, isFolder: boolean): Outcome {
  const refused = isFolder ? folderRefusal(path) : null;
  if (refused) return { error: refused };
  const parent = parentOf(path);
  return parent || isFolder ? made(parent, name, isFolder) : { error: `${path} is fixed` };
}

export type Kind = 'deck' | 'text' | 'image' | 'video' | 'pdf' | 'other';
const KINDS: [Kind, string[]][] = [
  ['text', ['tex', 'bib', 'sty', 'cls', 'csv', 'tsv', 'txt', 'json', 'md', 'py', 'js', 'mjs', 'ts', 'html']],
  ['image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg']],
  ['video', ['mp4', 'm4v', 'webm', 'mov']],
  ['pdf', ['pdf']],
];

export function kindOf(path: string): Kind {
  if (path === 'index.html') return 'deck';
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return KINDS.find(([, exts]) => path.includes('.') && exts.includes(ext))?.[0] ?? 'other';
}

const ICONS: [string, string[]][] = [
  ['tex', ['tex', 'sty', 'cls']],
  ['bib', ['bib']],
  ['table', ['csv', 'tsv']],
  ['html', ['html', 'htm']],
  ['css', ['css']],
  ['js', ['js', 'mjs', 'cjs']],
  ['python', ['py']],
  ['code', ['ts', 'sh', 'jl', 'm', 'ipynb', 'json']],
];

export function iconOf(path: string, folder: boolean): string {
  if (folder) return FIXED.includes(path) ? `folder-${baseName(path)}` : 'folder';
  const kind = kindOf(path);
  if (kind !== 'text' && kind !== 'other') return kind;
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return ICONS.find(([, exts]) => path.includes('.') && exts.includes(ext))?.[0] ?? 'file';
}
