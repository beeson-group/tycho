import type { Client } from './client.ts';

export type Rect = { x: number; y: number; width: number; height: number };

export class Column {
  private readonly dock: Client['shell']['files'];
  sheet = false;

  constructor(client: Client, changed: () => void) {
    this.dock = client.shell.files;
    this.dock.onChange(changed);
    const watch = new ResizeObserver(changed);
    watch.observe(this.dock.el);
    watch.observe(document.documentElement);
  }

  get files(): boolean {
    return this.dock.shown();
  }

  show(on: boolean): void {
    this.dock.set(on);
  }

  enable(on: boolean): void {
    this.dock.enable(on);
  }

  rects(): { rect: Rect; main: Rect } | null {
    const { el } = this.dock;
    if (!el.getClientRects().length) return null;
    const box = el.getBoundingClientRect();
    return {
      rect: { x: box.left, y: box.top, width: el.clientWidth, height: box.height },
      main: { x: box.right, y: box.top, width: Math.max(0, document.documentElement.clientWidth - box.right), height: box.height },
    };
  }
}

export function defineTree(client: Client, column: Column): void {
  client.shell.define({ id: 'app.files', label: 'File Tree', menu: { bar: 'View', group: 'panes', order: 9 }, checked: () => column.files, run: () => column.show(!column.files) });
}
