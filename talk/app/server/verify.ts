import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { deckSettled, deckUrl, launch } from '../../scripts/chrome.mjs';
import { allowable, allowedOf, headingProblems, notesProblem, outsideProblems, overlapProblems, slideFacts, stepHalfway, stepProblems, stepResumed, stepSettled, stepsMeasured, stepsSheet, stepWatch } from '../../scripts/slide-problems.mjs';
import { applyTextEdits, classesOf, tokenize, type Attr, type Range, type TextEdit, type Token } from '../../src/editor/tokens.ts';
import { paperIn, slideSizeOf } from '../../src/paper.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { VOID } from '../../src/session/slides.ts';
import type { ServerConfig } from './config.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import type { ProjectPool } from './pool.ts';
import { offline, projectTex } from './exports.ts';
import { stage, stageProxy, type Staged } from './stage.ts';

export type VerifyProblem = {
  slide: number;
  kind: string;
  text: string;
  allowed?: boolean;
};

export type VerifyImage = {
  slide: number;
  mode: 'dark' | 'light';
  base64: string;
  kind?: 'steps';
};

const HALF_SIZE = { x: 0, y: 0, width: 1920, height: 1080, scale: 0.5 };

export type VerifyResult = {
  version: string;
  slidesChecked: number[];
  totalSlides: number;
  durationMs: number;
  problems: VerifyProblem[];
  allowed: VerifyProblem[];
  images: VerifyImage[];
  message?: string;
  cached?: boolean;
};

type BrowserHandle = Awaited<ReturnType<typeof launch>>;
export type LaunchBrowser = (options: { proxy: string; low?: boolean }) => Promise<Pick<BrowserHandle, 'newPage' | 'close'>>;
type Warm = { browser: BrowserHandle | null; launching: Promise<BrowserHandle> | null };
type PageHandle = Awaited<ReturnType<BrowserHandle['newPage']>>;

const DECK_PROBLEMS = `[
  ...[...document.images].filter((image) => image.complete && !image.naturalWidth).map((image) => 'image not loaded: ' + image.src),
  ...[...document.fonts].filter((face) => face.status === 'error').map((face) => 'font not loaded: ' + face.family),
  ...[...document.querySelectorAll('[data-mjx-error], mjx-merror')].map((error) => 'formula not typeset: ' + (error.getAttribute('data-mjx-error') ?? error.textContent)),
  ...[...document.querySelectorAll('.plot-error')].map((error) => error.textContent),
  ...[...document.querySelectorAll('.qr-error')].map((error) => error.textContent),
  ...[...document.querySelectorAll('.tikz-error')].map((error) => error.textContent),
  ...[...Reveal.getCurrentSlide().querySelectorAll('mjx-container g[data-mml-node="mtext"][fill="red"][data-latex]')].map((name) => name.getAttribute('data-latex')).filter((name) => name.startsWith('\\\\')).map((name) => 'macro not defined: ' + name),
  ...[...Reveal.getCurrentSlide().querySelectorAll('cite[data-missing]')].flatMap((cite) => cite.dataset.n.split(',').filter((key) => !/^[0-9]+$/.test(key))).map((key) => 'citation of a key that is not in the bibliography: ' + key),
  ...[...Reveal.getCurrentSlide().querySelectorAll('p.theorem[data-missing]')].map((theorem) => 'theorem of a kind that is not defined: ' + theorem.dataset.kind),
]`;

const LIST_SLIDES = `[...document.querySelectorAll('.reveal .slides > section')].flatMap((s, h) => {
  const stack = s.querySelectorAll(':scope > section');
  return stack.length ? [...stack].map((_, v) => [h, v]) : [[h, 0]];
})`;

type StartTag = Extract<Token, { type: 'start' }>;
type DeckSlides = { leaves: string[]; tags: StartTag[]; ranges: Range[]; coords: [number, number][]; frame: string; sections: number };

