import type { App } from '../app.ts';
import type { Command } from '../commands.ts';
import { imageOf } from './figure.ts';
import { MASK_STYLE, begin, editing, install as installMask, masked, pinned, scaleOf, scaleText, styleEdit } from '../canvas/mask.ts';

const commands = (): Command[] => [
  {
    id: 'image.editMask',
    label: 'Crop',
    keys: { mac: ['Mod+Shift+M'], other: ['Ctrl+Shift+M'] },
    in: ['canvas'],
    menu: { bar: 'Format', group: 'mask', order: 9.2, submenu: 'Image' },
    context: ['element'],
    enabled: (app) => !!imageOf(app) && !editing(),
    run: (app) => {
      const img = imageOf(app);
      if (img) begin(app, img);
    },
  },
  {
    id: 'image.resetMask',
    label: 'Reset Mask',
    menu: { bar: 'Format', group: 'mask', order: 9.3, submenu: 'Image' },
    context: ['element'],
    undoable: true,
    enabled: (app) => {
      const img = imageOf(app);
      return !!img && !editing() && masked(img);
    },
    run: (app) => {
      const img = imageOf(app);
      if (!img) return;
      const sc = scaleOf(img);
      const style: Record<string, string | null> = { scale: scaleText(Math.sign(sc.x) || 1, Math.sign(sc.y) || 1) };
      for (const n of MASK_STYLE) style[n] = null;
      if (pinned(img)) style['object-fit'] = 'contain';
      const edit = styleEdit(app, img, style);
      if (edit) app.doc.setTag(img, edit, 'mask');
    },
  },
];

export function install(app: App): void {
  installMask(app);
  for (const c of commands()) app.commands.define(c);
}
