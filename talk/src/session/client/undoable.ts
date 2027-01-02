import { apply, diff, mergePatches } from '../patch.ts';
import type { Version } from '../protocol.ts';
import type { Client } from './client.ts';

export async function undoable(client: Client, label: string, act: () => Promise<Version>): Promise<void> {
  const typings = client.app.history.typings();
  const seen = new Map<Version, [before: string, after: string]>();
  let made: Version | null = null;
  const off = client.on('base', (text, _, ops) => {
    for (const op of ops ?? []) {
      const before = text;
      text = apply(text, op.patches);
      seen.set(op.v, [before, text]);
    }
    if (made !== null) enter(made, !ops);
  });
  const enter = (v: Version, last: boolean): void => {
    const texts = seen.get(v);
    seen.clear();
    if (texts || last) off();
    if (texts) push(client, label, ...texts, typings);
  };
  try {
    made = await act();
  } catch (e) {
    off();
    throw e;
  }
  enter(made, client.snapshot()?.v === made);
}

function push(client: Client, label: string, before: string, after: string, typings: () => void): void {
  const { history } = client.app;
  const turn = (from: string, to: string, then = () => {}): void => {
    const change = (now: string): string | null => {
      const { patches, conflicts } = mergePatches(diff(from, now), diff(from, to), 'ours', from);
      return conflicts.length ? null : apply(from, patches);
    };
    if (change(client.snapshot()!.mine) === null) throw history.refusal;
    let changed = false;
    history.until(new Promise<void>((done) => {
      const off = client.on('applied', () => {
        if (!changed) return;
        off();
        then();
        done();
      });
    }));
    client.rewrite((now) => {
      changed = true;
      return change(now) ?? now;
    });
  };
  history.push({
    label,
    undo: () => turn(after, before, typings),
    redo: () => turn(before, after),
    ready: () => client.app.session?.sent(),
    moved: (by) => void ([before, after] = [by.text(before), by.text(after)]),
  });
}
