import type { Deck, SlideEvent } from './reveal.d.ts';

const property = (a: Animation) => (a instanceof CSSTransition ? a.transitionProperty : '');

export function keepSlidesApart(deck: Deck): void {
  const slides = () => [...deck.getSlidesElement()!.querySelectorAll(':scope > section')];
  const moves = () => slides().flatMap((slide) => slide.getAnimations());
  const place = (slide: Element | null | undefined) => slides().findIndex((s) => s.contains(slide ?? null));
  deck.on('beforeslidechange', (event) => {
    const to = (event as Event & { indexh: number }).indexh;
    if (to === place(deck.getCurrentSlide()) || to === place(deck.getPreviousSlide())) return;
    const moving = moves();
    if (moving.some((a) => property(a) === 'transform')) for (const a of moving) a.finish();
  });
  deck.on('slidechanged', (event) => {
    const { currentSlide, previousSlide } = event as SlideEvent;
    if (!previousSlide) return;
    const jump = Math.abs(place(currentSlide) - place(previousSlide)) > 1;
    const pair = [previousSlide, currentSlide];
    const fade = pair.every((slide) => slide.getAnimations().some((a) => property(a) === 'opacity'));
    if (fade && !jump) return;
    const kept = fade || !jump ? pair : [];
    for (const slide of slides()) if (!kept.some((s) => slide.contains(s))) for (const a of slide.getAnimations()) a.finish();
  });
}
