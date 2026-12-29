import type { TextRun } from './paint.js';

export interface PanelLabel {
  text: string | readonly TextRun[];
  x: number;
  y: number;
  align?: 'start' | 'center' | 'end';
  rotate?: boolean;
  kind?: 'tick' | 'title';
  opacity?: number;
}

export interface Colorbar {
  label: string;
  gradient: string;
  stops: [number, string][];
  lo: number;
  hi: number;
  marker: number | null;
  band: [number, number] | null;
  seek?: { set: string; trajectory: number; channel: string } | null;
}

export function colorbarLabel(label: string, unit: string | undefined): string {
  return unit ? `${label} [${unit}]` : label;
}

export function mergeColorbars(bars: readonly Colorbar[]): Colorbar[] {
  const out = new Map<string, Colorbar>();
  for (const b of bars) {
    const key = JSON.stringify([b.label, b.gradient, b.lo, b.hi]);
    const seen = out.get(key);
    if (seen === undefined) out.set(key, b);
    else {
      const seek = JSON.stringify(seen.seek ?? null) === JSON.stringify(b.seek ?? null) ? seen.seek : null;
      out.set(key, { ...seen, marker: seen.marker ?? b.marker, band: seen.band ?? b.band, ...(seek === undefined ? {} : { seek }) });
    }
  }
  return [...out.values()];
}