export function deckSlides(html: string, tokens = tokenize(html)): DeckSlides {
  const tops: { tag: StartTag; start: number; open: number; end: number; children: { tag: StartTag; start: number; end: number }[] }[] = [];
  const stack: { tag: StartTag; name: string; start: number }[] = [];
  const opened = new Map<string, number[]>();
  let sections = 0;
  const push = (tag: StartTag) => {
    const { name, start } = tag;
    const at = opened.get(name);
    if (at) at.push(stack.length);
    else opened.set(name, [stack.length]);
    stack.push({ tag, name, start });
  };
  const close = (at: number, end: number) => {
    const top = tops[tops.length - 1];
    if (at === 1 && stack[1].name === 'section') top.end = end;
    else if (at === 2 && stack[1].name === 'section' && stack[2].name === 'section') top.children.push({ tag: stack[2].tag, start: stack[2].start, end });
  };
  for (const t of tokens) {
    if (!stack.length) {
      if (t.type === 'start' && t.name === 'div' && classesOf(t).includes('slides')) push(t);
      continue;
    }
    if (t.type === 'start' && !VOID.has(t.name)) {
      if (t.name === 'section') sections++;
      if (stack.length === 1 && t.name === 'section') tops.push({ tag: t, start: t.start, open: t.end, end: html.length, children: [] });
      push(t);
    } else if (t.type === 'end') {
      const at = opened.get(t.name)?.at(-1) ?? -1;
      if (at < 0) continue;
      for (let i = stack.length - 1; i >= Math.max(at, 1); i--) close(i, i === at ? t.end : t.start);
      for (let i = stack.length - 1; i >= at; i--) opened.get(stack[i].name)!.pop();
      stack.length = at;
      if (!at) break;
    }
  }
  const leaves: string[] = [];
  const tags: StartTag[] = [];
  const ranges: Range[] = [];
  const coords: [number, number][] = [];
  let frame = '';
  let from = 0;
  tops.forEach((top, h) => {
    const openTag = html.slice(top.start, top.open);
    if (!top.children.length) {
      leaves.push(html.slice(top.start, top.end));
      tags.push(top.tag);
      ranges.push({ start: top.start, end: top.end });
      coords.push([h, 0]);
    }
    frame += html.slice(from, top.start);
    from = top.open;
    top.children.forEach((child, v) => {
      const loose = html.slice(from, child.start);
      if (loose.trim()) frame += loose;
      from = child.end;
      leaves.push(`${openTag}${html.slice(child.start, child.end)}`);
      tags.push(child.tag);
      ranges.push({ start: child.start, end: child.end });
      coords.push([h, v]);
    });
    from = top.end;
  });
  return { leaves, tags, ranges, coords, frame: frame + html.slice(from), sections };
}

export function leafSlides(html: string): string[] {
  return deckSlides(html).leaves;
}

export const attrOf = (tag: StartTag, name: string): Attr | undefined => tag.attrs.find((a) => a.name === name);
const isHidden = (tag: StartTag): boolean => attrOf(tag, 'data-visibility')?.value === 'hidden';
const dropped = (html: string, { start, end }: Attr): TextEdit => ({ start: /\s/.test(html[start - 1]) ? start - 1 : start, end, text: '' });
const added = ({ start, name }: StartTag, text: string): TextEdit => ({ start: start + 1 + name.length, end: start + 1 + name.length, text: ` ${text}` });

export const coverIn = (tags: StartTag[]): number => {
  const chosen = tags.findIndex((tag) => attrOf(tag, 'data-cover'));
  return (chosen < 0 ? Math.max(0, tags.findIndex((tag) => !isHidden(tag))) : chosen) + 1;
};
export const coverMarks = (html: string, tags: StartTag[]): TextEdit[] => tags.flatMap((tag) => tag.attrs.filter((a) => a.name === 'data-cover').map((a) => dropped(html, a)));

export const coverOf = (html: string): number => coverIn(deckSlides(html).tags);

export function withCover(html: string, slide: number): string {
  const { tags } = deckSlides(html);
  if (!tags[slide - 1]) throw new Error('slide not found');
  return applyTextEdits(html, [added(tags[slide - 1], 'data-cover'), ...coverMarks(html, tags)]);
}

const withLeaves = (html: string): string =>
  applyTextEdits(
    html,
    deckSlides(html).tags.flatMap((tag, i) => [added(tag, `data-leaf="${i + 1}"`), ...(isHidden(tag) ? [dropped(html, attrOf(tag, 'data-visibility')!)] : [])]),
  );

