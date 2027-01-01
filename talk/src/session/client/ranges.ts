export function paintRanges(name: string, ranges: Range[]): void {
  if (typeof Highlight !== 'function' || !CSS.highlights) return;
  CSS.highlights.delete(name);
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  document.documentElement.classList.toggle(`has-${name}`, ranges.length > 0);
}
