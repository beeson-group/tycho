import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { deckSettled, deckUrl, launch } from './chrome.mjs';
import { figureProblems } from './figures.mjs';
import { pdfFigureProblems } from './pdf-figures.mjs';
import { allowable, allowedOf, headingProblems, notesProblem, outsideProblems, overlapProblems, slideFacts, stepHalfway, stepProblems, stepResumed, stepSettled, stepsMeasured, stepWatch } from './slide-problems.mjs';
import { deckTex } from './tex.mjs';
import { launch as launchWebDriver, serve } from './webdriver.mjs';

const { values: options } = parseArgs({
  options: {
    browser: { type: 'string', default: 'chrome' },
    deck: { type: 'string', default: 'index.html' },
    themes: { type: 'string', default: 'dark,light' },
    out: { type: 'string', default: 'check' },
  },
});
const themes = options.themes.split(',');
const stepDelay = 250;
const halfSize = { x: 0, y: 0, width: 1920, height: 1080, scale: 0.5 };

const listSlides = `[...document.querySelectorAll('.reveal .slides > section')].flatMap((s, h) => {
  const stack = s.querySelectorAll(':scope > section');
  return stack.length ? [...stack].map((_, v) => [h, v]) : [[h, 0]];
})`;

const deckProblems = `[
  ...[...document.images].filter((image) => image.complete && !image.naturalWidth).map((image) => 'image not loaded: ' + image.src),
  ...[...document.fonts].filter((face) => face.status === 'error').map((face) => 'font not loaded: ' + face.family),
  ...[...document.querySelectorAll('[data-mjx-error], mjx-merror')].map((error) => 'formula not typeset: ' + (error.getAttribute('data-mjx-error') ?? error.textContent)),
  ...[...document.querySelectorAll('tycho-viewer')].map((viewer) => viewer.shadowRoot?.querySelector('.status.error')?.textContent).filter(Boolean),
  ...[...document.querySelectorAll('.plot-error')].map((error) => error.textContent),
  ...[...document.querySelectorAll('.qr-error')].map((error) => error.textContent),
  ...[...document.querySelectorAll('.tikz-error')].map((error) => error.textContent),
  ...[...Reveal.getCurrentSlide().querySelectorAll('mjx-container g[data-mml-node="mtext"][fill="red"][data-latex]')].map((name) => name.getAttribute('data-latex')).filter((name) => name.startsWith('\\\\')).map((name) => 'macro not defined: ' + name),
  ...[...Reveal.getCurrentSlide().querySelectorAll('cite[data-missing]')].flatMap((cite) => cite.dataset.n.split(',').filter((key) => !/^[0-9]+$/.test(key))).map((key) => 'citation of a key that is not in the bibliography: ' + key),
  ...[...Reveal.getCurrentSlide().querySelectorAll('p.theorem[data-missing]')].map((theorem) => 'theorem of a kind that is not defined: ' + theorem.dataset.kind),
  ...performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /^https?:/.test(name) && !name.startsWith(location.origin)).map((name) => 'network load: ' + name),
]`;

const texAsWritten = (text) => `(() => {
  const shown = window.beesonTex;
  try {
    new Function(${JSON.stringify(text)})();
    return JSON.stringify(window.beesonTex ?? null) === JSON.stringify(shown ?? null);
  } catch {
    return true;
  } finally {
    window.beesonTex = shown;
  }
})()`;

const videosWithoutPoster =`[...document.querySelectorAll('video:not([poster])')]
  .map((video) => video.getAttribute('src') ?? video.querySelector('source')?.getAttribute('src'))`;

const sheetOf = (frames) => `(async () => {
  const frames = ${JSON.stringify(frames)};
  const pictures = await Promise.all(frames.map(({ shot }) => new Promise((done, fail) => {
    const picture = new Image();
    picture.onload = () => done(picture);
    picture.onerror = fail;
    picture.src = 'data:image/' + (shot.startsWith('/9j/') ? 'jpeg' : 'png') + ';base64,' + shot;
  })));
  const width = 960;
  const height = Math.round(width * pictures[0].naturalHeight / pictures[0].naturalWidth);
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
  pictures.forEach((picture, i) => {
    const x = gap + (i % columns) * (width + gap);
    const y = gap + Math.floor(i / columns) * (height + gap);
    context.drawImage(picture, x, y, width, height);
    const label = frames[i].label;
    context.fillStyle = 'rgba(0, 0, 0, 0.75)';
    context.fillRect(x, y, context.measureText(label).width + 24, 44);
    context.fillStyle = '#ffffff';
    context.fillText(label, x + 12, y + 8);
  });
  return canvas.toDataURL('image/png').split(',')[1];
})()`;

