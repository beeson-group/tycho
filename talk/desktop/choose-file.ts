import { app, dialog, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';

const NOT_IN_NAMES = /[<>:"/\\|?*\p{Cc}]/gu;

export async function chooseFile(window: BrowserWindow, name: string, last: string | null): Promise<string | null> {
  const folder = last && existsSync(dirname(last)) ? dirname(last) : app.getPath('downloads');
  const kind = extname(name).slice(1);
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: join(folder, name.replace(NOT_IN_NAMES, '-')),
    filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
  });
  return canceled ? null : filePath;
}
