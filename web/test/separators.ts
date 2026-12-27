export interface Separator {
  bar: string[];
  line: string;
  cursor: string;
}

export const separators = (root: string) => `[...${root}.querySelectorAll('tycho-divider')].filter((d) => d.getClientRects().length > 0).map((d) => {
  const parts = [d, ...d.shadowRoot.querySelectorAll('*:not(style)')];
  const painted = (s) => s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backgroundImage !== 'none';
  return {
    bar: [
      ...parts.filter((e) => !e.matches('.line') && painted(getComputedStyle(e))).map((e) => e.localName + '.' + e.className),
      ...parts.flatMap((e) => ['::before', '::after'].map((p) => getComputedStyle(e, p)).filter((s) => s.content !== 'none').map((s) => s.width + ' by ' + s.height)),
    ],
    line: getComputedStyle(d.shadowRoot.querySelector('.line')).opacity,
    cursor: getComputedStyle(d.shadowRoot.querySelector('.hit')).cursor,
  };
})`;

export const plain = (cursor: 'col-resize' | 'row-resize'): Separator => ({ bar: [], line: '0', cursor });
