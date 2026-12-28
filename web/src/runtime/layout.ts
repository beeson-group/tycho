export type SplitDir = 'row' | 'col';
export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'centre';

export type LayoutLeaf = { kind: 'panel'; id: string };
export type LayoutInset = {
  kind: 'inset';
  a: LayoutNode;
  b: LayoutLeaf;
  at: [number, number];
  size: number;
  portrait?: { at?: [number, number]; size?: number };
};
export type LayoutNode = LayoutLeaf | LayoutInset | { kind: 'split'; dir: SplitDir; ratio: number; a: LayoutNode; b: LayoutNode };

export function panelIds(node: LayoutNode | null): string[] {
  if (!node) return [];
  return node.kind === 'panel' ? [node.id] : [...panelIds(node.a), ...panelIds(node.b)];
}

export function splitAt(node: LayoutNode, targetId: string, newId: string, zone: DropZone): LayoutNode {
  if (node.kind === 'panel') {
    if (node.id !== targetId) return node;
    if (zone === 'centre') return { kind: 'panel', id: newId };
    const fresh: LayoutNode = { kind: 'panel', id: newId };
    const dir: SplitDir = zone === 'left' || zone === 'right' ? 'row' : 'col';
    const first = zone === 'left' || zone === 'top';
    return { kind: 'split', dir, ratio: 0.5, a: first ? fresh : node, b: first ? node : fresh };
  }
  if (node.kind === 'inset')
    return node.b.id === targetId ? { ...node, b: { kind: 'panel', id: newId } } : { ...node, a: splitAt(node.a, targetId, newId, zone) };
  return { ...node, a: splitAt(node.a, targetId, newId, zone), b: splitAt(node.b, targetId, newId, zone) };
}

export function removePanel(node: LayoutNode, id: string): LayoutNode | null {
  if (node.kind === 'panel') return node.id === id ? null : node;
  const a = removePanel(node.a, id);
  const b = removePanel(node.b, id);
  if (!a) return b;
  if (!b) return a;
  if (node.kind === 'inset') return { ...node, a };
  return { ...node, a, b };
}

export function setRatio(node: LayoutNode, split: LayoutNode, ratio: number): LayoutNode {
  if (node === split && node.kind === 'split') return { ...node, ratio };
  if (node.kind === 'panel') return node;
  if (node.kind === 'inset') return { ...node, a: setRatio(node.a, split, ratio) };
  return { ...node, a: setRatio(node.a, split, ratio), b: setRatio(node.b, split, ratio) };
}

export function panelAreas(node: LayoutNode, area = 1): { id: string; area: number }[] {
  if (node.kind === 'panel') return [{ id: node.id, area }];
  if (node.kind === 'inset') return [...panelAreas(node.a, area), { id: node.b.id, area: 0 }];
  return [...panelAreas(node.a, area * node.ratio), ...panelAreas(node.b, area * (1 - node.ratio))];
}

export function zoneFor(x: number, y: number, w: number, h: number): DropZone {
  const fx = x / Math.max(1, w);
  const fy = y / Math.max(1, h);
  const edge = 0.28;
  const d = [
    { zone: 'left' as DropZone, v: fx },
    { zone: 'right' as DropZone, v: 1 - fx },
    { zone: 'top' as DropZone, v: fy },
    { zone: 'bottom' as DropZone, v: 1 - fy },
  ].sort((p, q) => p.v - q.v)[0];
  return d.v < edge ? d.zone : 'centre';
}

export function isLayoutNode(v: unknown): v is LayoutNode {
  if (!v || typeof v !== 'object') return false;
  const n = v as Record<string, unknown>;
  if (n.kind === 'panel') return typeof n.id === 'string';
  if (n.kind === 'inset') return Array.isArray(n.at) && typeof n.size === 'number' && isLayoutNode(n.a) && isLayoutNode(n.b) && n.b.kind === 'panel';
  if (n.kind === 'split') {
    return (n.dir === 'row' || n.dir === 'col') && typeof n.ratio === 'number' && isLayoutNode(n.a) && isLayoutNode(n.b);
  }
  return false;
}
