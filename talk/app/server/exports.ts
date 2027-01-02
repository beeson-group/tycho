import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { finished } from 'node:stream/promises';
import { deckUrl, launch, printView, showStep } from '../../scripts/chrome.mjs';
import { listAnimations, recordAnimation } from '../../scripts/animations.mjs';
import { notesOf, pptx } from '../../scripts/pptx.mjs';
import { NoEncoder, recorder } from '../../scripts/record.mjs';
import { recordScenes, showFirstFrames } from '../../scripts/scenes.mjs';
import { externalOf, singleOf, SingleTooLarge } from '../../src/edit/single.ts';
import { deriveTex } from '../../src/edit/tex.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { TooLarge, zipOf } from '../../src/edit/zip.ts';
import { LEFT_OUT } from '../../src/left-out.ts';
import type { ServerConfig } from './config.ts';
import { deliver } from './deliver.ts';
import { Busy, SharedTurns } from './limits.ts';
import type { ProjectPool } from './pool.ts';
import { stage, stageProxy, type Staged } from './stage.ts';
import type { AppStore, ExportJobRecord } from './store.ts';
import { told } from './told.ts';

const EXPORTS_EACH = 4;
export const EXPORT_KEPT_MS = 60 * 60_000;

type QueuedTask = {
  job: ExportJobRecord;
  person: string;
  guest?: boolean;
  projectSlug: string;
  themeVersion: string;
  still?: boolean;
  to?: string;
};

export type ListedExport = Omit<ExportJobRecord, 'status'> & { status: ExportJobRecord['status'] | 'expired' };

const LIST_STEPS = (still: boolean) => `[...document.querySelectorAll('.pdf-page')].map((step) => {
  const page = step.getBoundingClientRect();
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
    notes: (${notesOf})(step),
    videos,
  };
})`;

const TRACED = `[...document.querySelectorAll('.pdf-page .backdrop')].some((el) => {
  const orbits = Beeson.backdrops.find((o) => o.el === el);
  return !!orbits && Beeson.animated(orbits);
})`;

const number = (value: unknown): number => (typeof value === 'number' ? value : NaN);

export const STEPS_MAX = 2000;
export const VIDEOS_MAX = 100;
const TEXT_MAX = 100_000;
const SOURCES_MAX = 10;

function strings(value: unknown, most = Infinity): string[] {
  const out: string[] = [];
  let left = TEXT_MAX;
  for (const item of Array.isArray(value) ? value : []) {
    if (out.length >= most || left <= 0) break;
    if (typeof item !== 'string') continue;
    out.push(item.slice(0, left));
    left -= item.length;
  }
  return out;
}

export function pageSteps(listed: unknown): Record<string, any>[] {
  if (!Array.isArray(listed)) return [];
  if (listed.length > STEPS_MAX) throw new Error(`the deck has ${listed.length} steps, more than the ${STEPS_MAX} that a PowerPoint export takes`);
  return listed.map((item) => {
    const step = Object(item);
    const found = Array.isArray(step.videos) ? step.videos : [];
    if (found.length > VIDEOS_MAX)
      throw new Error(`a step of the deck has ${found.length} videos and scenes, more than the ${VIDEOS_MAX} that a PowerPoint export takes`);
    const videos = found.map((entry: unknown) => {
      const video = Object(entry);
      const box = { x: number(video.x), y: number(video.y), width: number(video.width), height: number(video.height) };
      if (video.scene !== undefined) return { scene: number(video.scene), ...box };
      return { sources: strings(video.sources, SOURCES_MAX), ...box, duration: number(video.duration), loop: video.loop === true, muted: video.muted === true };
    });
    const name = typeof step.name === 'string' ? step.name.slice(0, TEXT_MAX) : '';
    return { top: number(step.top), continues: step.continues === true, name, notes: strings(step.notes), videos };
  });
}

export function capturedBytes(value: unknown, seen = new Set<unknown>()): number {
  if (Buffer.isBuffer(value)) return value.length;
  if (!value || typeof value !== 'object' || seen.has(value)) return 0;
  seen.add(value);
  return Object.values(value).reduce((sum: number, item) => sum + capturedBytes(item, seen), 0);
}

const LATE = Symbol('late');

