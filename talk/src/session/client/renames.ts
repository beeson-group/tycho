import type { App } from '../../editor/app.ts';

export type Rename = (from: string, to: string, folder: boolean) => Promise<unknown>;

export async function keepRename(app: App, rename: Rename, from: string, to: string, folder: boolean): Promise<void> {
  await app.history.settle();
  app.history.push({ label: 'rename', undo: async () => void (await rename(to, from, folder)), redo: async () => void (await rename(from, to, folder)) });
}
