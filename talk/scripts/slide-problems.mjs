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

export const stepHalfway = `(() => {
  if (typeof document.getAnimations !== 'function') return false;
  const slides = document.querySelector('.reveal .slides');
  const running = document.getAnimations().filter((animation) => animation.playState === 'running' && animation.playbackRate
    && Number.isFinite(animation.effect?.getComputedTiming().endTime)
    && slides.contains(animation.effect.target));
  if (!running.length) return false;
  const half = Math.max(...running.map((animation) => animation.effect.getComputedTiming().endTime)) / 2;
  for (const animation of running) {
    animation.pause();
    animation.currentTime = half;
  }
  window.beesonHalfway = running;
  return true;
})()`;

export const stepResumed = `(() => {
  for (const animation of window.beesonHalfway ?? []) animation.play();
  window.beesonHalfway = [];
  return true;
})()`;

export const stepsSheet = (frames) => `(async () => {
  const frames = ${JSON.stringify(frames)};
  const t0 = performance.now();
  const images = await Promise.all(frames.map(({ shot }) => new Promise((done, fail) => {
    const image = new Image();
    image.onload = () => done(image);
    image.onerror = fail;
    image.src = 'data:image/' + (shot.startsWith('/9j/') ? 'jpeg' : 'png') + ';base64,' + shot;
  })));
  const t1 = performance.now();
  const width = 960;
  const height = Math.round(width * images[0].naturalHeight / images[0].naturalWidth);
  const gap = 8;
  const columns = Math.min(frames.length, Math.max(2, Math.ceil(Math.sqrt(9 * frames.length / 16))));
  const rows = Math.ceil(frames.length / columns);
  const canvas = document.createElement('canvas');
  canvas.width = columns * width + (columns + 1) * gap;
  canvas.height = rows * height + (rows + 1) * gap;
  const context = canvas.getContext('2d');
  context.fillStyle = '#808080';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = 'bold 28px sans-serif';
  context.textBaseline = 'top';
  images.forEach((image, i) => {
    const x = gap + (i % columns) * (width + gap);
    const y = gap + Math.floor(i / columns) * (height + gap);
    context.drawImage(image, x, y, width, height);
    const label = frames[i].label;
    context.fillStyle = 'rgba(0, 0, 0, 0.75)';
    context.fillRect(x, y, context.measureText(label).width + 24, 44);
    context.fillStyle = '#ffffff';
    context.fillText(label, x + 12, y + 8);
  });
  const t2 = performance.now();
  const out = canvas.toDataURL('image/png').split(',')[1];
  (window.sheetTimes ??= []).push([frames.length, Math.round(t1 - t0), Math.round(t2 - t1), Math.round(performance.now() - t2), canvas.width + 'x' + canvas.height]);
  return out;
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
    const shapes = 'path, use, text, rect, circle, ellipse, line, polyline, polygon, image';
    const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const drawn = (part) => !part.closest('defs, clipPath, mask, symbol, pattern, marker');
    const seen = (box) => box && (box.width > 0 || box.height > 0);
    const boxOf = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const cut = (a, b) => {
      const left = Math.max(a.left, b.left);
      const top = Math.max(a.top, b.top);
      const width = Math.min(a.right, b.right) - left;
      const height = Math.min(a.bottom, b.bottom) - top;
      return width >= 0 && height >= 0 ? boxOf(left, top, width, height) : null;
    };
    const plotMarks = (plot) => {
      const svg = plot.querySelector('.plot-area > svg');
      const view = svg?.viewBox.baseVal;
      if (!view?.width) return [];
      const frame = svg.getBoundingClientRect();
      const k = frame.width / view.width;
      const clipped = (part) => {
        let box = part.getBoundingClientRect();
        for (let g = part.closest('[clip-path]'); box && g && svg.contains(g); g = g.parentElement.closest('[clip-path]')) {
          const shape = svg.getElementById(g.getAttribute('clip-path').match(/#([^)]+)/)?.[1] ?? '')?.firstElementChild;
          if (!shape) continue;
          const clip = shape.getBBox();
          box = cut(box, boxOf(frame.left + (clip.x - view.x) * k, frame.top + (clip.y - view.y) * k, clip.width * k, clip.height * k));
        }
        return box;
      };
      const marks = [...svg.querySelectorAll(shapes)].filter((part) => drawn(part) && !part.matches('.plot-region') && visible(part)).map(clipped);
      const controls = [...plot.querySelectorAll('.plot-label, .plot-tabs button, .plot-bar > *')].filter(visible).map((el) => el.getBoundingClientRect());
      return [...marks, ...controls].filter(seen);
    };
    const pictureOf = (el, box) => {
      const style = getComputedStyle(el);
      const width = el.naturalWidth ?? el.videoWidth ?? el.width;
      const height = el.naturalHeight ?? el.videoHeight ?? el.height;
      if (!['contain', 'scale-down'].includes(style.objectFit) || !width || !height || !/^(transparent|rgba\(.*,\s*0\))$/.test(style.backgroundColor)) return box;
      const fit = Math.min(box.width / width, box.height / height, style.objectFit === 'scale-down' ? scale : Infinity);
      const edges = { left: 'x', right: 'x', top: 'y', bottom: 'y' };
      const tokens = style.objectPosition.split(/\s+/);
      const place = {};
      const bare = [];
      for (let i = 0; i < tokens.length; i++) {
        if (!edges[tokens[i]]) bare.push(tokens[i] === 'center' ? '50%' : tokens[i]);
        else place[edges[tokens[i]]] = [tokens[i], tokens[i + 1] && !edges[tokens[i + 1]] && tokens[i + 1] !== 'center' ? tokens[++i] : '0%'];
      }
      for (const axis of ['x', 'y']) place[axis] ??= ['left', bare.shift() ?? '50%'];
      const at = (v, free) => (v.endsWith('%') ? (parseFloat(v) / 100) * free : parseFloat(v) * scale);
      const offset = ([edge, v], free) => (edge === 'right' || edge === 'bottom' ? free - at(v, free) : at(v, free));
      const x = offset(place.x, box.width - width * fit);
      const y = offset(place.y, box.height - height * fit);
      return Number.isFinite(x) && Number.isFinite(y) ? boxOf(box.left + x, box.top + y, width * fit, height * fit) : box;
    };
    const sample = document.createElement('canvas');
    const inkOf = (canvas, box) => {
      const k = Math.min(1, 256 / Math.max(canvas.width, canvas.height));
      const w = Math.max(1, Math.round(canvas.width * k));
      const h = Math.max(1, Math.round(canvas.height * k));
      sample.width = w;
      sample.height = h;
      let alpha;
      try {
        const context = sample.getContext('2d', { willReadFrequently: true });
        context.drawImage(canvas, 0, 0, w, h);
        alpha = context.getImageData(0, 0, w, h).data;
      } catch {
        return box;
      }
      let left = w, top = h, right = -1, bottom = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!alpha[4 * (y * w + x) + 3]) continue;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
      if (right < 0) return box;
      return boxOf(box.left + (left * box.width) / w, box.top + (top * box.height) / h, ((right + 1 - left) * box.width) / w, ((bottom + 1 - top) * box.height) / h);
    };
    const partsOf = (f) => {
      if (f.el.matches('canvas')) return [inkOf(f.el, pictureOf(f.el, f.r))];
      if (f.el.matches('img, video')) return [pictureOf(f.el, f.r)];
      if (f.el.matches('.plot')) return plotMarks(f.el);
      if (!f.el.matches('.tikz')) return [f.r];
      const parts = [...f.el.querySelectorAll(shapes.replace(/(^|, )/g, '$1svg '))].filter(drawn).map((part) => part.getBoundingClientRect()).filter(seen);
      return parts.length ? parts : [f.r];
    };
    const figs = [...slide.querySelectorAll(figureSel)]
      .filter((f) => !f.closest('.plate, .backdrop, .surface, aside.notes') && !f.parentElement?.closest('.plot') && f.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map((f) => ({ el: f, r: f.getBoundingClientRect(), kind: f.matches('table') ? 'table' : f.matches('pre') ? 'code' : f.matches('.plot') ? 'plot' : f.matches('.tikz') ? 'TikZ figure' : f.matches('.qr') ? 'QR code' : f.matches('video') ? 'video' : f.matches('tycho-viewer') ? 'scene' : 'figure' }))
      .filter((f) => f.r.width > 2 && f.r.height > 2);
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
        if (lines.some((l) => (f.parts ??= partsOf(f)).some((part) => meets(l, part)))) overlaps.push({ text: textOf(el), kind: f.kind });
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
