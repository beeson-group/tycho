export const ROOT_FILES = ['index.html', 'preamble.tex', 'references.bib'];

export const FOLDERS = ['figures', 'videos', 'tikz', 'data', 'src'];

export const SRC_FOLDERS = ['demos', 'backdrops', 'tycho', 'vendor'];

export const ROLE_FOLDERS = Object.freeze({
  image: 'figures',
  pdf: 'figures',
  video: 'videos',
  poster: 'videos',
  tikz: 'tikz',
  table: 'data',
  backdrop: 'src/backdrops',
  scene: 'src/tycho',
  demo: 'src/demos',
  vendor: 'src/vendor',
  font: 'src/vendor',
});

const EXTENSIONS = {
  figures: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'pdf'],
  videos: ['mp4', 'm4v', 'webm', 'mov', 'ogv'],
  tikz: ['tex', 'sty'],
  data: ['csv', 'tsv', 'dat', 'txt', 'json', 'npy', 'npz', 'h5', 'mat'],
  'src/vendor': ['woff', 'woff2', 'ttf', 'otf'],
  'src/tycho': ['html'],
  src: ['js', 'mjs', 'ts', 'py', 'ipynb', 'jl', 'm', 'sh'],
};

const WRITTEN_FOLDERS = ['theme', 'brand', 'styles', 'check'];

export function folderOf(name) {
  if (ROOT_FILES.includes(name)) return '';
  const dot = name.lastIndexOf('.');
  if (dot < 1) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return Object.entries(EXTENSIONS).find(([, extensions]) => extensions.includes(extension))?.[0] ?? null;
}

export function inLayout(path) {
  if (path.includes('\\')) return false;
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false;
  if (parts.length === 1) return ROOT_FILES.includes(path);
  if (!FOLDERS.includes(parts[0])) return false;
  return !(parts[0] === 'src' && parts[1] === 'demos' && parts.length > 3);
}

export function isWritten(path) {
  const parts = path.split('/');
  if (parts.length === 1) return path === 'tex.js' || path === 'project.json';
  if (WRITTEN_FOLDERS.includes(parts[0])) return true;
  return parts.length === 2 && parts[0] === 'tikz' && parts[1].endsWith('.js');
}

export function outsideLayout(path) {
  const named = FOLDERS.map((folder) => `${folder}/`);
  return `${path} is not in ${named.slice(0, -1).join(', ')}, or ${named.at(-1)}`;
}

/** @param {string} path @returns {string | null} */
export function folderRefusal(path) {
  const parts = path.split('/');
  const fixed = parts.length === 1 ? FOLDERS : parts.length === 2 && parts[0] === 'src' ? SRC_FOLDERS : [];
  if (/** @type {readonly string[]} */ (fixed).includes(parts.at(-1) ?? '')) return `${path}/ is fixed`;
  if (parts[0] === 'src' && parts[1] === 'demos' && parts.length > 2 && inLayout(path)) return 'A demo is one file in src/demos/';
  return parts.length > 1 && inLayout(`${path}/x`) ? null : outsideLayout(path);
}

/** @param {string} path @returns {'image' | 'pdf' | 'video' | 'tikz' | 'backdrop' | 'scene' | null} */
export function placeable(path) {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const of = (/** @type {string} */ folder) => EXTENSIONS.find(([f]) => f === folder)?.[1] ?? [];
  if (parts[0] === 'figures' && parts.length > 1) return extension === 'pdf' ? 'pdf' : of('figures').includes(extension) ? 'image' : null;
  if (parts[0] === 'videos' && parts.length > 1) return of('videos').includes(extension) ? 'video' : null;
  if (parts[0] === 'tikz' && parts.length === 2) return extension === 'tex' && /^[\w-]+\.tex$/i.test(name) ? 'tikz' : null;
  if (parts[0] === 'src' && parts[1] === 'backdrops' && parts.length > 2) return extension === 'js' ? 'backdrop' : null;
  if (parts[0] === 'src' && parts[1] === 'tycho' && parts.length > 2) return extension === 'html' ? 'scene' : null;
  return null;
}
