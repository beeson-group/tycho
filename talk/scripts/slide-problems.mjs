export const allowable = ['notes', 'heading', 'copy', 'move', 'outside', 'overlap'];
export const notesWords = 40;

export const slideFacts = `(() => {
  const slide = Reveal.getCurrentSlide();
  const frame = document.querySelector('.reveal .slides').getBoundingClientRect();
  const scale = frame.width / Reveal.getConfig().width;
  const notes = slide.querySelector(':scope > aside.notes');
  const titled = slide.matches('.title, .section, .closing') || slide.querySelector('h1');
  const box = titled ? null : slide.querySelector('h2')?.getBoundingClientRect();
  return {
    allow: slide.dataset.allow ?? null,
    words: notes ? notes.textContent.split(/\\s+/).filter(Boolean).length : 0,
    layout: ['narrow', 'wide', 'figure', 'split'].find((name) => slide.classList.contains(name)) ?? 'content',
    heading: box ? { left: (box.left - frame.left) / scale, top: (box.top - frame.top) / scale } : null,
  };
})()`;

export const stepsMeasured = `typeof Element.prototype.checkVisibility === 'function' && typeof document.getAnimations === 'function'`;

export const stepSettled = `(async () => {
  const slides = document.querySelector('.reveal .slides');
  const running = () => document.getAnimations().filter((animation) => animation.playState === 'running'
    && Number.isFinite(animation.effect?.getComputedTiming().endTime)
    && slides.contains(animation.effect.target));
  for (const animation of running()) if (animation.playbackRate) animation.finish();
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return !running().length;
})()`;