export async function deadline<T>(work: Promise<T>, ms: number, stop: () => Promise<unknown>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((done) => (timer = setTimeout(() => done(LATE), ms)));
  work.catch(() => {});
  let first: T | typeof LATE;
  try {
    first = await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
  if (first !== LATE) return first;
  await stop().catch(() => {});
  throw new Error(message);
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
const BLOCKED = ['https://*', 'ws://*', 'wss://*', 'ftp://*'];

export function projectTex(root: string, html: string, check?: DeckCheck): string | null {
  const derived = deriveTex(root, html, check);
  return derived.sources && !derived.unread.length ? derived.text : null;
}

const mp4 = (url: string): boolean => {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.mp4');
  } catch {
    return false;
  }
};

export async function localVideoFile(video: { sources: string[]; duration: number }, staged: Pick<Staged, 'fileOf'>): Promise<string> {
  const source = video.sources.find(mp4);
  if (!source) throw new Error(`a video does not have an MP4 source: ${video.sources.join(', ') || 'no source'}`);
  if (!Number.isFinite(video.duration)) throw new Error(`a video did not load: ${source}`);
  const file = await staged.fileOf(source);
  if (!file) throw new Error(`a video is not a file of the project: ${source}`);
  return file;
}

function listed(label: string, items: string[]): string {
  if (!items.length) return '';
  const shown = items.slice(0, LISTED).join(', ');
  return ` ${items.length} ${label}: ${shown}${items.length > LISTED ? `, and ${items.length - LISTED} more` : ''}.`;
}

function refuseNetwork(external: string[]): void {
  if (external.length) throw new Error(`This export would fetch from the network at show time, so it was not made.${listed('addresses need the network at show time', external)} Put these files into the project and link them from there.`);
}

export function readyMessage(missing: string[], external: string[], leftOut = false): string {
  return `Ready to download.${listed('files could not be included', missing)}${listed('addresses need the network at show time', external)}${leftOut ? ` ${LEFT_OUT}` : ''}`;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const reasonOf = (e: unknown): string => (messageOf(e).includes('no space left on device') ? 'There is not enough disk space.' : messageOf(e));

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
export type Program = { command: string; args: string[] };
export type LaunchExport = (options: { proxy: string; program?: Program; low?: boolean }) => Promise<Browser>;

type Progress = (progress: number, message: string) => Promise<unknown>;

const LEFT_OUT_SCENES = `document.querySelectorAll('tycho-viewer, [data-left-out]').length`;

async function blockNetwork(page: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> }): Promise<void> {
  await page.send('Network.enable');
  await page.send('Network.setBlockedURLs', { urls: BLOCKED });
}

export function offline(browser: Browser, staged?: Pick<Staged, 'open'>): Browser {
  return {
    ...browser,
    newPage: async (...args: Parameters<Browser['newPage']>) => {
      const page = await browser.newPage(...args);
      try {
        await blockNetwork(page);
        await staged?.open(page);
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

export class ExportQueue {
  private readonly config: ServerConfig;
  private readonly store: AppStore;
  private readonly pool: ProjectPool;
  private readonly log: (message: string) => void;
  private readonly turns: SharedTurns;
  private readonly unfinished = new Map<string, Promise<void>>();
  private readonly finished = new Map<string, string[]>();
  private closed = false;
  private admitting = new Set<Promise<unknown>>();
  private readonly again = new Set<string>();
  private readonly stops = new Set<() => Promise<unknown>>();
  private readonly launchExport: LaunchExport;

  constructor(config: ServerConfig, store: AppStore, pool: ProjectPool, log: (message: string) => void = () => {}, launchExport: LaunchExport = launch as LaunchExport) {
    this.config = config;
    this.store = store;
    this.pool = pool;
    this.log = log;
    this.launchExport = launchExport;
    this.turns = new SharedTurns(config.exportConcurrency, EXPORTS_EACH - 1);
  }

  get busy(): boolean {
    return this.turns.busy;
  }

  private folderOf(jobId: string): string {
    return join(this.config.dataDir, 'exports', basename(jobId));
  }

  artifactPath(jobId: string, fileName: string): string {
    return join(this.folderOf(jobId), basename(fileName));
  }

  artifactOf(job: ExportJobRecord): string | null {
    if (job.status !== 'done' || !job.fileName) return null;
    const path = this.artifactPath(job.id, job.fileName);
    return existsSync(path) ? path : null;
  }

  listed(job: ExportJobRecord): ListedExport {
    return job.status === 'done' && !this.artifactOf(job) ? { ...job, status: 'expired' } : job;
  }

  async exportAgain(job: ExportJobRecord, rest: Omit<QueuedTask, 'job'>): Promise<ExportJobRecord | 'not expired' | null> {
    if (this.again.has(job.id) || this.listed(job).status !== 'expired') return 'not expired';
    this.again.add(job.id);
    const queued = { status: 'queued', progress: 0, message: 'Waiting' } as const;
    try {
      const admitted = await this.admit(async () => {
        await this.store.updateExportJob(job.id, queued);
        return { ...job, ...queued };
      }, rest);
      if (!admitted) this.again.delete(job.id);
      return admitted;
    } catch (e) {
      this.again.delete(job.id);
      throw e;
    }
  }

  private fail(jobId: string, error: string): Promise<void> {
    return this.store
      .updateExportJob(jobId, { status: 'failed', progress: 0, error })
      .catch((e: unknown) => this.log(`export ${jobId}: could not mark it failed: ${messageOf(e)}`));
  }

  async reconcile(): Promise<void> {
    const stale = await this.store.failStaleExports('The server restarted before this export finished');
    if (stale) this.log(`exports: marked ${stale} unfinished exports of an earlier run as failed`);
  }

  async deleteOld(now = Date.now()): Promise<void> {
    const ids = await readdir(join(this.config.dataDir, 'exports')).catch(() => []);
    for (const id of ids) {
      const made = (await stat(this.folderOf(id)).catch(() => null))?.mtimeMs ?? now;
      if (!this.unfinished.has(id) && now - made > EXPORT_KEPT_MS) await this.remove(id);
    }
  }

  private async remove(jobId: string): Promise<void> {
    await rm(this.folderOf(jobId), { recursive: true, force: true }).catch((e: Error) => this.log(`export ${jobId}: could not delete its files: ${e.message}`));
  }

  private async finish({ job, person }: QueuedTask, fileName: string, message: string): Promise<void> {
    await this.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName, message });
    const ids = [...(this.finished.get(person) ?? []).filter((id) => id !== job.id), job.id];
    this.finished.set(person, ids.slice(-EXPORTS_EACH));
    for (const id of ids.slice(0, -EXPORTS_EACH)) if (!this.unfinished.has(id)) await this.remove(id);
  }

  enqueue(task: QueuedTask): boolean {
    if (this.closed) {
      void this.fail(task.job.id, 'Server shutting down');
      return false;
    }
    const { job, person, guest } = task;
    const done = this.turns
      .run(person, !guest, () => (this.closed ? this.fail(job.id, 'Server shutting down') : this.runOne(task)))
      .catch((e: Error) => this.fail(job.id, e.message))
      .finally(() => {
        this.again.delete(job.id);
        this.unfinished.delete(job.id);
      });
    this.unfinished.set(job.id, done);
    return true;
  }

  admit(create: () => Promise<ExportJobRecord>, rest: Omit<QueuedTask, 'job'>): Promise<ExportJobRecord | null> {
    if (this.closed) return Promise.resolve(null);
    if (this.turns.full(rest.person)) return Promise.reject(new Busy());
    const admitted = (async () => {
      const job = await create().catch((e: unknown) => {
        throw new Error(reasonOf(e));
      });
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

  async drain({ stop = false } = {}): Promise<void> {
    this.closed = true;
    if (stop) await Promise.all([...this.stops].map((end) => end()));
    await Promise.allSettled([...this.admitting]);
    await Promise.all(this.unfinished.values());
  }

  private async runOne(task: QueuedTask): Promise<void> {
    const { job, projectSlug, themeVersion } = task;
    const outDir = this.folderOf(job.id);
    const modeSuffix = job.format === 'pdf' || job.format === 'pptx' ? `-${job.mode}` : '';
    const ext = job.format === 'single' ? 'html' : job.format;
    const fileName = `${projectSlug}${modeSuffix}.${ext}`;
    const outPath = join(outDir, fileName);

    let staged: Staged | null = null;
    const ended = new AbortController();
    const browsers: Browser[] = [];
    const stop = async () => {
      ended.abort(new Error('the export was stopped'));
      await Promise.all(browsers.map((browser) => browser.close().catch(() => {})));
    };
    this.stops.add(stop);
    const limit = this.config.exportMaxBytes;
    try {
      mkdirSync(outDir, { recursive: true });
      await this.store.updateExportJob(job.id, { status: 'running', progress: 10, message: 'Preparing project files' });
      const session = await this.pool.get(job.projectId, projectSlug, themeVersion);
      const html = session.authority.text;
      const root = session.root;
      const { check } = session.authority;
      const tex = projectTex(root, html, check);
      const resolved = this.pool.theme;

      if (job.format === 'single') {
        await this.store.updateExportJob(job.id, { status: 'running', progress: 45, message: 'Inlining theme and media' });
        let built;
        try {
          built = await singleOf(root, html, tex, limit, resolved.overlays, undefined, undefined, check);
        } catch (e) {
          if (e instanceof SingleTooLarge) throw new Error(`the single web page is ${e.bytes} bytes, over ${limit}, the limit of TYCHO_TALK_EXPORT_MAX_BYTES`);
          throw e;
        }
        if (!built) throw new Error('the single web page could not be built');
        refuseNetwork(built.external);
        await writePieces(outPath, built.single.size, (at, length) => built.single.piece(at, length));
        await this.finish(task, fileName, readyMessage(built.missing, []));
        return;
      }

      if (job.format === 'zip') {
        await this.store.updateExportJob(job.id, { status: 'running', progress: 45, message: 'Packaging talk folder archive' });
        refuseNetwork(await externalOf(root, html, resolved.overlays, check));
        let zip;
        try {
          zip = await zipOf(root, projectSlug, { html, bom: session.disk.bom, tex }, limit, () => true, resolved.overlays);
        } catch (e) {
          if (e instanceof TooLarge) throw new Error(`the talk folder is ${e.bytes} bytes, over ${limit}, the limit of TYCHO_TALK_EXPORT_MAX_BYTES`);
          throw e;
        }
        if (!zip) throw new Error('archive builder busy');
        await writePieces(outPath, zip.size, (at, length) => zip.piece(at, length));
        await this.finish(task, fileName, 'Ready to download.');
        return;
      }

      const deck = stage(root, html, tex, resolved.overlays);
      staged = deck;
      const proxy = await stageProxy();
      const open = async (): Promise<Browser> => {
        ended.signal.throwIfAborted();
        const browser = offline(await this.launchExport({ proxy }), deck);
        browsers.push(browser);
        if (ended.signal.aborted) await browser.close();
        ended.signal.throwIfAborted();
        return browser;
      };
      const progress = (progress: number, message: string) =>
        ended.signal.aborted ? Promise.resolve() : this.store.updateExportJob(job.id, { status: 'running', progress, message });
      let withoutRecordings = false;
      const render = async (): Promise<number> => {
        if (job.format === 'pdf') return this.renderPdf(job, deck, open, progress, outPath);
        try {
          return await this.renderPptx(job, task.still === true, deck, open, progress, outPath);
        } catch (e) {
          if (!(e instanceof NoEncoder)) throw e;
          withoutRecordings = true;
          return this.renderPptx(job, true, deck, open, progress, outPath);
        }
      };
      const seconds = Math.round(this.config.exportTimeoutMs / 1000);
      const scenes = await deadline(
        render(),
        this.config.exportTimeoutMs,
        stop,
        `the export did not finish within ${seconds} s, hence it was stopped`,
      );
      const message = readyMessage([], await externalOf(root, html, resolved.overlays, check), withoutRecordings || scenes > 0);
      if (scenes) this.log(`export ${job.id}: ${scenes} scenes were left out`);
      if (task.to !== undefined) {
        await deliver(outPath, task.to, ended.signal);
        await this.remove(job.id);
      }
      await this.finish(task, fileName, message);
    } catch (e) {
      this.log(`export ${job.id} failed: ${messageOf(e)}`);
      await this.remove(job.id);
      await this.fail(job.id, this.pool.onDevice ? reasonOf(e) : (told(e, [this.config.dataDir, this.config.repoRoot]) ?? 'request failed'));
    } finally {
      this.stops.delete(stop);
      try {
        staged?.cleanup();
      } catch (e) {
        this.log(`export staging cleanup failed for ${job.id}: ${messageOf(e)}`);
      }
    }
  }

  private async renderPdf(job: ExportJobRecord, deck: Staged, open: () => Promise<Browser>, progress: Progress, outPath: string): Promise<number> {
    await progress(30, `Rendering ${job.mode} mode PDF in Chrome`);
    const browser = await open();
    try {
      const page = await browser.newPage();
      await printView(page, deckUrl(deck.url, `print-pdf&still&theme=${job.mode}`));
      await progress(75, 'Writing PDF pages');
      const pdf = await page.pdf();
      const limit = this.config.exportMaxBytes;
      if (pdf.length > limit) throw new Error(`the PDF is ${pdf.length} bytes, over ${limit}, the limit of TYCHO_TALK_EXPORT_MAX_BYTES`);
      const scenes = number(await page.evaluate(LEFT_OUT_SCENES));
      writeFileSync(outPath, pdf);
      return scenes;
    } finally {
      await browser.close();
    }
  }

  private async renderPptx(
    job: ExportJobRecord,
    still: boolean,
    deck: Staged,
    open: () => Promise<Browser>,
    progress: Progress,
    outPath: string,
  ): Promise<number> {
    const { exportMaxBytes: limit, exportSize: size } = this.config;
    let captured = 0;
    const keep = (bytes: number) => {
      captured += bytes;
      if (captured > limit) throw new Error(`the PowerPoint file would be over ${limit} bytes, the limit of TYCHO_TALK_EXPORT_MAX_BYTES`);
    };
    await progress(25, `Opening ${job.mode} mode deck in Chrome`);
    const browser = await open();
    try {
      const page = await browser.newPage({ scale: size.scale, motion: true } as Parameters<Browser['newPage']>[0]);
      await printView(page, deckUrl(deck.url, `print-pdf&still&pdfPageHeightOffset=0&theme=${job.mode}`));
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
      const rec = !still && (await page.evaluate(TRACED)) ? await recorder(browser, size) : null;
      const slides = stackSteps(steps, rec ? await rec.live(page) : null);
      await progress(45, 'Capturing slides and recordings');
      const scenes = still ? new Map() : await recordScenes(browser, deck.url, sceneBoxes(slides), job.mode, limit, size);
      keep(capturedBytes(scenes));
      await showFirstFrames(page, scenes);
      const animations = new Map();
      const files = new Map<string, Buffer>();
      for (const slide of slides) {
        for (const { record, index, from } of slide.animations) {
          if (animations.has(record)) continue;
          const animation = await recordAnimation(page, index, from, size);
          keep(capturedBytes(animation));
          animations.set(record, animation);
        }
        slide.videos = slide.videos.flatMap((video: Record<string, any>) => {
          if (video.animation === undefined) return [video];
          const anim = animations.get(slide.animations.find((a: { id: string }) => a.id === video.animation).record);
          const box = { x: video.x, y: video.y, width: video.width, height: video.height };
          return [anim.clip && { ...box, ...anim.clip, muted: true }, anim.loop && { ...box, ...anim.loop, muted: true, after: !!anim.clip }].filter(Boolean);
        });
      }
      await page.send('Page.bringToFront');
      for (const [idx, slide] of slides.entries()) {
        const pct = 50 + Math.round(((idx + 1) / Math.max(1, slides.length)) * 40);
        await progress(pct, `Capturing slide ${idx + 1} of ${slides.length}`);
        if (slide.recorded && rec) {
          const {
            recording: { data, poster, duration, loop },
            still: image,
            tops,
          } = await rec.record(page, slide.steps);
          keep(capturedBytes([data, poster, image]));
          Object.assign(slide, { images: [image], recording: { data, poster, duration, loop }, tops });
          await showStep(page, slide.offsets.at(-1));
        } else {
          slide.images = [];
          for (const top of slide.offsets) {
            await showStep(page, top);
            const image = await page.screenshot();
            keep(image.length);
            slide.images.push(image);
          }
        }
        for (const video of slide.videos) {
          if (video.scene !== undefined) {
            Object.assign(video, scenes.get(video.scene), { muted: true });
            continue;
          }
          if (video.data) continue;
          const file = await localVideoFile(video, deck);
          keep(statSync(file).size);
          if (!files.has(file)) files.set(file, readFileSync(file));
          video.data = files.get(file);
          const { x, y, width, height } = video;
          video.poster = await page.screenshot({ x, y: slide.offsets.at(-1) + y, width, height, scale: 1 });
          keep(video.poster.length);
        }
      }
      await progress(95, 'Writing PowerPoint file');
      writeFileSync(outPath, pptx(slides));
      return number(await page.evaluate(LEFT_OUT_SCENES));
    } finally {
      await browser.close();
    }
  }
}
