import type { App } from '../app.ts';
import { translateIn, translateText, type Translate } from '../tags.ts';
import { twinOf } from './hit.ts';

type Place = Translate & { translate: string };
type Step = { edited: Element[]; held: Map<Element, () => boolean> };

const places = new WeakMap<Element, Place>();

const offsetOf = (el: HTMLElement): Translate | null => translateIn(`translate: ${el.style.translate}`);

function pointOf(app: App, el: Element): Translate {
  const slides = app.slides() as HTMLElement;
  const s = slides.getBoundingClientRect(),
    r = el.getBoundingClientRect();
  const k = slides.offsetWidth ? s.width / slides.offsetWidth : 1;
  return { x: (r.left - s.left) / k, y: (r.top - s.top) / k };
}

const exact = (v: number): number => Math.round(v * 64) / 64;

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

function placedOn(app: App, slide: Element | null): HTMLElement[] {
  return [...(slide?.querySelectorAll<HTMLElement>('[style*="translate"]') ?? [])].filter((el) => !!app.pairing?.elements.has(el) && !!offsetOf(el));
}

export class Places {
  private readonly app: App;
  private step: Step | null = null;
  private running = 0;

  constructor(app: App) {
    this.app = app;
  }

  hold(edited: readonly Element[] = [], write: (el: Element, by: Translate) => void = (el, by) => this.app.doc.shift(el, by)): () => boolean {
    const { app } = this;
    this.settle();
    const held = placedOn(app, app.current())
      .filter(shown)
      .map((el) => ({ el, at: placeOf(app, el) }));
    return () => {
      const moved: Element[] = [];
      const kept = held.filter(({ el }) => shown(el) && !edited.some((e) => e.contains(el) || el.contains(e)));
      const now = kept.map(({ el }) => pointOf(app, el));
      kept.forEach((h, i) => {
        const { el } = h;
        const at = moved.some((m) => m.contains(el)) ? pointOf(app, el) : now[i];
        const was = places.get(el);
        if (el.style.translate !== h.at.translate) h.at = was?.translate === el.style.translate ? was : placeOf(app, el);
        const by = { x: exact(h.at.x - at.x), y: exact(h.at.y - at.y) };
        if (Math.abs(by.x) >= 0.5 || Math.abs(by.y) >= 0.5) {
          for (const one of [el, twinOf(app, el) as HTMLElement | null]) {
            const t = one && offsetOf(one);
            if (!t) continue;
            one.style.translate = translateText({ x: t.x + by.x, y: t.y + by.y });
            write(one, by);
          }
          moved.push(el);
        }
        h.at = { ...h.at, translate: el.style.translate };
        places.set(el, h.at);
      });
      return moved.length > 0;
    };
  }

  keep(edited: readonly Element[]): () => void {
    if (!this.running) return this.hold(edited);
    const step: Step = (this.step ??= { edited: [], held: new Map() });
    step.edited.push(...edited);
    const slide = this.app.current();
    if (slide && !step.held.has(slide)) step.held.set(slide, this.hold(step.edited));
    return () => {};
  }

  settle(): void {
    for (const settle of this.step?.held.values() ?? []) settle();
  }

  async during<T>(work: () => T | Promise<T>): Promise<T> {
    this.running++;
    try {
      return await work();
    } finally {
      this.running--;
      this.settle();
      for (const [slide, settle] of this.step?.held ?? []) this.settleOnLoad(slide, settle);
      this.step = null;
    }
  }

  private settleOnLoad(slide: Element, settle: () => boolean): void {
    for (const el of slide.querySelectorAll<HTMLImageElement | HTMLVideoElement>('img, video')) {
      if (el instanceof HTMLVideoElement ? el.readyState > 0 : el.complete) continue;
      el.addEventListener(
        el instanceof HTMLVideoElement ? 'loadedmetadata' : 'load',
        () => {
          if (settle()) this.app.markDirty();
        },
        { once: true },
      );
    }
  }

  toFile(slide: Element | null): void {
    for (const el of placedOn(this.app, slide)) {
      const was = places.get(el),
        same = was?.translate === el.style.translate;
      el.style.translate = this.app.doc.tagState(el).style.translate ?? '';
      if (was && same) places.set(el, { ...was, translate: el.style.translate });
    }
  }
}
