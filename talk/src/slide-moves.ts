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
    if (!previousSlide || Math.abs(place(currentSlide) - place(previousSlide)) < 2) return;
    const fades = (slide: Element) => slide.getAnimations().some((a) => property(a) === 'opacity');
    const moving = moves();
    if (moving.length !== 2 || !fades(previousSlide) || !fades(currentSlide)) for (const a of moving) a.finish();
  });
}
