import { paperOf } from './paper.ts';

const PRINTED_RATIO = 2;
const CANVAS_SIDE = 8192;
const PHONE_AREA = 4096 * 4096;

const isPrinted = () => /print-pdf/.test(location.search) || !!window.Reveal?.isPrintView?.();

export function pixelRatio(shown: { width: number; height: number }): number {
  const ratio = devicePixelRatio || 1;
  if (!paperOf(document.body)) return ratio;
  const area = matchMedia('(hover: none)').matches ? PHONE_AREA : Infinity;
  return Math.min(Math.max(ratio, isPrinted() ? PRINTED_RATIO : 0), CANVAS_SIDE / Math.max(shown.width, shown.height), Math.sqrt(area / (shown.width * shown.height)));
}
