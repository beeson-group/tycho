import { LABELS, SYSTEM_LABELS } from '../app/web/src/desktop-labels.ts';

export type MenuItem = { role?: string; label?: string; type?: 'separator'; accelerator?: string; click?: () => void; submenu?: MenuItem[] };

const line: MenuItem = { type: 'separator' };
const roles = (...names: (string | null)[]): MenuItem[] => names.map((role) => (role ? { role } : line));

export function menuTemplate(run: { settings: () => void; openFolder: () => void }): MenuItem[] {
  return [
    {
      role: 'appMenu',
      submenu: [
        ...roles('about', null),
        { label: SYSTEM_LABELS.settings, accelerator: 'Command+,', click: run.settings },
        ...roles(null, 'services', null, 'hide', 'hideOthers', 'unhide', null, 'quit'),
      ],
    },
    { label: SYSTEM_LABELS.file, submenu: [{ label: LABELS.openFolder, click: run.openFolder }, ...roles(null, 'close')] },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ];
}