export function diffChangedSlides(checked: Set<string> | undefined, slides: string[]): number[] {
  if (!checked) return slides.map((_, i) => i + 1);
  return slides.flatMap((slide, i) => (checked.has(hashOf(slide)) ? [] : [i + 1]));
}

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('base64url').slice(0, 22);

const UNSTAGED = new Set(['index.html', 'project.json']);

export type Input = { path: string; size: number; stamp: string };

export function inputsOf(root: string): Input[] {
  const found: Input[] = [];
  const walk = (dir: string, rel: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith('.') || (!rel && UNSTAGED.has(entry.name))) continue;
      const abs = join(dir, entry.name);
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, path);
      else if (entry.isFile()) {
        try {
          const info = statSync(abs);
          found.push({ path, size: info.size, stamp: `${path}\0${info.size}\0${info.mtimeMs}\n` });
        } catch {}
      }
    }
  };
  walk(root, '');
  return found;
}

export const inputsStamp = (root: string, tex: string | null): string => hashOf([tex ?? '', ...inputsOf(root).map(({ stamp }) => stamp)].join(''));

const CLOSE_WAIT_MS = 10_000;
export const CHECK_MS = 30 * 60_000;
const THUMBNAIL_MS = 2 * 60_000;
const ALL_STEPS = 1e6;
export const PICTURE = {
  css: '.theme-switch, .slide-number, .progress, .scrub { visibility: hidden !important; } *, ::before, ::after { transition: none !important; }',
  talk: { width: 640, height: 360 },
  poster: { width: 432, height: 600 },
};
const pictureSize = (html: string, poster: boolean): { width: number; height: number } => {
  const paper = paperIn(html);
  if (!paper) return poster ? PICTURE.poster : PICTURE.talk;
  const { width, height } = slideSizeOf(paper);
  return { width: Math.round(width / 3), height: Math.round(height / 3) };
};
const CACHE_BYTES = 32 * 1024 * 1024;
const STEP_GUARD = 500;
export const MODES = ['dark', 'light'] as const;
export type Mode = (typeof MODES)[number];

type Facts = { allow: string | null; words: number; layout: string; heading: { left: number; top: number } | null };
type Known = { stamp: string; checked: Set<string>; facts: Map<string, Record<'dark' | 'light', Facts>> };

const sizeOf = (result: VerifyResult): number => result.images.reduce((sum, image) => sum + image.base64.length, 0) + 4096;

export class WarmVerifier {
  private readonly config: ServerConfig;
  private readonly pool: ProjectPool;
  private readonly log: (message: string) => void;
  private readonly checking: Warm = { browser: null, launching: null };
  private readonly previewing: Warm = { browser: null, launching: null };
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private active = 0;
  private waiters: { admit: () => void; refuse: (e: Error) => void; preview: boolean }[] = [];
  private checks = 0;
  private readonly previews = new Set<AbortController>();
  private drained: (() => void)[] = [];
  private closed = false;
  private readonly known = new Map<string, Known>();
  private readonly cache = new Map<string, { projectId: string; result: VerifyResult; bytes: number }>();
  private cacheBytes = 0;
  private readonly closeWaitMs: number;
  private readonly stepGuard: number;
  private readonly checkMs: number;
  private readonly thumbnailMs: number;
  private readonly launchBrowser: LaunchBrowser;

  constructor(
    config: ServerConfig,
    pool: ProjectPool,
    log: (message: string) => void = () => {},
    closeWaitMs = CLOSE_WAIT_MS,
    stepGuard = STEP_GUARD,
    checkMs = CHECK_MS,
    thumbnailMs = THUMBNAIL_MS,
    launchBrowser: LaunchBrowser = launch as LaunchBrowser,
  ) {
    this.config = config;
    this.pool = pool;
    this.log = log;
    this.closeWaitMs = closeWaitMs;
    this.stepGuard = stepGuard;
    this.checkMs = checkMs;
    this.thumbnailMs = thumbnailMs;
    this.launchBrowser = launchBrowser;
  }

