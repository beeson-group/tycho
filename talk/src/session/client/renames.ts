import type { App } from '../../editor/app.ts';

export type Rename = (from: string, to: string, folder: boolean) => Promise<unknown>;

export async function keepRename(app: App, rename: Rename, from: string, to: string, folder: boolean): Promise<void> {
  await app.history.settle();
  app.history.moved([{ from, to, folder }]);
  const run = async (path: string, next: string) => {
    await rename(path, next, folder);
    app.history.moved([{ from: path, to: next, folder }]);
  };
  app.history.push({ label: 'rename', undo: () => run(to, from), redo: () => run(from, to), moved: (by, done) => void (done ? (to = by.path(to)) : (from = by.path(from))) });
}
