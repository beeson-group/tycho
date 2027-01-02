import { LABELS, SYSTEM_LABELS } from '../app/web/src/desktop-labels.ts';

export type MenuItem = { id?: string; role?: string; label?: string; type?: 'separator' | 'checkbox'; accelerator?: string; click?: (...given: unknown[]) => void; submenu?: MenuItem[] };

const line: MenuItem = { type: 'separator' };
const roles = (...names: (string | null)[]): MenuItem[] => names.map((role) => (role ? { role } : line));

type Run = { settings: () => void; openFolder: () => void; cloneRepository: () => void; checkForUpdates: () => void; reload?: () => void };

export function menuTemplate(run: Run, talk: MenuItem[] = []): MenuItem[] {
  const own: (string | undefined)[] = [SYSTEM_LABELS.file, SYSTEM_LABELS.edit, SYSTEM_LABELS.help];
  const [file, edit, help] = own.map((label) => talk.find((menu) => menu.label === label)?.submenu);
  return [
    {
      role: 'appMenu',
      submenu: [
        ...roles('about'),
        { label: SYSTEM_LABELS.checkForUpdates, click: run.checkForUpdates },
        line,
        { label: SYSTEM_LABELS.settings, accelerator: 'CommandOrControl+,', click: run.settings },
        ...(run.reload ? [{ label: SYSTEM_LABELS.reload, accelerator: 'CommandOrControl+R', click: run.reload }] : []),
        ...roles(null, 'services', null, 'hide', 'hideOthers', 'unhide', null, 'quit'),
      ],
    },
    {
      label: SYSTEM_LABELS.file,
      submenu: [
        { label: LABELS.openFolder, click: run.openFolder },
        { label: LABELS.cloneRepository, click: run.cloneRepository },
        ...(file ? [line, ...file] : []),
        ...roles(null, 'close'),
      ],
    },
    edit ? { label: SYSTEM_LABELS.edit, submenu: edit } : { role: 'editMenu' },
    ...talk.filter(({ label }) => !own.includes(label)),
    { role: 'windowMenu' },
    ...(help ? [{ role: 'help', label: SYSTEM_LABELS.help, submenu: help }] : []),
  ];
}
