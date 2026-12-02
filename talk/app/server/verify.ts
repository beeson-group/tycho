import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deckSettled, deckUrl, launch } from '../../scripts/chrome.mjs';
import { allowable, allowedOf, headingProblems, notesProblem, outsideProblems, overlapProblems, slideFacts, stepProblems, stepSettled, stepsMeasured, stepWatch } from '../../scripts/slide-problems.mjs';
import { deriveTex } from '../../src/edit/tex.ts';
import type { ServerConfig } from './config.ts';
import type { ProjectPool } from './pool.ts';
import { resolveTheme } from './themes.ts';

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
};

export type VerifyResult = {
  version: string;
  slidesChecked: number[];
  totalSlides: number;
  durationMs: number;
  problems: VerifyProblem[];
  allowed: VerifyProblem[];
  images: VerifyImage[];
  cached?: boolean;
};

type BrowserHandle = Awaited<ReturnType<typeof launch>>;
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

export function splitTopSections(html: string): string[] {
  const slidesStart = html.search(/<div\b[^>]*class=["'][^"']*\bslides\b[^"']*["'][^>]*>/i);
  if (slidesStart < 0) return [];
  const body = html.slice(slidesStart);
  const out: string[] = [];
  const tag = /<\/?section\b[^>]*>/gi;
  let depth = 0;
  let start = -1;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(body)) !== null) {
    const isClose = m[0].startsWith('</');
    if (!isClose) {
      if (depth === 0) start = m.index;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push(body.slice(start, m.index + m[0].length));
        start = -1;
      }
    }
  }
  return out;
}

export function diffChangedSlides(previousSections: string[] | undefined, nextSections: string[]): number[] {
  if (!previousSections || !previousSections.length) return nextSections.map((_, i) => i + 1);
  const changed: number[] = [];
  for (let i = 0; i < nextSections.length; i++) {
    if (previousSections[i] !== nextSections[i]) changed.push(i + 1);
  }
  return changed.length ? changed : [1];
}

