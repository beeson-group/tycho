import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { deckUrl, launch, printView } from '../../scripts/chrome.mjs';
import { listAnimations, recordAnimation } from '../../scripts/animations.mjs';
import { pptx } from '../../scripts/pptx.mjs';
import { recorder } from '../../scripts/record.mjs';
import { recordScenes, showFirstFrames } from '../../scripts/scenes.mjs';
import { externalOf, singleOf, SingleTooLarge } from '../../src/edit/single.ts';
import { deriveTex } from '../../src/edit/tex.ts';
import { TooLarge, zipOf } from '../../src/edit/zip.ts';
import type { ServerConfig } from './config.ts';
import type { ProjectPool } from './pool.ts';
import type { AppStore, ExportJobRecord } from './store.ts';
import { resolveTheme } from './themes.ts';

type QueuedTask = {
  job: ExportJobRecord;
  projectSlug: string;
  themeVersion: string;
  still?: boolean;
};

const LIST_STEPS = (still: boolean) => `[...document.querySelectorAll('.pdf-page')].map((step) => {
  const page = step.getBoundingClientRect();
  const notes = [...step.querySelectorAll('aside.notes')]
    .flatMap((aside) => {
      const copy = aside.cloneNode(true);
      for (const li of copy.querySelectorAll('li')) {
        li.prepend('\\n\\n– ');
        li.append('\\n\\n');
      }
      return copy.textContent.split(/\\n\\s*\\n/);
    })
    .map((text) => text.replace(/\\s+/g, ' ').trim())
    .filter(Boolean);
  const videos = [...step.querySelectorAll(${JSON.stringify(still ? 'video' : 'video, .viewer-still')})]
    .filter((video) => video.getClientRects().length && getComputedStyle(video).visibility !== 'hidden'
      && !video.closest('.fragment:not(.visible)'))
    .map((video) => {
      const box = video.getBoundingClientRect();
      if (video.localName !== 'video') {
        return { scene: Number(video.dataset.still), x: box.x - page.x, y: box.y - page.y, width: box.width, height: box.height };
      }
      const [left, top] = getComputedStyle(video).objectPosition.split(' ').map((p) => parseFloat(p) / 100);
      const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
      const width = video.videoWidth * scale, height = video.videoHeight * scale;
      return {
        sources: [video.src, ...[...video.querySelectorAll('source')].map((source) => source.src)].filter(Boolean),
        x: box.x - page.x + (box.width - width) * left,
        y: box.y - page.y + (box.height - height) * top,
        width,
        height,
        duration: video.duration * 1000,
        loop: video.loop,
        muted: video.defaultMuted,
      };
    });
  return {
    top: window.scrollY + page.y,
    continues: !!step.querySelector('.fragment.visible'),
    name: step.querySelector('h1, h2')?.textContent ?? '',
    notes,
    videos,
  };
})`;

const TRACED = `[...document.querySelectorAll('.pdf-page .backdrop')].some((el) => {
  const orbits = Beeson.backdrops.find((o) => o.el === el);
  return !!orbits && Beeson.animated(orbits);
})`;

const number = (value: unknown): number => (typeof value === 'number' ? value : NaN);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

export function pageSteps(listed: unknown): Record<string, any>[] {
  if (!Array.isArray(listed)) return [];
  return listed.map((item) => {
    const step = Object(item);
    const videos = (Array.isArray(step.videos) ? step.videos : []).map((entry: unknown) => {
      const video = Object(entry);
      const box = { x: number(video.x), y: number(video.y), width: number(video.width), height: number(video.height) };
      if (video.scene !== undefined) return { scene: number(video.scene), ...box };
      return { sources: strings(video.sources), ...box, duration: number(video.duration), loop: video.loop === true, muted: video.muted === true };
    });
    const name = typeof step.name === 'string' ? step.name : '';
    return { top: number(step.top), continues: step.continues === true, name, notes: strings(step.notes), videos };
  });
}

