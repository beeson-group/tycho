import type { Layout } from '../scene.js';

export const SMALLEST_SHARE = 0.1;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Gutter {
  path: string;
  dir: 'row' | 'col';
  rect: Rect;
  outer: Rect;
}

export interface Tiles {
  panels: Map<string, Rect>;
  gutters: Gutter[];
  floating: Set<string>;
}

export function insetRect(node: Extract<Layout, { kind: 'inset' }>, r: Rect): Rect {
  const { at, size } = { ...node, ...(r.h > r.w ? node.portrait : {}) };
  const side = Math.round(size * Math.min(r.w, r.h));
  const within = (from: number, extent: number, share: number) => Math.round(from + Math.min(extent - side, Math.max(0, share * extent - side / 2)));
  return { x: within(r.x, r.w, at[0]!), y: within(r.y, r.h, at[1]!), w: side, h: side };
}

export function tile(layout: Layout, rect: Rect, gutter: number): Tiles {
  const out: Tiles = { panels: new Map(), gutters: [], floating: new Set() };
  const walk = (node: Layout, r: Rect, path: string): void => {
    if (node.kind === 'panel') {
      out.panels.set(node.id, r);
      return;
    }
    if (node.kind === 'inset') {
      walk(node.a, r, `${path}a`);
      out.panels.set(node.b.id, insetRect(node, r));
      out.floating.add(node.b.id);
      return;
    }
    const row = node.dir === 'row';
    const oneSideTakesAll = node.ratio <= 0 || node.ratio >= 1;
    const g = oneSideTakesAll ? 0 : gutter;
    const extent = Math.max(0, (row ? r.w : r.h) - g);
    const a = Math.round(extent * Math.min(1, Math.max(0, node.ratio)));
    const b = extent - a;
    if (row) {
      walk(node.a, { x: r.x, y: r.y, w: a, h: r.h }, `${path}a`);
      if (g > 0) out.gutters.push({ path, dir: node.dir, rect: { x: r.x + a, y: r.y, w: g, h: r.h }, outer: r });
      walk(node.b, { x: r.x + a + g, y: r.y, w: b, h: r.h }, `${path}b`);
    } else {
      walk(node.a, { x: r.x, y: r.y, w: r.w, h: a }, `${path}a`);
      if (g > 0) out.gutters.push({ path, dir: node.dir, rect: { x: r.x, y: r.y + a, w: r.w, h: g }, outer: r });
      walk(node.b, { x: r.x, y: r.y + a + g, w: r.w, h: b }, `${path}b`);
    }
  };
  walk(layout, rect, '');
  return out;
}

export function withRatio(layout: Layout, path: string, ratio: number): Layout {
  if (layout.kind === 'panel') return layout;
  if (layout.kind === 'inset') return { ...layout, a: withRatio(layout.a, path.slice(1), ratio) };
  if (path === '') return { ...layout, ratio };
  return path[0] === 'a' ? { ...layout, a: withRatio(layout.a, path.slice(1), ratio) } : { ...layout, b: withRatio(layout.b, path.slice(1), ratio) };
}
