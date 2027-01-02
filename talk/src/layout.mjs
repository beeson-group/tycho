export const ROOT_FILES = ['index.html', 'preamble.tex', 'references.bib'];

export const FOLDERS = ['figures', 'videos', 'tikz', 'data', 'src'];

export const SRC_FOLDERS = ['demos', 'backdrops', 'tycho', 'vendor'];

export const LOGO_LABELS = Object.freeze({ lockup: 'Title and closing slides', logo: 'Other slides and QR codes' });
export const DEFAULT_LOGOS = Object.freeze({ lockup: 'Princeton Engineering', logo: 'Beeson Group' });

export const ROLE_FOLDERS = Object.freeze({
  image: 'figures',
  logo: 'figures/logos',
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

export const ENGINE_FOLDER = 'vendor/mp-tikz-wasm';
export const ENGINE_WORKER = 'theme/tex-worker.mjs';

const EXTENSIONS = {
  figures: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'pdf'],
  videos: ['mp4', 'm4v', 'webm', 'mov', 'ogv'],
  tikz: ['tex', 'sty'],
  data: ['csv', 'tsv', 'dat', 'txt', 'json', 'npy', 'npz', 'h5', 'mat'],
  'src/vendor': ['woff', 'woff2', 'ttf', 'otf'],
  'src/tycho': ['html'],
  src: ['js', 'mjs', 'ts', 'py', 'ipynb', 'jl', 'm', 'sh'],
};

export const MEDIA = Object.freeze([...EXTENSIONS.figures, ...EXTENSIONS.videos]);

const REFERENCES = {
  html: ['html', 'htm', 'svg'],
  css: ['css'],
  tex: ['tex', 'sty', 'cls'],
  script: ['js', 'mjs', 'cjs', 'ts'],
  text: ['json', 'ipynb', 'py', 'jl', 'm', 'sh'],
};

export function referenceKind(path) {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return Object.entries(REFERENCES).find(([, extensions]) => extensions.includes(extension))?.[0] ?? null;
}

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

export const writtenRefusal = (path) => `${path} is written by tycho.talk, and is not changed by hand`;

export function outsideLayout(path) {
  const named = FOLDERS.map((folder) => `${folder}/`);
  return `${path} is not in ${named.slice(0, -1).join(', ')}, or ${named.at(-1)}`;
}

export function folderRefusal(path) {
  const parts = path.split('/');
  const fixed = parts.length === 1 ? FOLDERS : parts.length === 2 && parts[0] === 'src' ? SRC_FOLDERS : [];
  if (fixed.includes(parts.at(-1) ?? '')) return `${path}/ is fixed`;
  if (parts[0] === 'src' && parts[1] === 'demos' && parts.length > 2 && inLayout(path)) return 'A demo is one file in src/demos/';
  return parts.length > 1 && inLayout(`${path}/x`) ? null : outsideLayout(path);
}

export function placeable(path) {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (parts[0] === 'figures' && parts.length > 1) return extension === 'pdf' ? 'pdf' : EXTENSIONS.figures.includes(extension) ? 'image' : null;
  if (parts[0] === 'videos' && parts.length > 1) return EXTENSIONS.videos.includes(extension) ? 'video' : null;
  if (parts[0] === 'tikz' && parts.length === 2) return extension === 'tex' && /^[\w-]+\.tex$/i.test(name) ? 'tikz' : null;
  if (parts[0] === 'src' && parts[1] === 'backdrops' && parts.length > 2) return extension === 'js' ? 'backdrop' : null;
  if (parts[0] === 'src' && parts[1] === 'tycho' && parts.length > 2) return extension === 'html' ? 'scene' : null;
  return null;
}