export const stepWatch = String.raw`(() => {
  const kinds = 'h1, h2, h3, h4, p, li, td, th, .foot, figcaption, .caption, .math, table, figure, .figure-box, img, .tikz, .qr';
  const texts = 'h1, h2, h3, h4, p, li, td, th, .foot, figcaption, .caption, .math';
  const inside = 'svg, canvas, pre, aside, .plot, .surface, .backdrop, tycho-viewer, mjx-container, .label';
  const unclass = (tex) => {
    const at = tex.search(/\\class\s*\{[^}]*\}\s*\{/);
    if (at < 0) return tex;
    const open = tex.indexOf('{', tex.indexOf('}', at));
    let depth = 0;
    let end = open;
    for (; end < tex.length; end++) {
      if (tex[end] === '{') depth++;
      else if (tex[end] === '}' && --depth === 0) break;
    }
    return tex.slice(0, at) + unclass(tex.slice(open + 1, end) + tex.slice(end + 1));
  };
  let last = null;
  window.beesonStep = () => {
    const slide = Reveal.getCurrentSlide();
    const frame = document.querySelector('.reveal .slides').getBoundingClientRect();
    const scale = frame.width / Reveal.getConfig().width;
    const sources = new Map((window.MathJax?.startup?.document?.getMathItemsWithin(slide) ?? []).map((item) => [item.typesetRoot, item.math]));
    const textOf = (el) => {
      let text = '';
      const walk = (node) => {
        if (node.nodeType === 3) text += node.data;
        else if (node.nodeName === 'MJX-CONTAINER') text += ' ' + unclass(sources.get(node) ?? '') + ' ';
        else if (node.nodeName === 'IMG') text += ' ' + node.getAttribute('src') + ' ';
        else if (node.nodeType === 1 && !node.matches('svg, canvas, aside, script, style')) node.childNodes.forEach(walk);
      };
      walk(el);
      return text.replace(/\s+/g, ' ').trim();
    };
    const now = new Map();
    for (const el of slide.querySelectorAll(kinds)) {
      if (el.parentElement.closest(inside) || el.parentElement.closest(kinds)) continue;
      const box = el.getBoundingClientRect();
      const shown = (box.width > 0 || box.height > 0) && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      now.set(el, { text: textOf(el), shown, left: (box.left - frame.left) / scale, top: (box.top - frame.top) / scale });
    }
    const outside = [...slide.querySelectorAll(texts)].filter((el) => !el.parentElement.closest(inside) && !el.parentElement.closest(texts)).flatMap((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = range.getBoundingClientRect();
      const x = (box.left - frame.left) / scale;
      const y = (box.top - frame.top) / scale;
      const out = Math.max(-x, -y, x + box.width / scale - Reveal.getConfig().width, y + box.height / scale - Reveal.getConfig().height);
      return out > 1 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? [{ text: textOf(el), out }] : [];
    });
    const figureSel = 'img, video, canvas, iframe, tycho-viewer, .plot, .qr, .tikz, table, pre';
    const meets = (a, b) => a.bottom > b.top + 2 && a.top < b.bottom - 2 && a.right > b.left + 2 && a.left < b.right - 2;
    const partsOf = (f) => {
      if (!f.el.matches('.tikz')) return [f.r];
      const parts = [...f.el.querySelectorAll('svg path, svg use, svg text, svg rect, svg circle, svg ellipse, svg line, svg polyline, svg polygon, svg image')]
        .filter((part) => !part.closest('defs, clipPath, mask, symbol, pattern, marker'))
        .map((part) => part.getBoundingClientRect())
        .filter((box) => box.width > 0 || box.height > 0);
      return parts.length ? parts : [f.r];
    };
    const figs = [...slide.querySelectorAll(figureSel)]
      .filter((f) => !f.closest('.plate, .backdrop, .surface, aside.notes') && !f.parentElement?.closest('.plot') && f.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map((f) => ({ el: f, r: f.getBoundingClientRect(), kind: f.matches('table') ? 'table' : f.matches('pre') ? 'code' : f.matches('.plot') ? 'plot' : f.matches('.tikz') ? 'TikZ figure' : f.matches('.qr') ? 'QR code' : f.matches('video') ? 'video' : f.matches('tycho-viewer') ? 'scene' : 'figure' }))
      .filter((f) => f.r.width > 2 && f.r.height > 2)
      .map((f) => ({ ...f, parts: partsOf(f) }));
    const textRects = (el) => {
      const out = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.data.trim()) continue;
        if (node.parentElement?.closest('mjx-container, svg, script, style, aside')) continue;
        const r = document.createRange();
        r.selectNodeContents(node);
        const em = parseFloat(getComputedStyle(node.parentElement).fontSize) * scale;
        for (const box of r.getClientRects()) {
          if (box.width <= 1 || box.height <= 1) continue;
          const leading = Math.max(0, (box.height - em) / 2);
          out.push({ left: box.left, right: box.right, top: box.top + leading, bottom: box.bottom - leading });
        }
      }
      for (const svg of el.querySelectorAll('mjx-container > svg')) {
        const box = svg.getBoundingClientRect();
        if (box.width > 1 && box.height > 1) out.push(box);
      }
      return out;
    };
    const overlaps = [];
    for (const el of slide.querySelectorAll('h1, h2, h3, h4, p, li, .foot, figcaption, .caption, .math')) {
      if (el.parentElement.closest(inside) || el.closest('table, pre, aside.notes, .backdrop, .plate') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const hostRect = el.getBoundingClientRect();
      if (hostRect.width <= 1 || hostRect.height <= 1) continue;
      const candidates = figs.filter((f) => !f.el.contains(el) && !el.contains(f.el) && meets(hostRect, f.r));
      if (!candidates.length) continue;
      const lines = textRects(el);
      for (const f of candidates) {
        if (lines.some((l) => f.parts.some((part) => meets(l, part)))) overlaps.push({ text: textOf(el), kind: f.kind });
      }
    }
    const before = last?.slide === slide ? last.seen : null;
    last = { slide, seen: now };
    const { h, v, f } = Reveal.getIndices();
    const found = { h, v: v ?? 0, step: (f ?? -1) + 1, allow: slide.dataset.allow ?? null, copies: [], moves: [], outside, overlaps };
    if (!before) return found;
    const was = (el) => before.get(el)?.shown ?? false;
    for (const [el, at] of now) {
      if (!was(el)) continue;
      if (!at.shown) {
        const copy = at.text && [...now].some(([other, then]) => other !== el && then.shown && !was(other) && then.text === at.text);
        if (copy) found.copies.push(at.text);
        continue;
      }
      const dx = at.left - before.get(el).left;
      const dy = at.top - before.get(el).top;
      if (Math.max(Math.abs(dx), Math.abs(dy)) > 1 && !el.closest('.grow, .shrink, [data-fly-from]')) {
        found.moves.push({ text: at.text || el.nodeName.toLowerCase(), dx, dy });
      }
    }
    return found;
  };
  return true;
})()`;