function stackSteps(steps: Record<string, any>[], live: any[] | null): Record<string, any>[] {
  const slides: Record<string, any>[] = [];
  let recorded: Record<string, any> | null = null;
  let started = false;
  for (const [index, { top, continues, ...step }] of steps.entries()) {
    if (!continues) started = false;
    const last = slides.at(-1);
    const same = continues && JSON.stringify(step.videos) === JSON.stringify(last?.videos);
    if (same && (step.videos.length || last === recorded)) {
      last!.offsets.push(top);
      last!.steps.push(index);
      continue;
    }
    const slide: Record<string, any> = { ...step, offsets: [top], steps: [index], recorded: !started && !!live?.[index]?.length };
    started ||= slide.recorded;
    recorded = slide.recorded ? slide : null;
    slides.push(slide);
  }
  return slides;
}

const PIECE = 2 * 1024 * 1024;
const LISTED = 5;
const BLOCKED = ['http://*', 'https://*', 'ws://*', 'wss://*', 'ftp://*'];

const within = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

export function projectTex(root: string, html: string): string | null {
  const derived = deriveTex(root, html);
  return derived.sources && !derived.unread.length ? derived.text : null;
}

export function localVideoFile(video: { sources: string[]; duration: number }, roots: string[]): string {
  const source = video.sources.find((url) => new URL(url).pathname.toLowerCase().endsWith('.mp4'));
  if (!source) throw new Error(`a video does not have an MP4 source: ${video.sources.join(', ') || 'no source'}`);
  if (!Number.isFinite(video.duration)) throw new Error(`a video did not load: ${source}`);
  if (!source.startsWith('file:')) throw new Error(`a video is not a file of the project: ${source}`);
  let real: string;
  try {
    real = realpathSync(fileURLToPath(source));
  } catch {
    throw new Error(`a video is missing: ${source}`);
  }
  const allowed = roots.flatMap((root) => {
    try {
      return [realpathSync(root)];
    } catch {
      return [];
    }
  });
  if (!allowed.some((root) => within(root, real))) throw new Error(`a video lies outside the project: ${source}`);
  return real;
}

function listed(label: string, items: string[]): string {
  if (!items.length) return '';
  const shown = items.slice(0, LISTED).join(', ');
  return ` ${items.length} ${label}: ${shown}${items.length > LISTED ? `, and ${items.length - LISTED} more` : ''}.`;
}

function refuseNetwork(external: string[]): void {
  if (external.length) throw new Error(`This export would fetch from the network at show time, so it was not made.${listed('addresses need the network at show time', external)} Put these files into the project and link them from there.`);
}

export function readyMessage(missing: string[], external: string[]): string {
  return `Ready to download.${listed('files could not be included', missing)}${listed('addresses need the network at show time', external)}`;
}

async function writePieces(path: string, size: number, piece: (at: number, length: number) => Promise<Buffer>): Promise<void> {
  const part = `${path}.part`;
  const out = createWriteStream(part);
  let failure: Error | null = null;
  out.on('error', (e) => (failure ??= e));
  try {
    for (let at = 0; at < size; at += PIECE) {
      const chunk = await piece(at, Math.min(PIECE, size - at));
      if (failure) throw failure;
      if (!out.write(chunk)) await once(out, 'drain');
    }
    out.end();
    await finished(out);
    renameSync(part, path);
  } catch (e) {
    out.destroy();
    rmSync(part, { force: true });
    throw e;
  }
}

type Browser = Awaited<ReturnType<typeof launch>>;

async function blockNetwork(page: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> }): Promise<void> {
  await page.send('Network.enable');
  await page.send('Network.setBlockedURLs', { urls: BLOCKED });
}

export function offline(browser: Browser): Browser {
  return {
    ...browser,
    newPage: async (...args: Parameters<Browser['newPage']>) => {
      const page = await browser.newPage(...args);
      try {
        await blockNetwork(page);
      } catch (e) {
        await page.close().catch(() => {});
        throw e;
      }
      return page;
    },
  };
}

