import { placeable } from '../../layout.mjs';
import type { App } from '../app.ts';
import { applyEntry, slideBackdrop } from '../commands/backdrop.ts';
import { placeFigure, placeText } from '../commands/insert.ts';
import type { Point } from '../commands/place.ts';
import { BOTH, insertReady, preparePdf, replacePdf, replaceReady, type Ready } from './actions.ts';
import { hint, targetAt, unhint, type Target } from './drop.ts';
import { pdfBytes } from './pdf.ts';
import { kindOf } from './store.ts';

export type TreeHooks = {
  insert(path: string, near: string[], at: Point | null): Promise<void>;
  hint(path: string, at: Point | null): void;
};

type Placed = NonNullable<ReturnType<typeof placeable>>;

const NOUNS: Record<Placed, string> = {
  image: 'Image',
  pdf: 'Image',
  video: 'Video',
  tikz: 'TikZ Figure',
  backdrop: 'Backdrop',
  scene: 'Scene',
};
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const stemOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');

function targetOf(app: App, kind: Placed, at: Point): Target | null {
  const t = targetAt(app, at.x, at.y);
  if (!t || kind === 'image' || kind === 'pdf' || kind === 'video') return t;
  return kind === 'backdrop' || 'replace' in t ? { add: app.current()! } : t;
}

function twinsOf(path: string, near: string[]): [string, string] | undefined {
  const m = /^(.*)-(dark|light)(\.[^./]+)$/.exec(path);
  const other = m && `${m[1]}-${m[2] === 'dark' ? 'light' : 'dark'}${m[3]}`;
  if (!m || !other || !near.includes(other)) return undefined;
  return m[2] === 'dark' ? [path, other] : [other, path];
}

async function readyOf(app: App, kind: Placed, path: string, near: string[]): Promise<Ready | null> {
  if (kind === 'pdf') {
    const bytes = await pdfBytes(path);
    if (!bytes) return null;
    const pdf = await preparePdf(app, bytes, 1, BOTH, { path });
    return {
      kind: 'image',
      file: pdf.renders[0].file,
      poster: null,
      problem: null,
      pdf,
    };
  }
  if (kind === 'video') {
    const poster = near.find((p) => folderOf(p) === folderOf(path) && stemOf(p) === stemOf(path) && kindOf({ type: '', name: p }) === 'image');
    return {
      kind: 'video',
      file: { path },
      poster: poster ? { path: poster } : null,
      problem: null,
    };
  }
  const twins = twinsOf(path, near);
  return {
    kind: 'image',
    file: { path: twins?.[0] ?? path },
    poster: null,
    problem: null,
    twins,
  };
}

async function sceneOf(path: string): Promise<string> {
  const response = await fetch(new URL(path, document.baseURI).href).catch(() => null);
  if (!response?.ok) throw new Error(`${path} could not be read`);
  const viewer = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('tycho-viewer');
  if (!viewer) throw new Error(`${path} does not contain a tycho-viewer`);
  return viewer.outerHTML;
}

async function insert(app: App, path: string, near: string[], at: Point | null): Promise<void> {
  unhint();
  if (app.readOnly) throw new Error('View only');
  const kind = placeable(path);
  if (!kind) throw new Error(`${path} cannot go onto a slide`);
  if (!app.current() || !app.pairing?.root) return;
  const t = at ? targetOf(app, kind, at) : null;
  if (at && !t) return;
  const fill = t && 'fill' in t ? t.fill : null;
  const point = t && 'add' in t ? at : null;
  if (kind === 'backdrop')
    return applyEntry(app, {
      key: path,
      name: path,
      attrs: { 'data-trajectories': path },
      motion: {},
      view: null,
      size: null,
    });
  if (kind === 'tikz') return void (await placeFigure(app, stemOf(path), fill, point));
  if (kind === 'scene') return void (await placeText(app, await sceneOf(path), 'Insert Scene', fill, point));
  if (t && 'replace' in t && kind === 'pdf' && t.replace instanceof HTMLImageElement) {
    const bytes = await pdfBytes(path);
    return bytes ? replacePdf(app, t.replace, bytes, { path }) : undefined;
  }
  const ready = await readyOf(app, kind, path, near);
  if (!ready) return;
  if (t && 'replace' in t) return replaceReady(app, t.replace, ready);
  await insertReady(app, [ready], fill, point);
}

export function treeHooks(app: App): TreeHooks {
  return {
    insert: (path, near, at) => app.history.expect(() => insert(app, path, near, at)),
    hint(path, at) {
      const kind = placeable(path);
      const t = kind && at ? targetOf(app, kind, at) : null;
      if (!kind || !t) return unhint();
      hint(app, t, NOUNS[kind], kind === 'backdrop' ? (slideBackdrop(app) ? 'Replace Backdrop' : 'Add Backdrop') : undefined);
    },
  };
}
