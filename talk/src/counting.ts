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