function sceneBoxes(slides: Record<string, any>[]): Map<number, { width: number; height: number; name: string }> {
  const boxes = new Map<number, { width: number; height: number; name: string }>();
  for (const slide of slides) {
    for (const { scene, width, height } of slide.videos) {
      if (scene !== undefined && !boxes.has(scene)) boxes.set(scene, { width, height, name: slide.name });
    }
  }
  return boxes;
}

export function linkOrCopy(target: string, path: string, log: (message: string) => void): void {
  try {
    symlinkSync(target, path);
    return;
  } catch (e) {
    log(`export staging: could not link ${target}, copying it instead: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    cpSync(target, path, { recursive: true });
  } catch (e) {
    throw new Error(`could not stage ${basename(target)} for the export: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export type Staged = { dir: string; deck: string; cleanup: () => void };

export function stageDeckForChrome(projectDir: string, html: string, tex: string | null, overlays: Record<string, string>, log: (message: string) => void, link = linkOrCopy): Staged {
  const dir = mkdtempSync(join(tmpdir(), 'slides-export-stage-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    for (const entry of readdirSync(projectDir)) {
      if (entry.startsWith('.') || entry === 'index.html' || entry === 'tex.js' || entry === 'project.json') continue;
      link(join(projectDir, entry), join(dir, entry), log);
    }
    for (const [mount, target] of Object.entries(overlays)) {
      if (!existsSync(join(dir, mount)) && existsSync(target)) link(target, join(dir, mount), log);
    }
    const deck = join(dir, 'index.html');
    writeFileSync(deck, html, 'utf8');
    if (tex !== null) writeFileSync(join(dir, 'tex.js'), tex, 'utf8');
    else if (existsSync(join(projectDir, 'tex.js'))) link(join(projectDir, 'tex.js'), join(dir, 'tex.js'), log);
    return { dir, deck, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

export class ExportQueue {
  private readonly config: ServerConfig;
  private readonly store: AppStore;
  private readonly pool: ProjectPool;
  private readonly log: (message: string) => void;
  private readonly queue: QueuedTask[] = [];
  private running = 0;
  private closed = false;
  private activePromise = new Set<Promise<void>>();
  private admitting = new Set<Promise<unknown>>();

  constructor(config: ServerConfig, store: AppStore, pool: ProjectPool, log: (message: string) => void = () => {}) {
    this.config = config;
    this.store = store;
    this.pool = pool;
    this.log = log;
  }

  artifactPath(jobId: string, fileName: string): string {
    return join(this.config.dataDir, 'exports', basename(jobId), basename(fileName));
  }

  private fail(jobId: string, error: string): Promise<void> {
    return this.store
      .updateExportJob(jobId, { status: 'failed', progress: 0, error })
      .catch((e: unknown) => this.log(`export ${jobId}: could not mark it failed: ${e instanceof Error ? e.message : String(e)}`));
  }

  async reconcile(): Promise<void> {
    const stale = await this.store.failStaleExports('The server restarted before this export finished');
    if (stale) this.log(`exports: marked ${stale} unfinished exports of an earlier run as failed`);
  }

  enqueue(task: QueuedTask): boolean {
    if (this.closed) {
      void this.fail(task.job.id, 'Server shutting down');
      return false;
    }
    this.queue.push(task);
    this.pump();
    return true;
  }

  admit(create: () => Promise<ExportJobRecord>, rest: Omit<QueuedTask, 'job'>): Promise<ExportJobRecord | null> {
    if (this.closed) return Promise.resolve(null);
    const admitted = (async () => {
      const job = await create();
      if (this.closed) {
        await this.fail(job.id, 'Server shutting down');
        return null;
      }
      this.enqueue({ job, ...rest });
      return job;
    })();
    this.admitting.add(admitted);
    void admitted.then(
      () => this.admitting.delete(admitted),
      () => this.admitting.delete(admitted),
    );
    return admitted;
  }

  private pump(): void {
    while (!this.closed && this.running < this.config.exportConcurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.running++;
      const p = this.runOne(next).finally(() => {
        this.running--;
        this.activePromise.delete(p);
        this.pump();
      });
      this.activePromise.add(p);
    }
  }

  async drain(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.admitting]);
    const pending = this.queue.splice(0);
    await Promise.all(pending.map((task) => this.fail(task.job.id, 'Server shutting down')));
    await Promise.all([...this.activePromise]);
  }

  private async runOne(task: QueuedTask): Promise<void> {
    const { job, projectSlug, themeVersion } = task;
    const outDir = join(this.config.dataDir, 'exports', basename(job.id));
    const modeSuffix = job.format === 'pdf' || job.format === 'pptx' ? `-${job.mode}` : '';
    const ext = job.format === 'single' ? 'html' : job.format;
    const fileName = `${projectSlug}${modeSuffix}.${ext}`;
    const outPath = join(outDir, fileName);

    let staged: Staged | null = null;
    const limit = this.config.exportMaxBytes;
    try {
      mkdirSync(outDir, { recursive: true });
      await this.store.updateExportJob(job.id, { status: 'running', progress: 10, message: 'Preparing project files' });
      const session = await this.pool.get(job.projectId, projectSlug, themeVersion);
      const html = session.authority.text;
      const root = session.root;
      const tex = projectTex(root, html);
      const resolved = resolveTheme(this.config, themeVersion);

      if (job.format === 'single') {
        await this.store.updateExportJob(job.id, { status: 'running', progress: 45, message: 'Inlining theme and media' });
        let built;
        try {
          built = await singleOf(root, html, tex, limit, resolved.overlays);
        } catch (e) {
          if (e instanceof SingleTooLarge) throw new Error(`the single web page is ${e.bytes} bytes, over ${limit}, the limit of TYCHO_TALK_EXPORT_MAX_BYTES`);
          throw e;
        }
        if (!built) throw new Error('the single web page could not be built');
        refuseNetwork(built.external);
        await writePieces(outPath, built.single.size, (at, length) => built.single.piece(at, length));
        await this.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName, message: readyMessage(built.missing, []) });
        return;
      }

      if (job.format === 'zip') {
        await this.store.updateExportJob(job.id, { status: 'running', progress: 45, message: 'Packaging talk folder archive' });
        refuseNetwork(await externalOf(root, html, resolved.overlays));
        let zip;
        try {
          zip = await zipOf(root, projectSlug, { html, bom: session.disk.bom, tex }, limit, () => true, resolved.overlays);
        } catch (e) {
          if (e instanceof TooLarge) throw new Error(`the talk folder is ${e.bytes} bytes, over ${limit}, the limit of TYCHO_TALK_EXPORT_MAX_BYTES`);
          throw e;
        }
        if (!zip) throw new Error('archive builder busy');
        await writePieces(outPath, zip.size, (at, length) => zip.piece(at, length));
        await this.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName, message: 'Ready to download.' });
        return;
      }

      staged = stageDeckForChrome(root, html, tex, resolved.overlays, this.log);
      const roots = [staged.dir, root];
      if (job.format === 'pdf') {
        await this.store.updateExportJob(job.id, { status: 'running', progress: 30, message: `Rendering ${job.mode} mode PDF in Chrome` });
        const browser = offline(await launch());
        try {
          const page = await browser.newPage();
          await printView(page, deckUrl(staged.deck, `print-pdf&still&theme=${job.mode}`));
          await this.store.updateExportJob(job.id, { status: 'running', progress: 75, message: 'Writing PDF pages' });
          const pdf = await page.pdf();
          writeFileSync(outPath, pdf);
        } finally {
          await browser.close();
        }
        await this.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName, message: readyMessage([], await externalOf(root, html, resolved.overlays)) });
        return;
      }

      const still = task.still === true;
      await this.store.updateExportJob(job.id, { status: 'running', progress: 25, message: `Opening ${job.mode} mode deck in Chrome` });
      const launchBrowser = launch as (opts?: { probe?: number; offline?: boolean; timeout?: number; setup?: number; wholeFrames?: boolean }) => ReturnType<typeof launch>;
      const browser = offline(await launchBrowser({ wholeFrames: true }));
      try {
        const page = await browser.newPage({ scale: 2, motion: true } as Parameters<Browser['newPage']>[0]);
        await printView(page, deckUrl(staged.deck, `print-pdf&still&pdfPageHeightOffset=0&theme=${job.mode}`));
        const steps = pageSteps(await page.evaluate(LIST_STEPS(still)));
        const shown = still ? [] : await listAnimations(page);
        let slideIndex = -1;
        for (const [n, step] of steps.entries()) {
          if (!step.continues) slideIndex++;
          step.animations = [];
          for (const { index, place, key, x, y, width, height } of shown[n] ?? []) {
            const id = `${slideIndex}.${place} ${key}`;
            const before = step.continues ? shown[n - 1]?.find((b: { place: string }) => b.place === place) : undefined;
            const from = before && before.key !== key && key.startsWith('surface ') ? before : null;
            step.videos.push({ animation: id, x, y, width, height });
            step.animations.push({ id, index, from: from?.index ?? null, record: from ? `${id} from ${from.key}` : id });
          }
        }
        const rec = !still && (await page.evaluate(TRACED)) ? await recorder(browser) : null;
        const slides = stackSteps(steps, rec ? await rec.live(page) : null);
        await this.store.updateExportJob(job.id, { status: 'running', progress: 45, message: 'Capturing slides and recordings' });
        const scenes = still ? new Map() : await recordScenes(browser, staged.deck, sceneBoxes(slides));
        await showFirstFrames(page, scenes);
        const animations = new Map();
        for (const slide of slides) {
          for (const { record, index, from } of slide.animations) {
            if (!animations.has(record)) animations.set(record, await recordAnimation(page, index, from));
          }
          slide.videos = slide.videos.flatMap((video: Record<string, any>) => {
            if (video.animation === undefined) return [video];
            const anim = animations.get(slide.animations.find((a: { id: string }) => a.id === video.animation).record);
            const box = { x: video.x, y: video.y, width: video.width, height: video.height };
            return [anim.clip && { ...box, ...anim.clip, muted: true }, anim.loop && { ...box, ...anim.loop, muted: true, after: !!anim.clip }].filter(Boolean);
          });
        }
        await page.send('Page.bringToFront');
        const scrollTo = async (top: number) => {
          await page.evaluate(`window.scrollTo(0, ${top})`);
          await page.waitFor(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
        };
        for (const [idx, slide] of slides.entries()) {
          const pct = 50 + Math.round(((idx + 1) / Math.max(1, slides.length)) * 40);
          await this.store.updateExportJob(job.id, { status: 'running', progress: pct, message: `Capturing slide ${idx + 1} of ${slides.length}` });
          if (slide.recorded && rec) {
            const { recording: { data, poster, duration, loop }, still: image, tops } = await rec.record(page, slide.steps);
            Object.assign(slide, { images: [image], recording: { data, poster, duration, loop }, tops });
            await scrollTo(slide.offsets.at(-1));
          } else {
            slide.images = [];
            for (const top of slide.offsets) {
              await scrollTo(top);
              slide.images.push(await page.screenshot());
            }
          }
          for (const video of slide.videos) {
            if (video.scene !== undefined) {
              Object.assign(video, scenes.get(video.scene), { muted: true });
              continue;
            }
            if (video.data) continue;
            video.path = localVideoFile(video, roots);
            const { x, y, width, height } = video;
            video.poster = await page.screenshot({ x, y: slide.offsets.at(-1) + y, width, height, scale: 1 });
          }
        }
        await this.store.updateExportJob(job.id, { status: 'running', progress: 95, message: 'Writing PowerPoint file' });
        writeFileSync(outPath, pptx(slides));
      } finally {
        await browser.close();
      }
      await this.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName, message: readyMessage([], await externalOf(root, html, resolved.overlays)) });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.log(`export ${job.id} failed: ${message}`);
      await this.fail(job.id, message);
    } finally {
      try {
        staged?.cleanup();
      } catch (e) {
        this.log(`export staging cleanup failed for ${job.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
