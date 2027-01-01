import { LABELS, SYSTEM_LABELS } from '../app/web/src/desktop-labels.ts';

export type MenuItem = { role?: string; label?: string; type?: 'separator'; accelerator?: string; click?: () => void; submenu?: MenuItem[] };

const line: MenuItem = { type: 'separator' };
const roles = (...names: (string | null)[]): MenuItem[] => names.map((role) => (role ? { role } : line));

type Run = { settings: () => void; openFolder: () => void; cloneRepository: () => void; checkForUpdates: () => void; reload?: () => void };

export function menuTemplate(run: Run): MenuItem[] {
  return [
    {
      role: 'appMenu',
      submenu: [
        ...roles('about'),
        { label: SYSTEM_LABELS.checkForUpdates, click: run.checkForUpdates },
        line,
        { label: SYSTEM_LABELS.settings, accelerator: 'CommandOrControl+,', click: run.settings },
        ...roles(null, 'services', null, 'hide', 'hideOthers', 'unhide', null, 'quit'),
      ],
    },
    { label: SYSTEM_LABELS.file, submenu: [{ label: LABELS.openFolder, click: run.openFolder }, { label: LABELS.cloneRepository, click: run.cloneRepository }, ...roles(null, 'close')] },
    { role: 'editMenu' },
    ...(run.reload ? [{ label: SYSTEM_LABELS.view, submenu: [{ label: SYSTEM_LABELS.reload, accelerator: 'CommandOrControl+R', click: run.reload }] }] : []),
    { role: 'windowMenu' },
  ];
}