  evictProject(projectId: string): void {
    this.known.delete(projectId);
    for (const [key, entry] of this.cache) {
      if (entry.projectId !== projectId) continue;
      this.cache.delete(key);
      this.cacheBytes -= entry.bytes;
    }
  }

  private remember(key: string, projectId: string, result: VerifyResult): void {
    const bytes = sizeOf(result);
    if (bytes > CACHE_BYTES) return;
    const old = this.cache.get(key);
    if (old) {
      this.cache.delete(key);
      this.cacheBytes -= old.bytes;
    }
    this.cache.set(key, { projectId, result, bytes });
    this.cacheBytes += bytes;
    for (const [oldest, entry] of this.cache) {
      if (this.cacheBytes <= CACHE_BYTES) break;
      this.cache.delete(oldest);
      this.cacheBytes -= entry.bytes;
    }
  }

  private recall(key: string): VerifyResult | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.result;
  }

  private async acquire(preview = false): Promise<void> {
    if (this.closed) throw new Error('verifier closing');
    if (!preview) {
      this.checks++;
      for (const running of this.previews) running.abort();
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    while (this.active >= this.config.warmChromeTabs || (preview && this.checks)) {
      await new Promise<void>((admit, refuse) => this.waiters.push({ admit, refuse, preview }));
      if (this.closed) throw new Error('verifier closing');
    }
    this.active++;
  }

  private release(preview = false): void {
    this.active = Math.max(0, this.active - 1);
    if (!preview) this.checks--;
    const next = this.waiters.findIndex((waiter) => !waiter.preview || !this.checks);
    if (next >= 0) {
      this.waiters.splice(next, 1)[0].admit();
      return;
    }
    if (this.active === 0) for (const done of this.drained.splice(0)) done();
    if (this.active === 0 && !this.closed && this.config.warmChromeIdleMs > 0) {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (this.active === 0) void this.shutdownBrowsers();
      }, this.config.warmChromeIdleMs);
      this.idleTimer.unref();
    }
  }

  private async getBrowser(warm: Warm): Promise<BrowserHandle> {
    if (this.closed) throw new Error('verifier closing');
    if (warm.browser) return warm.browser;
    if (!warm.launching) {
      warm.launching = stageProxy()
        .then((proxy) => this.launchBrowser({ proxy, low: warm === this.previewing }))
        .then(async (b) => {
          warm.launching = null;
          if (this.closed) {
            await b.close().catch(() => {});
            throw new Error('verifier closing');
          }
          warm.browser = offline(b as BrowserHandle);
          return warm.browser;
        })
        .catch((err) => {
          warm.launching = null;
          throw err;
        });
    }
    return warm.launching;
  }

  private async shutdownBrowsers(): Promise<void> {
    await Promise.all([this.checking, this.previewing].map((warm) => this.shutdownBrowser(warm)));
  }

  private async shutdownBrowser(warm: Warm): Promise<void> {
    const b = warm.browser;
    warm.browser = null;
    if (!b) return;
    try {
      await b.close();
    } catch (e) {
      this.log(`warm chrome close error: ${(e as Error).message}`);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter.refuse(new Error('verifier closing'));
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.active > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const drained = new Promise<void>((done) => this.drained.push(done));
      const late = new Promise<boolean>((done) => (timer = setTimeout(() => done(true), this.closeWaitMs)));
      if (await Promise.race([drained.then(() => false), late])) this.log(`warm chrome closed with ${this.active} checks still running after ${this.closeWaitMs} ms`);
      clearTimeout(timer);
    }
    await Promise.allSettled([this.checking.launching, this.previewing.launching]);
    await this.shutdownBrowsers();
  }

  async thumbnails(
    root: string,
    themeVersion: string,
    mode: Mode,
    poster: boolean,
    slides: number[],
    keep: (slide: number, picture: Buffer) => void | Promise<void>,
    html: string,
    signal = new AbortController().signal,
    check?: DeckCheck,
  ): Promise<void> {
    const left = [...slides];
    while (left.length && !signal.aborted) {
      await this.acquire(true);
      const halt = new AbortController();
      this.previews.add(halt);
      if (this.checks) halt.abort();
      const stop = AbortSignal.any([signal, halt.signal]);
      let staged: Staged | null = null;
      let opening: Promise<PageHandle> | null = null;
      let page: PageHandle | null = null;
      const watch = this.watch(this.previewing, () => page, this.thumbnailMs);
      try {
        const stopped = new Promise<never>((_, refuse) => stop.addEventListener('abort', () => refuse(new Error('the thumbnail was stopped'))));
        stopped.catch(() => {});
        stop.throwIfAborted();
        staged = stage(root, withLeaves(html), projectTex(root, html, check), this.pool.theme.overlays);
        opening = this.getBrowser(this.previewing).then((browser) => browser.newPage(pictureSize(html, poster)));
        const draw = async ({ url, open }: Staged) => {
          page = await opening!;
          await open(page);
          await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
          await page.goto(deckUrl(url, `theme=${mode}&still`));
          await page.waitFor(deckSettled, 60_000);
          await page.evaluate(`document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(PICTURE.css)} }))`);
          while (left.length) {
            await page.evaluate(`(() => { const { h, v } = Reveal.getIndices(document.querySelector('[data-leaf="${left[0]}"]')); Reveal.slide(h, v, ${ALL_STEPS}); })()`);
            await page.waitFor(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
            await page.waitFor(deckSettled, 60_000);
            const picture = await page.screenshot(undefined, 'jpeg');
            if (stop.aborted) return;
            watch.stop();
            await keep(left.shift()!, picture);
            if (stop.aborted) return;
            watch.start();
          }
        };
        await Promise.race([draw(staged), stopped, watch.over]);
      } catch (e) {
        if (watch.late()) throw new Error(`the thumbnail was not displayed within ${Math.round(this.thumbnailMs / 1000)} s, hence it was stopped`);
        if (!stop.aborted) throw e;
      } finally {
        try {
          await (opening as Promise<PageHandle> | null)?.then((open) => open.close()).catch(() => {});
          staged?.cleanup();
        } finally {
          watch.stop();
          this.previews.delete(halt);
          this.release(true);
        }
      }
    }
  }

  private watch(warm: Warm, page: () => PageHandle | null, ms: number): { late: () => boolean; start: () => void; stop: () => void; over: Promise<never> } {
    let late = false;
    let timer: ReturnType<typeof setTimeout>;
    let refuse: (e: Error) => void;
    const over = new Promise<never>((_, fail) => (refuse = fail));
    over.catch(() => {});
    const end = async () => {
      late = true;
      const closed = await (page()?.close() ?? Promise.reject()).then(
        () => true,
        () => false,
      );
      if (!closed) await this.shutdownBrowser(warm);
      refuse(new Error('late'));
    };
    const stop = () => clearTimeout(timer);
    const start = () => {
      stop();
      timer = setTimeout(end, ms);
    };
    start();
    return { late: () => late, start, stop, over };
  }

  async check(options: {
    projectId: string;
    projectSlug: string;
    themeVersion: string;
    slides?: number[];
    changedOnly?: boolean;
    includeImages?: boolean;
  }): Promise<VerifyResult> {
    const t0 = performance.now();
    if (this.closed) throw new Error('verifier closing');
    return this.pool.lease(options.projectId, options.projectSlug, options.themeVersion, (session) => this.run(session!, options, t0));
  }

  private async run(
    session: ProjectSession,
    options: { projectId: string; themeVersion: string; slides?: number[]; changedOnly?: boolean; includeImages?: boolean },
    t0: number,
  ): Promise<VerifyResult> {
    const html = session.authority.text;
    const version = session.authority.version;
    const source = deckSlides(html);
    const slides = source.leaves;
    const totalSlides = slides.length;
    let hashes = slides.map(hashOf);
    const tex = projectTex(session.root, html, session.authority.check);
    const stamp = `${options.themeVersion}:${inputsStamp(session.root, tex)}:${hashOf(source.frame)}`;
    let known = this.known.get(options.projectId);
    if (known && known.stamp !== stamp) known = undefined;
    const includeImages = options.includeImages !== false;
    const empty = (message: string): VerifyResult => ({ version, slidesChecked: [], totalSlides, durationMs: Math.round(performance.now() - t0), problems: [], allowed: [], images: [], message });

    let requested: number[];
    if (options.slides && options.slides.length) {
      requested = [...new Set(options.slides.filter((n) => Number.isInteger(n) && n >= 1 && n <= totalSlides))].sort((a, b) => a - b);
      if (!requested.length) return empty(`the deck has ${totalSlides} slides`);
    } else if (options.changedOnly) {
      requested = diffChangedSlides(known?.checked, slides);
      if (!requested.length) return empty('no changed slides');
    } else {
      requested = slides.map((_, i) => i + 1);
    }

    const cacheKey = [options.projectId, version, stamp, includeImages ? 'img' : 'noimg', requested.join(',')].join('|');
    const hit = this.recall(cacheKey);
    if (hit) return { ...hit, cached: true, durationMs: Math.round(performance.now() - t0) };

    const resolved = this.pool.theme;
    await this.acquire();
    let staged: Staged | null = null;
    let page: PageHandle | null = null;
    const watch = this.watch(this.checking, () => page, this.checkMs);
    try {
      staged = stage(session.root, html, tex, resolved.overlays);
      const browser = await this.getBrowser(this.checking);
      page = await browser.newPage();
      await staged.open(page);
      await page.goto(deckUrl(staged.url, 'theme=dark&still'));
      await page.waitFor(deckSettled);
      const listed: unknown = await page.evaluate(LIST_SLIDES);
      const coords =
        Array.isArray(listed) && listed.every((c) => Array.isArray(c) && c.length === 2 && c.every(Number.isSafeInteger)) ? (listed as [number, number][]) : [];
      if (coords.length > source.sections || !Array.isArray(listed)) {
        const shown = Array.isArray(listed) ? listed.length : 'no list of';
        const text = `reveal.js shows ${shown} slides, and the source of the deck has ${source.sections} sections, hence the deck was not checked`;
        return {
          version,
          slidesChecked: [],
          totalSlides,
          durationMs: Math.round(performance.now() - t0),
          problems: [{ slide: 1, kind: 'slides', text }],
          allowed: [],
          images: [],
        };
      }
      const agrees = JSON.stringify(coords) === JSON.stringify(source.coords);
      if (!agrees) {
        this.log(`the slides of the source of ${options.projectId} do not match the slides of reveal.js, checking all of them`);
        hashes = coords.map((_, i) => `${version}:${i}`);
        known = undefined;
        if (!options.slides?.length) requested = coords.map((_, i) => i + 1);
      }
      const measured = (await page.evaluate(stepsMeasured)) && (await page.evaluate(stepWatch));
      const problems: VerifyProblem[] = [];
      const allowed: VerifyProblem[] = [];
      const images: VerifyImage[] = [];
      const seen = new Set<string>();
      const report = (slideNo: number, allow: string | null, problem: { kind: string; text: string }) => {
        const key = `${slideNo}\0${problem.kind}\0${problem.text}`;
        if (seen.has(key)) return;
        seen.add(key);
        const isAllowed = allowedOf(allow).names.includes(problem.kind);
        const entry: VerifyProblem = { slide: slideNo, kind: problem.kind, text: problem.text, ...(isAllowed ? { allowed: true } : {}) };
        if (isAllowed) allowed.push(entry);
        else problems.push(entry);
      };
      const facts = new Map(known?.facts ?? []);
      const visit = async (slideNo: number, mode: 'dark' | 'light') => {
        const [h, v] = coords[slideNo - 1];
        await page!.evaluate(`(() => { Beeson.theme.set('${mode}'); Reveal.slide(${h}, ${v}, -1); })()`);
        await page!.waitFor(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
        await page!.waitFor(deckSettled);
        return (await page!.evaluate(slideFacts)) as Facts;
      };
      const measure = async (slideNo: number) => {
        const both = {} as Record<'dark' | 'light', Facts>;
        for (const mode of MODES) both[mode] = await visit(slideNo, mode);
        facts.set(hashes[slideNo - 1], both);
      };

      for (const slideNo of requested) {
        if (!coords[slideNo - 1]) continue;
        const both = {} as Record<'dark' | 'light', Facts>;
        for (const mode of MODES) {
          const found = await visit(slideNo, mode);
          both[mode] = found;
          if (mode === 'dark') {
            const { unknown } = allowedOf(found.allow);
            if (unknown.length) problems.push({ slide: slideNo, kind: 'allow', text: `data-allow names ${unknown.join(', ')}, valid names: ${allowable.join(', ')}` });
            const notes = notesProblem(found);
            if (notes) report(slideNo, found.allow, notes);
          }
          if (measured) {
            const frames: { label: string; shot: string }[] = [];
            const capture = async (label: string) => {
              if (includeImages) frames.push({ label, shot: (await page!.screenshot(HALF_SIZE, 'jpeg')).toString('base64') });
            };
            await page.waitFor(stepSettled, 15_000);
            await capture('step 0');
            let last = (await page.evaluate('beesonStep()')) as Record<string, any>;
            let guard = 0;
            while (guard++ < this.stepGuard && (await page.evaluate('!!Reveal.availableFragments().next'))) {
              await page.evaluate('Reveal.nextFragment()');
              if (includeImages && (await page.evaluate(stepHalfway))) {
                await capture(`step ${guard - 1} to ${guard}`);
                await page.evaluate(stepResumed);
              }
              await page.waitFor(stepSettled, 15_000);
              await capture(`step ${guard}`);
              last = (await page.evaluate('beesonStep()')) as Record<string, any>;
              for (const p of stepProblems(last)) report(slideNo, found.allow, p);
            }
            if (guard > this.stepGuard && (await page.evaluate('!!Reveal.availableFragments().next'))) {
              report(slideNo, null, { kind: 'steps', text: `the check stopped after ${this.stepGuard} steps of this slide, hence its later steps were not checked: split the slide` });
            } else {
              for (const p of outsideProblems(last)) report(slideNo, found.allow, p);
            }
            for (const p of overlapProblems(last)) report(slideNo, found.allow, p);
            if (frames.length) images.push({ slide: slideNo, mode, kind: 'steps', base64: (await page.evaluate(stepsSheet(frames))) as string });
          }
          for (const err of (await page.evaluate(DECK_PROBLEMS)) as string[]) report(slideNo, null, { kind: 'runtime', text: `${mode}: ${err}` });
          if (includeImages) images.push({ slide: slideNo, mode, base64: (await page.screenshot()).toString('base64') });
        }
        facts.set(hashes[slideNo - 1], both);
      }

      for (let i = 0; i < hashes.length; i++) if (!facts.has(hashes[i]) && coords[i]) await measure(i + 1);
      const settled = (slide: Facts & { slideNo: number }) => !requested.includes(slide.slideNo) && !allowedOf(slide.allow).names.includes('heading');
      for (const mode of MODES) {
        const baseline = hashes.map((hash, i) => ({ ...facts.get(hash)![mode], name: `slide ${i + 1}`, slideNo: i + 1 }));
        for (const hp of headingProblems(baseline, settled)) {
          const slideNo = (hp.slide as { slideNo: number }).slideNo;
          if (requested.includes(slideNo)) report(slideNo, hp.slide.allow, hp);
        }
      }

      for (const pageErr of page.errors) problems.push({ slide: requested[0], kind: 'page-error', text: pageErr });

      const current = new Set(hashes);
      const checked = new Set([...(known?.checked ?? [])].filter((hash) => current.has(hash)));
      for (const slideNo of requested) checked.add(hashes[slideNo - 1]);
      for (const hash of [...facts.keys()]) if (!current.has(hash)) facts.delete(hash);
      if (agrees) this.known.set(options.projectId, { stamp, checked, facts });
      else this.known.delete(options.projectId);

      const result: VerifyResult = {
        version,
        slidesChecked: requested,
        totalSlides: coords.length || totalSlides,
        durationMs: Math.round(performance.now() - t0),
        problems,
        allowed,
        images,
      };
      this.remember(cacheKey, options.projectId, result);
      return result;
    } catch (e) {
      throw watch.late() ? new Error(`the check did not finish within ${Math.round(this.checkMs / 1000)} s, hence it was stopped`) : e;
    } finally {
      watch.stop();
      try {
        if (page) await page.close().catch(() => {});
        staged?.cleanup();
      } catch (e) {
        this.log(`warm chrome cleanup error: ${(e as Error).message}`);
      } finally {
        this.release();
      }
    }
  }
}
