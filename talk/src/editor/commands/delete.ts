import type { App } from '../app.ts';
import { locked } from '../canvas/drag.ts';
import { objectsOf, withTwins } from '../canvas/hit.ts';
import { freeFlow, hasRange, inText } from './clipboard.ts';
import { docOf, onSlides } from './slide.ts';
import { clearRange, selectedRange } from './table.ts';
import { removeJoining } from '../text/elements.ts';
import { execute } from '../text/typing.ts';

function selectedElements(app: App): Element[] {
  return objectsOf(app, app.selection.elements()).filter((el) => el.isConnected && !el.matches('.reveal .slides > section') && !!app.pairing?.elements.has(el));
}

export function install(app: App): void {
  app.commands.define({
    id: 'element.delete',
    label: 'Delete',
    keys: { mac: ['Backspace', 'Delete'], other: ['Delete', 'Backspace'] },
    in: ['canvas', 'navigator'],
    menu: { bar: 'Edit', group: 'clipboard', order: 23 },
    toolbar: { group: 'history', order: 12, icon: 'trash', label: 'Delete' },
    context: ['element'],
    enabled: (a) => (onSlides(a) ? a.commands.enabled('slide.delete') : inText(a) ? hasRange() : selectedElements(a).some((el) => !locked(el))),
    runsAs: (a) => (onSlides(a) ? 'slide.delete' : 'element.delete'),
    undoable: true,
    run: async (a) => {
      if (onSlides(a)) return a.commands.run('slide.delete');
      if (inText(a)) return execute(a, 'delete');
      if (selectedRange(a)) return clearRange(a);
      const els = selectedElements(a);
      const kept = els.filter((el) => locked(el));
      const outer = withTwins(a, els.filter((el) => !locked(el) && !els.some((o) => o !== el && o.contains(el))));
      const free = freeFlow(a, [...outer]);
      await a.history.selecting('Delete', async () => {
        if (kept.length) a.selection.set('elements', kept);
        else a.selection.clear();
        await removeJoining(a, outer.reverse(), 'delete');
        free();
      });
    },
  });
}
