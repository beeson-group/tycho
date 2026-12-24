export function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type Box = { x: number; y: number; width: number; height: number };

export function uncovered(box: Box, covers: Box[]): string | undefined {
  const cuts = covers
    .map((c) => ({
      left: Math.max(c.x, box.x) - box.x,
      right: Math.min(c.x + c.width, box.x + box.width) - box.x,
      top: Math.max(c.y, box.y) - box.y,
      bottom: Math.min(c.y + c.height, box.y + box.height) - box.y,
    }))
    .filter((c) => c.right - c.left > 1 && c.bottom - c.top > 1);
  if (!cuts.length) return undefined;
  const edges = [...new Set([0, box.height, ...cuts.flatMap((c) => [c.top, c.bottom])])].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [top, bottom] = [edges[i]!, edges[i + 1]!];
    let x = 0;
    for (const c of cuts.filter((c) => c.top <= top && c.bottom >= bottom).sort((a, b) => a.left - b.left)) {
      if (c.left > x) parts.push(`M${x} ${top}H${c.left}V${bottom}H${x}Z`);
      x = Math.max(x, c.right);
    }
    if (x < box.width) parts.push(`M${x} ${top}H${box.width}V${bottom}H${x}Z`);
  }
  return parts.length ? `path('${parts.join('')}')` : 'inset(50%)';
}
