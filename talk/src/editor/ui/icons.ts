import { EDITOR_GLYPHS, GLYPHS, type Glyph, HOUSE, ICON_LINE_WIDTH, PEOPLE, TABLE, glyphSvg } from '../../../../web/src/runtime/icons.ts';
import { shapePath } from '../../shapes.ts';
import { TEX } from '../../shared-icons.ts';

const ICONS: Record<string, Glyph> = {
  ...EDITOR_GLYPHS,
  undo: GLYPHS.undo, redo: GLYPHS.redo, trash: GLYPHS.bin, image: GLYPHS.image, play: GLYPHS.play, pause: GLYPHS.pause, contrast: GLYPHS.contrast,
  'chevron-down': GLYPHS.chevronDown, 'chevron-left': GLYPHS.chevronLeft, 'chevron-right': GLYPHS.chevronRight, close: GLYPHS.x, plus: GLYPHS.plus,
  lock: GLYPHS.lock, reset: GLYPHS.rotateCcw, search: GLYPHS.magnifier, settings: GLYPHS.settings, pencil: GLYPHS.pencil,
  home: HOUSE, people: PEOPLE, table: TABLE, formula: TEX, layers: GLYPHS.layers, library: GLYPHS.library,
  'eye-off': GLYPHS.eyeOff, stop: GLYPHS.stop,
  dots: { d: [], filled: ['M4 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', 'M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0', 'M17 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0'] },
  grip: { d: [], filled: ['M8 6a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M8 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M8 18a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0', 'M13.4 6a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M13.4 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M13.4 18a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0'] },
  bullets: { d: ['M9 6h11', 'M9 12h11', 'M9 18h11'], filled: ['M3.7 6a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0', 'M3.7 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0', 'M3.7 18a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0'] },
  numbers: { d: ['M10 6h10', 'M10 12h10', 'M10 18h10', 'M4 4.5l1.5-.8V9', 'M4 9h3', 'M4 15.6c0-1.6 2.8-1.7 2.8 0 0 1.200-2.800 2-2.800 3.900h3'] },
  'corner-small': { d: ['M5 17V9a2 2 0 0 1 2-2h12'] }, 'corner-medium': { d: ['M5 17v-4a6 6 0 0 1 6-6h8'] }, 'corner-large': { d: ['M5 17a10 10 0 0 1 10-10h4'] },
  theorem: { d: ['M3 9h13.6', 'M3 15h13.6', 'M14 4.8l7.2 7.2-7.2 7.2'] },
  footnote: { d: ['M12.5 10.5V20', 'M12.5 15.25a4.5 4.75 0 1 1-9 0a4.5 4.75 0 1 1 9 0', 'm17 5.6 2.6-1.8v7.4'] },
  last: { d: ['M12 4v11', 'm7 10.5 5 5 5-5', 'M5 20h14'] },
};

const SHAPE_BOXES: Record<string, [number, number]> = {
  rounded: [20, 14], rectangle: [20, 14], ellipse: [20, 14], triangle: [20, 17], arrow: [20, 15],
  'arrow-both': [20, 13], brace: [8, 19], plus: [18, 18], equals: [18, 16],
};
function shapeD(kind: string, w: number, h: number): string {
  const i = ICON_LINE_WIDTH / 2, r = w - i, b = h - i, rx = 3;
  const arc = `a${rx} ${rx} 0 0 1`;
  if (kind === 'rounded') {
    return `M${i + rx} ${i}H${r - rx}${arc} ${rx} ${rx}V${b - rx}${arc}-${rx} ${rx}`
      + `H${i + rx}${arc}-${rx}-${rx}V${i + rx}${arc} ${rx}-${rx}z`;
  }
  const ex = w / 2 - i, ey = h / 2 - i;
  if (kind === 'ellipse') return `M${i} ${h / 2}a${ex} ${ey} 0 1 0 ${2 * ex} 0a${ex} ${ey} 0 1 0-${2 * ex} 0z`;
  return shapePath(kind, w, h, ICON_LINE_WIDTH) || `M${i} ${i}H${r}V${b}H${i}z`;
}

const ITEM_ICONS = new Map<string, string>(Object.entries({
  'insert.text': 'text', 'Insert > Theorem': 'theorem', 'insert.formula': 'formula', 'insert.table': 'table', 'math.inline': 'formula', 'insert.citation': 'library', 'insert.stack': 'layers',
  'Insert > Media': 'image', 'insert.image': 'image', 'insert.video': 'video', 'insert.backdrop': 'orbit', 'insert.file': 'media', 'Insert > TikZ Figure': 'plot', 'insert.qr': 'qr',
  'insert.code': 'code', 'insert.footnote': 'footnote', 'Insert > Shape': 'shape', 'insert.comment': 'comment',
}));
export const setItemIcon = (command: string, name: string): void => void ITEM_ICONS.set(command, name);
export const itemIcon = (command: string): string | undefined => ITEM_ICONS.get(command);

export const hasIcon = (name: string): boolean => name in ICONS || (name.startsWith('shape:') && name.slice(6) in SHAPE_BOXES);

export function icon(name: string, size = 20): SVGSVGElement {
  const box = name.startsWith('shape:') ? SHAPE_BOXES[name.slice(6)] : undefined;
  const svg = glyphSvg(box ? { d: [shapeD(name.slice(6), ...box)] } : ICONS[name] ?? EDITOR_GLYPHS.square);
  if (box) svg.setAttribute('viewBox', `${(box[0] - 24) / 2} ${(box[1] - 24) / 2} 24 24`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.classList.add('beeson-icon');
  return svg;
}
