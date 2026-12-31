const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';
const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, Q: 4, T: 2, C: 6, S: 4, Z: 0 };
const GRAIN = 100;

type Place = { sx: number; sy: number; x: number; y: number };
type Run = { glyphs: string; bars: string };

function placed(outer: Place, transform: string | null): Place | null {
  let { sx, sy, x, y } = outer;
  const rest = (transform ?? '').replace(/(translate|scale)\(\s*([^\s,)]+)(?:[\s,]+([^\s,)]+))?\s*\)/g, (_, kind: string, a: string, b?: string) => {
    if (kind === 'translate') {
      x += sx * Number(a);
      y += sy * Number(b ?? 0);
    } else {
      sx *= Number(a);
      sy *= Number(b ?? a);
    }
    return '';
  });
  return rest.trim() || ![sx, sy, x, y].every(Number.isFinite) ? null : { sx, sy, x, y };
}

function scaled(d: string, sx: number, sy: number): string | null {
  let out = '';
  let x = 0, y = 0, startX = 0, startY = 0;
  for (const [, command, list] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
    const size = ARGS[command];
    const args = (list.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    if (size === undefined || (size ? !args.length || args.length % size : args.length)) return null;
    out += command.toLowerCase();
    if (!size) {
      x = startX;
      y = startY;
    }
    for (let i = 0; i < args.length; i += size) {
      let toX = x, toY = y;
      for (let j = 0; j < size; j += 1) {
        const across = command === 'H' || (command !== 'V' && j % 2 === 0);
        const to = Math.round(args[i + j] * (across ? sx : sy) * GRAIN);
        out += `${(to - (across ? x : y)) / GRAIN} `;
        if (across) toX = to;
        else toY = to;
      }
      x = toX;
      y = toY;
      if (command === 'M' && !i) {
        startX = x;
        startY = y;
      }
    }
  }
  return out;
}

const outlines = new WeakMap<Element, Map<string, string | null>>();
const plain = (el: Element, names: string[]) => [...el.attributes].every((a) => a.name === 'transform' || /^data-(c|latex|mml-.*|mjx-.*)$/.test(a.name) || names.includes(a.name));
const numbers = (el: Element, names: string[]) => names.map((name) => Number(el.getAttribute(name) ?? 0));
const idOf = (use: Element) => (use.getAttribute('href') ?? use.getAttributeNS(XLINK, 'href') ?? '').slice(1);

function outlineOf(use: Element, at: Place): string | null {
  const glyph = document.getElementById(idOf(use));
  const place = plain(use, ['id', 'x', 'y', 'href', 'xlink:href']) ? placed(at, use.getAttribute('transform')) : null;
  if (!glyph || !place) return null;
  const [x, y] = numbers(use, ['x', 'y']);
  place.x += x * place.sx;
  place.y += y * place.sy;
  if (glyph.localName === 'use') return outlineOf(glyph, place);
  if (glyph.localName !== 'path' || !plain(glyph, ['id', 'd']) || glyph.hasAttribute('transform')) return null;
  const known = outlines.get(glyph) ?? new Map<string, string | null>();
  outlines.set(glyph, known);
  const key = `${place.sx} ${place.sy}`;
  let outline = known.get(key);
  if (outline === undefined) known.set(key, outline = scaled(glyph.getAttribute('d') ?? '', place.sx, place.sy));
  return outline === null ? null : `M${Math.round(place.x * GRAIN) / GRAIN} ${Math.round(place.y * GRAIN) / GRAIN}${outline}`;
}

function draw(to: Element, run: Run): void {
  for (const d of [run.glyphs, run.bars]) {
    if (!d) continue;
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    to.append(path);
  }
  run.glyphs = run.bars = '';
}

function flatten(from: Element, to: Element, at: Place, run: Run, merged: Set<string>): void {
  for (const el of [...from.children]) {
    const place = placed(at, el.getAttribute('transform'));
    if (place && el.localName === 'g' && plain(el, [])) {
      flatten(el, to, place, run, merged);
      continue;
    }
    if (el.localName === 'use') {
      const outline = outlineOf(el, at);
      if (outline !== null) {
        run.glyphs += outline;
        merged.add(idOf(el));
        continue;
      }
    }
    if (place && el.localName === 'rect' && from.closest('mjx-container') && plain(el, ['x', 'y', 'width', 'height'])) {
      const [x, y, width, height] = numbers(el, ['x', 'y', 'width', 'height']);
      run.bars += `M${place.x + x * place.sx} ${place.y + y * place.sy}h${width * place.sx}v${height * place.sy}h${-width * place.sx}z`;
      continue;
    }
    draw(to, run);
    if (place && el.localName === 'g') {
      const own = { glyphs: '', bars: '' };
      const group = el.cloneNode(false) as Element;
      group.removeAttribute('transform');
      flatten(el, group, place, own, merged);
      draw(group, own);
      to.append(group);
    } else if (at.sx === 1 && at.sy === 1 && !at.x && !at.y) to.append(el);
    else {
      const group = document.createElementNS(SVG, 'g');
      group.setAttribute('transform', `matrix(${at.sx} 0 0 ${at.sy} ${at.x} ${at.y})`);
      group.append(el);
      to.append(group);
    }
  }
}

export function flattenGlyphs(svg: Element): void {
  const flat = document.createElementNS(SVG, 'g');
  const run = { glyphs: '', bars: '' };
  const merged = new Set<string>();
  flatten(svg, flat, { sx: 1, sy: 1, x: 0, y: 0 }, run, merged);
  draw(flat, run);
  svg.replaceChildren(...flat.children);
  for (const use of svg.querySelectorAll('use')) merged.delete(idOf(use));
  for (const glyph of svg.querySelectorAll('defs > [id]')) if (merged.has(glyph.id)) glyph.remove();
}
