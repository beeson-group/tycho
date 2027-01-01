import type { App, Region } from '../app.ts';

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
    label: 'Fit Slide',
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
  const notes = (id: string, label: string, order: number, way: 1 | -1 | 0) =>
    c.define({ id, label, menu: menu('notes', order), enabled: (a) => a.notes.shown(), run: (a) => a.notes.zoomText(way) });
  notes('notes.zoomIn', 'Bigger Notes Text', 30, 1);
  notes('notes.zoomOut', 'Smaller Notes Text', 31, -1);
  notes('notes.zoomReset', 'Notes Text at 100%', 32, 0);
}
