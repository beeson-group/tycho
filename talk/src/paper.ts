const INCHES = { in: 1, mm: 1 / 25.4, cm: 1 / 2.54 };
const LONG_SIDE = 1920;
const LONGEST = 200;
const PRINTED_RATIO = 2;
const CANVAS_SIDE = 8192;

export type Paper = { width: number; height: number; unit: keyof typeof INCHES };

export function parsePaper(value: string | null | undefined): Paper | null {
  const m = /^\s*(\d+(?:\.\d+)?)(in|mm|cm)\s+(\d+(?:\.\d+)?)\2\s*$/.exec(value ?? '');
  if (!m) return null;
  const unit = m[2] as Paper['unit'], width = Number(m[1]), height = Number(m[3]);
  const fits = (side: number) => side * INCHES[unit] >= 1 && side * INCHES[unit] <= LONGEST;
  return fits(width) && fits(height) ? { width, height, unit } : null;
}

export const paperText = (p: Paper): string => `${p.width}${p.unit} ${p.height}${p.unit}`;

export const paperOf = (body: HTMLElement): Paper | null => parsePaper(body.dataset.paper);

export function slideSizeOf(p: Paper): { width: number; height: number } {
  const scale = LONG_SIDE / Math.max(p.width, p.height);
  return { width: Math.round(p.width * scale), height: Math.round(p.height * scale) };
}

export function printStyle(p: Paper): string {
  const { width } = slideSizeOf(p);
  const scale = (p.width * INCHES[p.unit] * 96) / width;
  return `@page { size: ${paperText(p)}; margin: 0; }
html.reveal-print body { width: ${p.width}${p.unit} !important; height: ${p.height}${p.unit} !important; }
html.reveal-print .reveal .slides .pdf-page { width: ${p.width}${p.unit} !important; height: ${p.height}${p.unit} !important; }
html.reveal-print .reveal .slides .pdf-page > section { transform: scale(${scale}) !important; transform-origin: 0 0 !important; }`;
}

const isPrinted = () => /print-pdf/.test(location.search) || !!window.Reveal?.isPrintView?.();

export function pixelRatio(shown: { width: number; height: number }): number {
  const ratio = devicePixelRatio || 1;
  if (!paperOf(document.body)) return ratio;
  return Math.min(Math.max(ratio, isPrinted() ? PRINTED_RATIO : 0), CANVAS_SIDE / Math.max(shown.width, shown.height));
}