mkdirSync(options.out, { recursive: true });
const failures = [];
const allowed = [];

function report(where, allow, problem) {
  (allowedOf(allow).names.includes(problem.kind) ? allowed : failures).push(`${where}: ${problem.text}`);
}
const fresh = deckTex(options.deck);
const written = existsSync(fresh.file) ? readFileSync(fresh.file, 'utf8') : null;
const sources = ['preamble.tex', 'references.bib'].some((name) => existsSync(join(dirname(options.deck), name)));
if (written === null ? sources : written !== fresh.text) failures.push('tex.js is not the one written from preamble.tex and references.bib: run npm run tex');
failures.push(...figureProblems(options.deck));
failures.push(...pdfFigureProblems(options.deck));
const browser = await (options.browser === 'chrome' ? launch() : launchWebDriver(options.browser));
const server = options.browser === 'safari' ? await serve(dirname(options.deck)) : null;

function deckAt(query, hash) {
  const url = new URL(deckUrl(options.deck, query, hash));
  return server ? `${server.origin}/${basename(options.deck)}${url.search}${url.hash}` : url.href;
}

async function checkPhone() {
  const page = await browser.newPage({ width: 390, height: 844, mobile: true });
  await page.goto(deckAt());
  await page.waitFor(deckSettled);
  if (await page.evaluate('Reveal.isScrollView()')) failures.push('phone: the scroll view of reveal.js is on');
  const reached = await page.evaluate(`(() => {
    const box = document.querySelector('.theme-switch').getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2 - 15, box.y + box.height / 2 + 15);
    return !!at?.closest('.theme-switch');
  })()`);
  if (!reached) failures.push('phone: a tap 15 px from the mode button does not reach it');
  const swiped = await page.evaluate(`(() => {
    const viewer = document.querySelector('tycho-viewer');
    if (!viewer) return false;
    const { h, v } = Reveal.getIndices(viewer.closest('section'));
    Reveal.slide(h, v);
    const drag = (type, clientX) => {
      viewer.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', clientX, clientY: 300, bubbles: true }));
    };
    drag('pointerdown', 300);
    drag('pointermove', 100);
    drag('pointerup', 100);
    return Reveal.getIndices().h !== h;
  })()`);
  if (swiped) failures.push('phone: a drag in the viewer changes the slide');
  for (const error of page.errors) failures.push(`phone: ${error}`);
  await page.close();
}

async function checkDesktop() {
  const page = await browser.newPage();
  await page.goto(deckAt('still'));
  await page.waitFor(deckSettled);
  const offset = await page.evaluate(`(() => {
    Reveal.triggerKey(80);
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 300 }));
    const box = document.querySelector('.pointer-dot').getBoundingClientRect();
    return Math.hypot(box.x + box.width / 2 - 400, box.y + box.height / 2 - 300);
  })()`);
  if (offset > 1) failures.push(`pointer: the dot is ${offset.toFixed(1)} px from the pointer`);
  await page.evaluate(String.raw`window.MathJax?.tex2svgPromise('\\ce{H2O}').then(() => true)`);
  for (const error of [...page.errors, ...(await page.evaluate(deckProblems))]) failures.push(`behaviors: ${error}`);
  if (written !== null && !(await page.evaluate(texAsWritten(written)))) {
    failures.push('a script of the deck changes window.beesonTex after tex.js is read, and the editor in a session reads tex.js again: write the change into preamble.tex or references.bib and run npm run tex');
  }
  for (const video of await page.evaluate(videosWithoutPoster)) {
    failures.push(`video without a poster: ${video}, give it a poster attribute, since it is printed in the PDF`);
  }
  await page.close();
}

async function checkAtWindowsScaling() {
  const page = await browser.newPage({ scale: 1.25 });
  await page.goto(deckAt('still'));
  await page.waitFor(deckSettled);
  await page.evaluate(`(() => {
    const viewer = document.querySelector('tycho-viewer');
    if (!viewer) return;
    const { h, v } = Reveal.getIndices(viewer.closest('section'));
    Reveal.slide(h, v);
  })()`);
  await new Promise((done) => setTimeout(done, 1000));
  for (const error of page.errors) failures.push(`scaled: ${error}`);
  await page.close();
}

