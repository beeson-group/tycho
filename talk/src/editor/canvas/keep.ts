import type { App } from '../app.ts';
import { FLOW_KIDS } from '../commands/place.ts';
import { translateIn, translateText, type Translate } from '../tags.ts';
import { twinOf } from './hit.ts';

type Place = Translate & { translate: string };

const places = new WeakMap<Element, Place>();

const offsetOf = (el: HTMLElement): Translate | null => translateIn(`translate: ${el.style.translate}`);

function pointOf(app: App, el: Element): Translate {
  const slides = app.slides() as HTMLElement;
  const s = slides.getBoundingClientRect(),
    r = el.getBoundingClientRect();
  const k = slides.offsetWidth ? s.width / slides.offsetWidth : 1;
  return { x: (r.left - s.left) / k, y: (r.top - s.top) / k };
}

const shown = (el: Element): boolean => el.isConnected && el.getClientRects().length > 0;

function placeOf(app: App, el: HTMLElement): Place {
  const at = pointOf(app, el),
    was = places.get(el),
    { translate } = el.style;
  const near = was?.translate === translate ? 1 : 0.5;
  const place = was && Math.abs(was.x - at.x) < near && Math.abs(was.y - at.y) < near ? { ...was, translate } : { ...at, translate };
  places.set(el, place);
  return place;
}

function inPlace(el: Element, slide: Element): boolean {
  for (let up = el.parentElement; up && up !== slide; up = up.parentElement) {
    const { translate, rotate, scale, transform } = getComputedStyle(up);
    if ([translate, rotate, scale, transform].some((v) => v !== 'none')) return false;
  }
  return true;
}

function placedOn(app: App, slide: Element | null): HTMLElement[] {
  if (!slide?.querySelector('[style*="translate"]')) return [];
  return [...slide.querySelectorAll<HTMLElement>(FLOW_KIDS)].filter((el) => !!offsetOf(el) && !!app.pairing?.elements.has(el) && inPlace(el, slide));
}

export class Places {
  private readonly app: App;
  private live = false;

  constructor(app: App) {
    this.app = app;
  }

  hold(edited: readonly Element[] = [], live = false): () => void {
    const { app } = this;
    const held = this.live && !live ? [] : placedOn(app, app.current()).flatMap((el) => (shown(el) && !edited.some((e) => e.contains(el) || el.contains(e)) ? [{ el, at: placeOf(app, el) }] : []));
    if (!held.length) return () => {};
    let late = false;
    if (!live) setTimeout(() => (late = true));
    return () => {
      if (late || (!live && !app.history.transaction && !app.history.last)) return;
      if (live) this.live = true;
      const now = held.map(({ el }) => (shown(el) ? pointOf(app, el) : null));
      held.forEach((h, i) => {
        const { el, at } = h,
          p = now[i];
        if (!p || el.style.translate !== at.translate || (Math.abs(at.x - p.x) < 0.5 && Math.abs(at.y - p.y) < 0.5)) return;
        const by = { x: at.x - p.x, y: at.y - p.y };
        const t = offsetOf(el)!;
        if (live) el.style.translate = translateText({ x: t.x + by.x, y: t.y + by.y });
        else for (const one of [el, twinOf(app, el)]) if (one) app.history.join(one, app.doc.shift(one, by));
        h.at = { ...at, translate: el.style.translate };
        places.set(el, h.at);
      });
    };
  }

  stayed(el: Element): void {
    const was = places.get(el);
    if (was) was.translate = (el as HTMLElement).style.translate;
  }

  toFile(slide: Element | null): void {
    this.live = false;
    for (const el of placedOn(this.app, slide)) el.style.translate = this.app.doc.tagState(el).style.translate ?? '';
  }
}
