export type Counting = { appendix: Map<Element, number>; uncounted: Set<Element> };

export function counting(slides: Iterable<Element>): Counting {
  const appendix = new Map<Element, number>();
  const uncounted = new Set<Element>();
  let next = 0;
  for (const slide of slides) {
    const own = slide.getAttribute('data-visibility');
    if (next && own !== 'hidden') appendix.set(slide, next++);
    if (own === 'uncounted' || ((next || slide.matches('.title, .section, .closing')) && !own)) uncounted.add(slide);
    if (!next && slide.classList.contains('closing')) next = 1;
  }
  return { appendix, uncounted };
}

export function mark(slides: HTMLElement[], { appendix, uncounted }: Counting, from: Element[] = slides): void {
  slides.forEach((slide, k) => {
    const number = appendix.get(from[k]);
    if (number) slide.dataset.appendix = String(number);
    else delete slide.dataset.appendix;
    if (uncounted.has(from[k])) slide.dataset.visibility = 'uncounted';
    else if (slide.dataset.visibility === 'uncounted') delete slide.dataset.visibility;
  });
}

export function typedSlide<T>(shown: T[], counted: T[], n: number): T | undefined {
  return n < 1 ? shown[0] : (counted[n - 1] ?? shown[shown.length - 1]);
}