async function checkEditor() {
  const page = await browser.newPage();
  await page.goto(deckAt('edit&still'));
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  const text = readFileSync(options.deck, 'utf8');
  const opened = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`);
  for (const problem of opened.problems) failures.push(`editor: slide ${problem.slide}, ${problem.tag}: ${problem.reason}`);
  if (opened.texts && (await page.evaluate('window.BeesonEditor.render()')) !== text) {
    failures.push('editor: the deck written back without an edit differs from the file');
  }
  console.log(`editor: ${opened.texts} texts on ${opened.sections} slides, saved ${opened.supported ? 'in place' : 'as a download'}`);
  for (const error of [...page.errors, ...(await page.evaluate(deckProblems))]) failures.push(`editor: ${error}`);
  await page.close();
}

async function checkHeads() {
  const page = await browser.newPage({ motion: true });
  await page.goto(deckAt());
  await page.waitFor(deckSettled);
  if (await page.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
    console.log('heads: not checked, since the browser prefers reduced motion');
    await page.close();
    return;
  }
  const after = await page.evaluate(`(() => {
    const headed = Beeson.backdrops.find((backdrop) => backdrop.headed);
    if (!headed) return null;
    const { h, v } = Reveal.getIndices(headed.el.closest('section'));
    const step = headed.el.closest('.fragment');
    Reveal.slide(h, v, step ? Number(step.dataset.fragmentIndex) : undefined);
    return headed.headAfter;
  })()`);
  if (after !== null) {
    let blank = true;
    for (let i = 0; blank && i < 60 + Math.ceil(4 * after); i++) {
      await new Promise((done) => setTimeout(done, 250));
      blank = await page.evaluate(`(() => {
        const live = Beeson.backdrops.find((backdrop) => backdrop.raf && backdrop.headed);
        if (!live) return true;
        const { width, height } = live.head;
        return !live.head.getContext('2d').getImageData(0, 0, width, height).data.some(Boolean);
      })()`);
    }
    if (blank) failures.push('backdrop: the heads are not painted during a trace');
  }
  await page.close();
}

async function listDrafts() {
  const page = await browser.newPage();
  const drafts = await page.evaluate(`[...new DOMParser().parseFromString(${JSON.stringify(readFileSync(options.deck, 'utf8'))}, 'text/html').querySelectorAll('.reveal .slides > section')]
    .flatMap((slide, i) => slide.hasAttribute('data-draft') ? ['draft: slide ' + (i + 1) + ', ' + (slide.querySelector('h1, h2')?.textContent.replace(/\\s+/g, ' ').trim() || 'without a heading')] : [])`);
  for (const draft of drafts) console.log(draft);
  await page.close();
}

try {
  await listDrafts();
  for (const theme of themes) {
    for (const file of readdirSync(options.out)) {
      if ((file.startsWith(`${theme}-`) || file.startsWith(`steps-${theme}-`)) && file.endsWith('.png')) rmSync(join(options.out, file));
    }

    const first = await browser.newPage();
    await first.goto(deckAt(`theme=${theme}&still`));
    await first.waitFor(deckSettled);
    const slides = await first.evaluate(listSlides);
    await first.close();
    const named = (h, v) => `slide ${slides.findIndex(([sh, sv]) => sh === h && sv === v) + 1} (#/${h}/${v})`;
    const seen = [];

    for (const [n, [h, v]] of slides.entries()) {
      const name = `${theme}-${String(n + 1).padStart(2, '0')}.png`;
      for (let opens = 1; ; opens++) {
        const page = await browser.newPage();
        await page.goto(deckAt(`theme=${theme}&still`, `/${h}/${v}`));
        await page.waitFor(deckSettled);
        const at = await page.evaluate('Reveal.getIndices()');
        if (at.h !== h || (at.v ?? 0) !== v) {
          page.errors.push(`opened at #/${at.h}/${at.v ?? 0}, set hash: true in Reveal.initialize`);
        }
        const shot = await page.screenshot();
        const facts = { ...(await page.evaluate(slideFacts)), name: `${name} (#/${h}/${v})` };
        const errors = [...page.errors, ...(await page.evaluate(deckProblems))];
        await page.close();
        if (opens === 1 && errors.some((error) => error.startsWith('WebGL is not available'))) continue;
        writeFileSync(join(options.out, name), shot);
        seen.push(facts);
        if (theme === themes[0]) {
          const notes = notesProblem(facts);
          if (notes) report(named(h, v), facts.allow, notes);
          const { names, unknown } = allowedOf(facts.allow);
          if (names.length) console.log(`${named(h, v)} allows ${names.join(', ')} with data-allow`);
          if (unknown.length) failures.push(`${named(h, v)}: data-allow names ${unknown.join(', ')}, which the check does not know: write ${allowable.join(', ')}`);
        }
        for (const error of errors) failures.push(`${name} (#/${h}/${v}): ${error}`);
        break;
      }
    }
    console.log(`${theme}: ${slides.length} slides saved to ${options.out}/${theme}-*.png`);
    for (const problem of headingProblems(seen)) report(problem.slide.name, problem.slide.allow, problem);

    const animated = await browser.newPage();
    await animated.goto(deckAt(`theme=${theme}`));
    await animated.waitFor(deckSettled);
    let steps = 1;
    const atEnd = 'Reveal.isLastSlide() && !Reveal.availableFragments().next';
    const measured = theme === themes[0] && (await animated.evaluate(stepsMeasured)) && (await animated.evaluate(stepWatch));
    if (theme === themes[0] && !measured) console.log(`copies, moves, and words off the slide: not measured, since this browser lacks checkVisibility or getAnimations`);
    let shown = measured ? await animated.evaluate('beesonStep()') : null;
    const settles = await animated.evaluate(`typeof document.getAnimations === 'function'`);
    const frames = slides.map(() => []);
    let at = await animated.evaluate('Reveal.getIndices()');
    let step = 0;
    const slideOf = ({ h, v }) => slides.findIndex(([sh, sv]) => sh === h && sv === (v ?? 0));
    const capture = async (label) => frames[slideOf(at)]?.push({ label, shot: (await animated.screenshot(halfSize, 'jpeg')).toString('base64') });
    if (settles) await animated.waitFor(stepSettled, 60000);
    await capture('step 0');
    const ended = (found) => {
      for (const problem of outsideProblems(found)) report(named(found.h, found.v), found.allow, problem);
      for (const problem of overlapProblems(found)) {
        if (!allowedOf(found.allow).names.includes('overlap')) console.log(`overlap notice: ${named(found.h, found.v)}: ${problem.text}`);
      }
    };
    while (steps < 1000 && !(await animated.evaluate(atEnd))) {
      await animated.evaluate('Reveal.next()');
      const faded = new Promise((done) => setTimeout(done, stepDelay));
      const next = await animated.evaluate('Reveal.getIndices()');
      const within = next.h === at.h && (next.v ?? 0) === (at.v ?? 0);
      step = within ? step + 1 : 0;
      at = next;
      if (within && (await animated.evaluate(stepHalfway))) {
        await capture(`step ${step - 1} to ${step}`);
        await animated.evaluate(stepResumed);
      }
      await faded;
      if (settles) await animated.waitFor(stepSettled, 60000);
      await capture(`step ${step}`);
      if (measured) {
        const found = await animated.evaluate('beesonStep()');
        if (found.h !== shown.h || found.v !== shown.v) ended(shown);
        shown = found;
        for (const problem of stepProblems(found)) report(named(found.h, found.v), found.allow, problem);
      }
      steps += 1;
    }
    if (shown) ended(shown);
    await new Promise((done) => setTimeout(done, 1000));
    console.log(`${theme}: ${steps} steps run with animations`);
    const sheets = await browser.newPage();
    for (const [n, slideFrames] of frames.entries()) {
      if (!slideFrames.length) continue;
      writeFileSync(join(options.out, `steps-${theme}-${String(n + 1).padStart(2, '0')}.png`), Buffer.from(await sheets.evaluate(sheetOf(slideFrames)), 'base64'));
    }
    await sheets.close();
    console.log(`${theme}: ${frames.filter((slideFrames) => slideFrames.length).length} sheets of steps saved to ${options.out}/steps-${theme}-*.png`);
    for (const error of animated.errors) failures.push(`${theme} animated run: ${error}`);
    await animated.close();
  }
  if (options.browser === 'chrome') {
    await checkPhone();
    await checkAtWindowsScaling();
  }
  await checkDesktop();
  await checkHeads();
  await checkEditor();
} finally {
  await browser.close();
  server?.close();
}

for (const problem of allowed) console.log(`allowed with data-allow: ${problem}`);
if (failures.length) {
  console.error(`${failures.length} page errors:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log('no page errors');
