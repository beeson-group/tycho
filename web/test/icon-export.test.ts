// Tests that the icons of the viewer are offered to a host page in the bundle of the runtime, as `tycho.icon(name)`. The bundle is built
// as a page loads it, i.e. as an immediately invoked function expression (IIFE) with the global name `tycho`, and it is run under Node
// with the stand-in for the DOM of dom-shim.ts.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FakeElement, installDom } from './dom-shim';

// the paths of Lucide's `info`, `search` (here magnifier), `pencil`, `settings`, and `undo-2` (here undo), with each circle written as two arcs, since a glyph of icons.ts has only path data
const PATHS: Record<string, string[]> = {
  info: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 16v-4', 'M12 8h.01'],
  magnifier: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34'],
  pencil: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'],
  settings: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  ],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'],
};

describe('the icons that a page gets from the bundle', () => {
  let tycho: { icon?: (name: string) => FakeElement };
  let uninstall: (() => void) | undefined;

  beforeAll(async () => {
    const built = await build({
      entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      write: false,
      logLevel: 'error',
    });
    ({ uninstall } = installDom());
    tycho = new Function(`${built.outputFiles[0]!.text}\nreturn tycho;`)();
  }, 90000);

  afterAll(() => uninstall?.());

  it.each(Object.keys(PATHS))('builds the icon %s as an <svg> with the paths of Lucide, hidden from assistive technology', (name) => {
    expect(typeof tycho.icon).toBe('function');
    const svg = tycho.icon!(name);
    expect(svg.tagName).toBe('svg');
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-width')).toBe('2');
    expect(svg.children.map((p) => [p.tagName, p.getAttribute('d')])).toEqual(PATHS[name]!.map((d) => ['path', d]));
  });

  it('leaves the size of an icon to the stylesheet of the page', () => {
    const svg = tycho.icon!('info');
    expect(svg.hasAttribute('width')).toBe(false);
    expect(svg.hasAttribute('height')).toBe(false);
  });
});
