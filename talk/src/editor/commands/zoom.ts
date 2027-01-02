import type { App, Region } from '../app.ts';
import { ZOOMS } from '../shell/canvas.ts';
import { isPoster } from '../poster.ts';

const CANVAS_ZOOM: Region[] = ['canvas', 'text', 'navigator', 'inspector', 'notes'];

const inNotes = (app: App, way: 1 | -1 | 0): boolean => {
  if (app.region() !== 'notes') return false;
  app.notes.zoomText(way);
  return true;
};

export function install(app: App): void {
  const c = app.commands;
  const menu = (group: string, order: number) => ({ bar: 'View', group, order, submenu: 'Zoom' });
  c.define({
    id: 'zoom.fit',
    label: () => (isPoster() ? 'Fit Poster' : 'Fit Slide'),
    keys: { mac: ['Mod+Alt+0', 'Shift+1'], other: ['Shift+1'] },
    inText: true,
    menu: menu('zoom', 20),
    checked: (a) => a.stage.zoom === null,
    run: (a) => a.stage.setZoom(null),
  });
  c.define({
    id: 'zoom.actual',
    label: 'Actual Size',
    keys: { mac: ['Mod+0', 'Shift+0'], other: ['Mod+0', 'Shift+0'] },
    in: CANVAS_ZOOM,
    menu: menu('zoom', 21),
    run: (a) => void (inNotes(a, 0) || a.stage.setZoom(1)),
  });
  ZOOMS.forEach((z, i) => c.define({
    id: `zoom.to.${Math.round(z * 100)}`,
    label: `${Math.round(z * 100)}%`,
    menu: menu('percent', 25 + i / 100),
    checked: (a) => a.stage.zoom !== null && Math.abs(a.stage.zoom - z) < 0.005,
    run: (a) => a.stage.setZoom(z),
  }));
  const between = () => {
    const z = app.stage?.zoom ?? null;
    return z === null || ZOOMS.some((level) => Math.abs(z - level) < 0.005) ? null : z;
  };
  c.define({
    id: 'zoom.current',
    label: () => `${Math.round((between() ?? 1) * 100)}%`,
    get menu() {
      const z = between();
      return z === null ? undefined : menu('percent', 25 + (ZOOMS.filter((level) => level < z).length - 0.5) / 100);
    },
    checked: () => true,
    run: () => {},
  });
  c.define({
    id: 'zoom.in',
    label: 'Zoom In',
    keys: { mac: ['Mod+=', 'Mod++'], other: ['Mod+=', 'Mod++'] },
    in: CANVAS_ZOOM,
    menu: menu('step', 23),
    run: (a) => void (inNotes(a, 1) || a.stage.zoomIn()),
  });
  c.define({
    id: 'zoom.out',
    label: 'Zoom Out',
    keys: { mac: ['Mod+-'], other: ['Mod+-'] },
    in: CANVAS_ZOOM,
    menu: menu('step', 24),
    run: (a) => void (inNotes(a, -1) || a.stage.zoomOut()),
  });
}
