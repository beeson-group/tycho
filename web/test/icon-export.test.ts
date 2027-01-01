import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type FakeElement, installDom } from './dom-shim';

const PATHS: Record<string, string[]> = {
  house: ['M5 12H3l9-9 9 9h-2', 'M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7', 'M9 21v-6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6'],
  bin: [
    'M4 6h16',
    'M9 6V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1',
    'm6 6 .87 12.6a2 2 0 0 0 2 1.9h6.26a2 2 0 0 0 2-1.9L18 6',
    'M10.2 10.5v5.5',
    'M13.8 10.5v5.5',
  ],
  table: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M3 8.5h18', 'M3 14.7h18', 'M9 8.5v12.5', 'M15 8.5v12.5'],
  zoomIn: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34', 'M11 8v6', 'M8 11h6'],
  info: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 16v-4', 'M12 8h.01'],
  magnifier: ['M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'm21 21-4.34-4.34'],
  lock: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z', 'M7 11V7a5 5 0 0 1 10 0v4'],
  pencil: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'],
  settings: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  ],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'],
  redo: ['m15 14 5-5-5-5', 'M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13'],
  select: [
    'M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z',
    'M5 3a2 2 0 0 0-2 2',
    'M19 3a2 2 0 0 1 2 2',
    'M5 21a2 2 0 0 1-2-2',
    'M9 3h1',
    'M9 21h2',
    'M14 3h1',
    'M3 9v1',
    'M21 9v2',
    'M3 14v1',
  ],
  eye: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
  eyeOff: [
    'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49',
    'M14.084 14.158a3 3 0 0 1-4.242-4.242',
    'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
    'm2 2 20 20',
  ],
  upload: ['M12 3v12', 'm17 8-5-5-5 5', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  image: [
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
    'M7 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21',
  ],
  circleDotDashed: [
    'M10.1 2.18a9.93 9.93 0 0 1 3.8 0',
    'M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7',
    'M21.82 10.1a9.93 9.93 0 0 1 0 3.8',
    'M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69',
    'M13.9 21.82a9.94 9.94 0 0 1-3.8 0',
    'M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7',
    'M2.18 13.9a9.93 9.93 0 0 1 0-3.8',
    'M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69',
    'M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
  ],
  send: [
    'M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z',
    'm21.854 2.147-10.94 10.939',
  ],
};

describe('the icons that a page gets from the bundle', () => {
  let tycho: { icon?: (name: string) => FakeElement };
  let uninstall: (() => void) | undefined;

  beforeAll(() => {
    ({ uninstall } = installDom());
    tycho = new Function(`${readFileSync(inject('tychoBundle'), 'utf8')}\nreturn tycho;`)();
  });

  afterAll(() => uninstall?.());

  it.each(Object.keys(PATHS))('builds the icon %s as an <svg> with the paths of its icon set, hidden from assistive technology', (name) => {
    expect(typeof tycho.icon).toBe('function');
    const svg = tycho.icon!(name);
    expect(svg.tagName).toBe('svg');
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-width')).toBe('1.5');
    expect(svg.children.map((p) => [p.tagName, p.getAttribute('d')])).toEqual(PATHS[name]!.map((d) => ['path', d]));
  });

  it.each(['play', 'pause', 'stop', 'contrast'])('fills the icon %s in the color of its line, on the grid and with the line of the other icons', (name) => {
    const svg = tycho.icon!(name);
    expect(['viewBox', 'fill', 'stroke', 'stroke-width', 'stroke-linejoin'].map((key) => svg.getAttribute(key))).toEqual([
      '0 0 24 24',
      'none',
      'currentColor',
      '1.5',
      'round',
    ]);
    expect(svg.children.at(-1)!.getAttribute('fill')).toBe('currentColor');
  });

  it('leaves the size of an icon to the stylesheet of the page', () => {
    const svg = tycho.icon!('info');
    expect(svg.hasAttribute('width')).toBe(false);
    expect(svg.hasAttribute('height')).toBe(false);
  });
});