function stageProject(root: string, html: string, tex: string | null, overlays: Record<string, string>): { deck: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'slides-verify-'));
  for (const entry of readdirSync(root)) {
    if (entry.startsWith('.') || entry === 'index.html' || entry === 'tex.js' || entry === 'project.json') continue;
    try {
      symlinkSync(join(root, entry), join(dir, entry));
    } catch {}
  }
  for (const [mount, target] of Object.entries(overlays)) {
    if (!existsSync(join(dir, mount)) && existsSync(target)) {
      symlinkSync(target, join(dir, mount));
    }
  }
  const deck = join(dir, 'index.html');
  writeFileSync(deck, html, 'utf8');
  if (tex !== null) writeFileSync(join(dir, 'tex.js'), tex, 'utf8');
  else if (existsSync(join(root, 'tex.js'))) symlinkSync(join(root, 'tex.js'), join(dir, 'tex.js'));
  return { deck, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const CLOSE_WAIT_MS = 10_000;

export class WarmVerifier {
  private readonly config: ServerConfig;
  private readonly pool: ProjectPool;
  private readonly log: (message: string) => void;
  private browser: BrowserHandle | null = null;
  private launching: Promise<BrowserHandle> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private active = 0;
  private waiters: (() => void)[] = [];
  private drained: (() => void)[] = [];
  private closed = false;
  private readonly lastSections = new Map<string, string[]>();
  private readonly fullCache = new Map<string, VerifyResult>();
  private readonly headingBaselines = new Map<string, { layout: string; heading: { left: number; top: number } | null; allow: string | null; name: string }[]>();

  private readonly closeWaitMs: number;

  constructor(config: ServerConfig, pool: ProjectPool, log: (message: string) => void = () => {}, closeWaitMs = CLOSE_WAIT_MS) {
    this.config = config;
    this.pool = pool;
    this.log = log;
    this.closeWaitMs = closeWaitMs;
  }

  private async acquire(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    while (this.active >= this.config.warmChromeTabs) {
      await new Promise<void>((done) => this.waiters.push(done));
    }
    this.active++;
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) {
      next();
      return;
    }
    if (this.active === 0) for (const done of this.drained.splice(0)) done();
    if (this.active === 0 && this.browser && !this.closed && this.config.warmChromeIdleMs > 0) {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (this.active === 0) void this.shutdownBrowser();
      }, this.config.warmChromeIdleMs);
      this.idleTimer.unref();
    }
  }

  private async getBrowser(): Promise<BrowserHandle> {
    if (this.browser) return this.browser;
    if (!this.launching) {
      this.launching = launch()
        .then((b) => {
          this.browser = b;
          this.launching = null;
          return b;
        })
        .catch((err) => {
          this.launching = null;
          throw err;
        });
    }
    return this.launching;
  }

  private async shutdownBrowser(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    if (!b) return;
    try {
      await b.close();
    } catch (e) {
      this.log(`warm chrome close error: ${(e as Error).message}`);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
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
    if (this.launching) {
      try {
        await this.launching;
      } catch {}
    }
    await this.shutdownBrowser();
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
    const session = await this.pool.get(options.projectId, options.projectSlug, options.themeVersion);
    const html = session.authority.text;
    const version = session.authority.version;
    const sections = splitTopSections(html);
    const totalSlides = Math.max(1, sections.length);

    let requested: number[];
    if (options.slides && options.slides.length) {
      requested = [...new Set(options.slides.filter((n) => Number.isInteger(n) && n >= 1 && n <= totalSlides))].sort((a, b) => a - b);
      if (!requested.length) requested = [1];
    } else if (options.changedOnly) {
      requested = diffChangedSlides(this.lastSections.get(options.projectId), sections);
    } else {
      requested = Array.from({ length: totalSlides }, (_, i) => i + 1);
    }

    const isFull = requested.length === totalSlides;
    const cacheKey = `${options.projectId}:${version}:${options.includeImages !== false ? 'img' : 'noimg'}`;
    if (isFull && this.fullCache.has(cacheKey)) {
      return { ...this.fullCache.get(cacheKey)!, cached: true };
    }

    const derived = deriveTex(session.root, html);
    const tex = derived.sources && !derived.unread.length ? derived.text : null;
    const resolved = resolveTheme(this.config, options.themeVersion);
    const staged = stageProject(session.root, html, tex, resolved.overlays);

    await this.acquire();
    let page: PageHandle | null = null;
    try {
      const browser = await this.getBrowser();
      page = await browser.newPage();
      await page.goto(deckUrl(staged.deck, 'theme=dark&still'));
      await page.waitFor(deckSettled);
      const slideCoords = (await page.evaluate(LIST_SLIDES)) as [number, number][];
      const measured = (await page.evaluate(stepsMeasured)) && (await page.evaluate(stepWatch));
      const problems: VerifyProblem[] = [];
      const allowed: VerifyProblem[] = [];
      const images: VerifyImage[] = [];

      const report = (slideNo: number, allow: string | null, problem: { kind: string; text: string }) => {
        const isAllowed = allowedOf(allow).names.includes(problem.kind);
        const entry: VerifyProblem = { slide: slideNo, kind: problem.kind, text: problem.text, ...(isAllowed ? { allowed: true } : {}) };
        if (isAllowed) allowed.push(entry);
        else problems.push(entry);
      };

      const seenFacts: { slideNo: number; layout: string; heading: { left: number; top: number } | null; allow: string | null; name: string }[] = [];
      const needAllBaselines = !this.headingBaselines.has(options.projectId) || isFull;
      const toInspectForHeadings = needAllBaselines ? slideCoords.map((_, idx) => idx + 1) : requested;

      if (needAllBaselines && !isFull) {
        for (const slideNo of toInspectForHeadings) {
          const coord = slideCoords[slideNo - 1];
          if (!coord) continue;
          await page.evaluate(`Reveal.slide(${coord[0]}, ${coord[1]}, -1)`);
          await page.waitFor(deckSettled);
          const facts = (await page.evaluate(slideFacts)) as { allow: string | null; words: number; layout: string; heading: { left: number; top: number } | null };
          seenFacts.push({ slideNo, ...facts, name: `slide ${slideNo}` });
        }
        this.headingBaselines.set(options.projectId, seenFacts);
      }

      for (const slideNo of requested) {
        const coord = slideCoords[slideNo - 1];
        if (!coord) continue;
        await page.evaluate(`(() => { Beeson.theme.set('dark'); Reveal.slide(${coord[0]}, ${coord[1]}, -1); })()`);
        await page.waitFor(deckSettled);
        const facts = (await page.evaluate(slideFacts)) as { allow: string | null; words: number; layout: string; heading: { left: number; top: number } | null };
        if (isFull) seenFacts.push({ slideNo, ...facts, name: `slide ${slideNo}` });
        const { unknown } = allowedOf(facts.allow);
        if (unknown.length) {
          problems.push({ slide: slideNo, kind: 'allow', text: `data-allow names ${unknown.join(', ')}, valid names: ${allowable.join(', ')}` });
        }
        const notes = notesProblem(facts);
        if (notes) report(slideNo, facts.allow, notes);

        let lastFound: Record<string, any> | null = null;
        if (measured) {
          await page.waitFor(stepSettled, 15_000);
          lastFound = (await page.evaluate('beesonStep()')) as Record<string, any>;
          let guard = 0;
          while (guard++ < 40 && (await page.evaluate('!!Reveal.availableFragments().next'))) {
            await page.evaluate('Reveal.nextFragment()');
            await page.waitFor(stepSettled, 15_000);
            lastFound = (await page.evaluate('beesonStep()')) as Record<string, any>;
            for (const p of stepProblems(lastFound)) report(slideNo, facts.allow, p);
          }
          if (lastFound) {
            for (const p of outsideProblems(lastFound)) report(slideNo, facts.allow, p);
            for (const p of overlapProblems(lastFound)) report(slideNo, facts.allow, p);
          }
        }

        const darkErrors = (await page.evaluate(DECK_PROBLEMS)) as string[];
        for (const err of darkErrors) problems.push({ slide: slideNo, kind: 'runtime', text: `dark: ${err}` });
        if (options.includeImages !== false) {
          const darkShot = await page.screenshot();
          images.push({ slide: slideNo, mode: 'dark', base64: darkShot.toString('base64') });
        }

        await page.evaluate(`Beeson.theme.set('light')`);
        await page.waitFor(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
        await page.waitFor(deckSettled);
        const lightErrors = (await page.evaluate(DECK_PROBLEMS)) as string[];
        for (const err of lightErrors) problems.push({ slide: slideNo, kind: 'runtime', text: `light: ${err}` });
        if (options.includeImages !== false) {
          const lightShot = await page.screenshot();
          images.push({ slide: slideNo, mode: 'light', base64: lightShot.toString('base64') });
        }
      }

      if (isFull) this.headingBaselines.set(options.projectId, seenFacts);
      const baseline = this.headingBaselines.get(options.projectId) ?? seenFacts;
      for (const hp of headingProblems(baseline)) {
        const matchSlide = /^slide (\d+)$/.exec(hp.slide.name);
        const slideNo = matchSlide ? Number(matchSlide[1]) : 1;
        if (requested.includes(slideNo)) report(slideNo, hp.slide.allow, hp);
      }

      for (const pageErr of page.errors) {
        problems.push({ slide: requested[0] ?? 1, kind: 'page-error', text: pageErr });
      }

      this.lastSections.set(options.projectId, sections);
      const result: VerifyResult = {
        version,
        slidesChecked: requested,
        totalSlides: slideCoords.length || totalSlides,
        durationMs: Math.round(performance.now() - t0),
        problems,
        allowed,
        images,
      };
      if (isFull) {
        this.fullCache.set(cacheKey, result);
        if (this.fullCache.size > 32) {
          const firstKey = this.fullCache.keys().next().value;
          if (firstKey) this.fullCache.delete(firstKey);
        }
      }
      return result;
    } finally {
      if (page) await page.close().catch(() => {});
      staged.cleanup();
      this.release();
    }
  }
}