const quote = (text) => JSON.stringify(text.length > 48 ? text.slice(0, 47) + '…' : text);
const shift = (dx, dy) => [
  Math.abs(dy) >= 0.5 && `${Math.abs(dy).toFixed(0)} px ${dy > 0 ? 'lower' : 'higher'}`,
  Math.abs(dx) >= 0.5 && `${Math.abs(dx).toFixed(0)} px more to the ${dx > 0 ? 'right' : 'left'}`,
].filter(Boolean).join(' and ');

export function allowedOf(allow) {
  const names = (allow ?? '').split(/\s+/).filter(Boolean);
  return { names, unknown: names.filter((name) => !allowable.includes(name)) };
}

export function notesProblem(facts) {
  if (facts.words <= notesWords) return null;
  return { kind: 'notes', text: `the speaker notes have ${facts.words} words, over ${notesWords}: keep only what the speaker needs and the slide does not show, i.e. numbers, answers to likely questions, and lines to say` };
}

export function headingProblems(slides, settled) {
  const problems = [];
  const layouts = Map.groupBy(slides.filter((slide) => slide.heading), (slide) => slide.layout);
  for (const [layout, group] of layouts) {
    const steady = settled ? group.filter(settled) : [];
    const places = Map.groupBy(steady.length ? steady : group, (slide) => `${Math.round(slide.heading.left)},${Math.round(slide.heading.top)}`);
    const same = [...places.values()].reduce((most, same) => (same.length > most.length ? same : most));
    const common = same[0].heading;
    const where = steady.length
      ? `on ${same.map((slide) => slide.name).join(', ')}, which this check left as ${same.length > 1 ? 'they were' : 'it was'}`
      : `on most slides of the layout ${layout}`;
    const fix = steady.length ? 'off whichever of these slides has one' : 'off the slide and its heading';
    for (const slide of group) {
      const dx = slide.heading.left - common.left;
      const dy = slide.heading.top - common.top;
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 1) continue;
      problems.push({ slide, kind: 'heading', text: `the heading is ${shift(dx, dy)} than ${where}, whose heading is ${Math.round(common.left)} px from the left and ${Math.round(common.top)} px from the top: take the padding-top or the translate ${fix}, and fit the content under the heading` });
    }
  }
  return problems;
}

export function stepProblems(found) {
  return [
    ...found.copies.map((text) => ({ kind: 'copy', text: `at step ${found.step}, a copy of ${quote(text)} is shown as this one is hidden: write it once, keep it shown, and change only what changes, e.g. with data-highlight or a stack` })),
    ...found.moves.map(({ text, dx, dy }) => ({ kind: 'move', text: `at step ${found.step}, ${quote(text)} is placed ${shift(dx, dy)} than at the step before: keep it at one place at every step` })),
  ];
}

export function outsideProblems(found) {
  return found.outside.map(({ text, out }) => ({ kind: 'outside', text: `at the last step, ${quote(text)} runs ${out.toFixed(0)} px off the slide: shorten it, or move it into the 1920 by 1080 px of the slide` }));
}

export function overlapProblems(found) {
  return (found.overlaps ?? []).map(({ text, kind }) => ({
    kind: 'overlap',
    text: `at step ${found.step}, ${quote(text)} overlaps a ${kind}: move or shorten it so text stays clear of figures`,
  }));
}
