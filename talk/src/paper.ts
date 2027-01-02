const INCHES = { in: 1, mm: 1 / 25.4, cm: 1 / 2.54 };
const LONG_SIDE = 1920;
export const SHORTEST = 1;
export const LONGEST = 200;

export type Paper = { width: number; height: number; unit: keyof typeof INCHES };

export function parsePaper(value: string | null | undefined): Paper | null {
  const m = /^\s*(\d+(?:\.\d+)?)(in|mm|cm)\s+(\d+(?:\.\d+)?)\2\s*$/.exec(value ?? '');
  if (!m) return null;
  const unit = m[2] as Paper['unit'], width = Number(m[1]), height = Number(m[3]);
  const fits = (side: number) => side * INCHES[unit] >= SHORTEST && side * INCHES[unit] <= LONGEST;
  return fits(width) && fits(height) ? { width, height, unit } : null;
}

export const PAPERS: { name: string; paper: string }[] = [
  { name: '48 × 36 in', paper: '48in 36in' },
  { name: '36 × 48 in', paper: '36in 48in' },
  { name: 'A0 Landscape', paper: '1189mm 841mm' },
  { name: 'A0 Portrait', paper: '841mm 1189mm' },
];

export const inInches = (p: Paper): { width: number; height: number } => {
  const inches = (side: number) => Math.round(side * INCHES[p.unit] * 100) / 100;
  return { width: inches(p.width), height: inches(p.height) };
};

export const paperText = (p: Paper): string => `${p.width}${p.unit} ${p.height}${p.unit}`;

export const paperOf = (body: { dataset: Record<string, string | undefined> } | null): Paper | null => parsePaper(body?.dataset.paper);

const PAPER_IN = /(<body\b[^<>]*\sdata-paper=")([^"]*)/;
export const paperIn = (html: string): Paper | null => parsePaper(PAPER_IN.exec(html)?.[2]);
export const withPaper = (html: string, paper: Paper): string => html.replace(PAPER_IN, (_, before: string) => before + paperText(paper));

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
