import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readChecked } from '../../src/edit/disk.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { pictured, pictureKeys, type Deck as Pictured, type CodeMedia } from './picture.ts';
import { MODES, type Mode } from './verify.ts';

export type Talk = { id: string; root: string; themeVersion: string; theme: string; poster: boolean; checkDeck?: DeckCheck };
export type Picture = { image: Buffer; at: string };
export type Shown = { at: string; old?: string | null };
export type Render = (talk: Talk, mode: Mode, slides: number[], keep: (slide: number, picture: Buffer) => Promise<void>, html: string, signal: AbortSignal) => Promise<void>;

const COVER = 0;
const DIALOG = 1;
const LEFT = 2;
const LATER = 3;
type Job = { talk: Talk; mode: Mode; rank: number; asked?: number };
type Deck = Pictured & { stamp: string };

const KEY = /^[\w-]{22}\.[\w-]{22}$/;
const QUIET_MS = 5000;
const RETRY_MS = 30_000;
const ASKED_MS = 5000;
const BUSY_MS = 100;
const PATIENCE_MS = 10_000;
const TEMPLATE = /^(template|poster-\w+)$/;

const slideOf = (at: string | null | undefined): string | undefined => at?.split('.')[0];
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const turn = () => new Promise((done) => setImmediate(done));
const keyOf = (id: string, mode: Mode): string => `${basename(id)}-${mode}`;

export class Thumbs {
  private readonly dir: string;
  private readonly render: Render;
  private readonly talkAt: (id: string, themeVersion: string) => Promise<Talk>;
  private readonly log: (message: string) => void;
  private readonly busy: () => boolean;
  private readonly quietMs: number;
  private readonly retryMs: number;
  private readonly patienceMs: number;
  private readonly askedMs: number;
  private readonly decks = new Map<string, Deck>();
  private readonly media = new Map<string, CodeMedia>();
  private readonly queue = new Map<string, Job>();
  private readonly quiet = new Map<string, { timer: ReturnType<typeof setTimeout>; themeVersion: string }>();
  private readonly failed = new Map<string, number>();
  private running: { job: Job; stop: AbortController; keys: string } | null = null;
  private working = false;
  private since = 0;
  private closed = false;

  constructor(dir: string, render: Render, talkAt: Thumbs['talkAt'], log: (message: string) => void = () => {}, { busy = (): boolean => false, quietMs = QUIET_MS, retryMs = RETRY_MS, patienceMs = PATIENCE_MS, askedMs = ASKED_MS } = {}) {
    this.dir = dir;
    this.render = render;
    this.talkAt = talkAt;
    this.log = log;
    this.busy = busy;
    this.quietMs = quietMs;
    this.retryMs = retryMs;
    this.patienceMs = patienceMs;
    this.askedMs = askedMs;
  }

  cover(talk: Talk): Shown | null {
    const deck = this.deckOf(talk);
    if (!deck) return null;
    const keys = this.keysOf(talk, deck);
    const at = keys[deck.cover - 1];
    if (!at || this.has(talk.id, at, MODES)) return at ? { at } : null;
    return this.shown(talk.id, keys, MODES)[deck.cover - 1];
  }

  onPaper(talk: Talk): boolean {
    return !!this.deckOf(talk)?.paper;
  }

  slides(talk: Talk, mode: Mode): { cover: number; slides: (Shown & { slide: string })[] } | null {
    const deck = this.deckOf(talk);
    if (!deck) return null;
    const slides = this.shown(talk.id, this.keysOf(talk, deck), [mode]);
    if (slides.some((slide) => 'old' in slide)) this.ask({ talk, mode, rank: DIALOG });
    return { cover: deck.cover, slides: slides.map((shown, i) => ({ slide: deck.slides[i].own, ...shown })) };
  }

  picture(id: string, mode: Mode, at: string): Picture | null {
    if (!KEY.test(at)) return null;
    try {
      return { image: readFileSync(this.file(id, mode, at)), at };
    } catch {
      return null;
    }
  }

  coverPicture(talk: Talk, mode: Mode, asked: string): Picture | null {
    const kept = this.picture(talk.id, mode, asked);
    if (kept) return kept;
    const deck = this.deckOf(talk);
    const at = deck && this.keysOf(talk, deck)[deck.cover - 1];
    if (!at) return null;
    const current = this.picture(talk.id, mode, at);
    if (!current) this.ask({ talk, mode, rank: COVER, asked: Date.now() });
    return current;
  }

  edited(id: string, themeVersion: string): void {
    this.unquiet(id);
    for (const [key, job] of this.queue) if (job.talk.id === id && job.rank === LATER) this.queue.delete(key);
    if (this.running?.job.talk.id === id && this.running.job.rank === LATER) this.running.stop.abort();
    this.returned(id, themeVersion);
  }

  returned(id: string, themeVersion: string): void {
    const quiet = this.quiet.get(id);
    if (quiet) quiet.themeVersion = themeVersion;
    if (this.closed || quiet || TEMPLATE.test(id)) return;
    const timer = setTimeout(async () => {
      const latest = this.quiet.get(id)!.themeVersion;
      this.quiet.delete(id);
      try {
        const talk = await this.talkAt(id, latest);
        const deck = this.known(talk);
        const { job, stop, keys } = this.running ?? {};
        if (job?.talk.id === id && job.rank === LATER && deck && keys && keys !== this.keysOf(talk, deck).join()) stop!.abort();
        for (const mode of MODES) this.ask({ talk, mode, rank: LATER });
      } catch (e) {
        this.log(`the thumbnails of ${id} were not updated: ${(e as Error).message}`);
      }
    }, this.quietMs);
    timer.unref();
    this.quiet.set(id, { timer, themeVersion });
  }

  remove(id: string): void {
    this.unquiet(id);
    this.decks.delete(id);
    this.media.delete(id);
    for (const mode of MODES) this.queue.delete(keyOf(id, mode));
    if (this.running?.job.talk.id === id) this.running.stop.abort();
    for (const name of this.filesOf(id)) rmSync(join(this.dir, name), { force: true });
  }

  close(): void {
    this.closed = true;
    for (const id of [...this.quiet.keys()]) this.unquiet(id);
    this.queue.clear();
    this.running?.stop.abort();
  }

  private unquiet(id: string): void {
    clearTimeout(this.quiet.get(id)?.timer);
    this.quiet.delete(id);
  }

  private file(id: string, mode: Mode, at: string): string {
    return join(this.dir, `${keyOf(id, mode)}-${at}.jpg`);
  }

  private filesOf(id: string): string[] {
    return existsSync(this.dir) ? readdirSync(this.dir).filter((name) => name.startsWith(`${basename(id)}-`)) : [];
  }

  private has(id: string, at: string, modes: readonly Mode[]): boolean {
    return modes.every((mode) => existsSync(this.file(id, mode, at)));
  }

  private read(talk: Talk): { html: string; deck: Deck } | null {
    const file = join(talk.root, 'index.html');
    try {
      const { mtimeMs, size } = statSync(file);
      const html = readChecked(file, talk.checkDeck).toString('utf8');
      const deck = { stamp: `${mtimeMs}:${size}`, ...pictured(html) };
      this.decks.set(talk.id, deck);
      return { html, deck };
    } catch {
      this.decks.delete(talk.id);
      return null;
    }
  }

  private known(talk: Talk): Deck | null {
    const info = statSync(join(talk.root, 'index.html'), { throwIfNoEntry: false });
    const deck = this.decks.get(talk.id);
    return info && deck?.stamp === `${info.mtimeMs}:${info.size}` ? deck : null;
  }

  private deckOf(talk: Talk): Deck | null {
    const known = this.known(talk);
    if (known) return known;
    const found = this.read(talk);
    if (found) this.returned(talk.id, talk.themeVersion);
    return found?.deck ?? null;
  }

  private keysOf(talk: Talk, deck: Deck): string[] {
    const media: CodeMedia = this.media.get(talk.id) ?? new Map();
    this.media.set(talk.id, media);
    return pictureKeys(deck, talk, media);
  }

  private lastFile(id: string): string {
    return join(this.dir, `${basename(id)}-slides.json`);
  }

  private last(id: string): (string | null)[] {
    try {
      return JSON.parse(readFileSync(this.lastFile(id), 'utf8'));
    } catch {
      return [];
    }
  }

  private shown(id: string, keys: string[], modes: readonly Mode[]): Shown[] {
    const missing = new Set(keys.filter((at) => !this.has(id, at, modes)));
    if (!missing.size) return keys.map((at) => ({ at }));
    const last = this.last(id);
    const places = new Map(last.map((at, i) => [slideOf(at), i]));
    const now = new Set(keys.map(slideOf));
    let next = 0;
    return keys.map((at) => {
      const place = places.get(slideOf(at)) ?? (next < last.length && !now.has(slideOf(last[next])) ? next : -1);
      if (place >= 0) next = place + 1;
      const old = last[place];
      return missing.has(at) ? { at, old: old && this.has(id, old, modes) ? old : null } : { at };
    });
  }

  private settle(talk: Talk): void {
    const deck = this.deckOf(talk);
    if (!deck || !existsSync(this.dir)) return;
    const keys = this.keysOf(talk, deck);
    const last = this.shown(talk.id, keys, MODES).map(({ at, old }) => (old === undefined ? at : old));
    this.write(this.lastFile(talk.id), JSON.stringify(last));
    const kept = new Set([basename(this.lastFile(talk.id)), ...[...keys, ...last].flatMap((at) => (at ? MODES.map((mode) => basename(this.file(talk.id, mode, at))) : []))]);
    for (const name of this.filesOf(talk.id)) if (!kept.has(name)) rmSync(join(this.dir, name), { force: true });
  }

  private write(file: string, content: Buffer | string): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${file}.tmp`, content);
    renameSync(`${file}.tmp`, file);
  }

  private ask(job: Job): void {
    if (this.closed) return;
    const key = keyOf(job.talk.id, job.mode);
    const waiting = this.queue.get(key);
    if (!waiting || job.rank <= waiting.rank) this.queue.set(key, job);
    if (!this.working) void this.work();
    const now = this.running;
    if (!now) return;
    if (keyOf(now.job.talk.id, now.job.mode) === key) {
      if (job.rank === DIALOG && now.job.rank === LATER) now.job.rank = DIALOG;
    } else if (job.rank < now.job.rank && !now.stop.signal.aborted) {
      now.stop.abort();
      this.ask({ ...now.job });
    }
  }

  private turnOf({ rank, asked = 0 }: Job): number {
    return rank === COVER && Date.now() - asked >= this.askedMs ? LEFT : rank;
  }

  private givesWay(): boolean {
    return this.busy() && Date.now() - this.since < this.patienceMs;
  }

  private async idle(waits: () => boolean): Promise<void> {
    while (waits() && this.givesWay()) await wait(BUSY_MS);
  }

  private async work(): Promise<void> {
    this.working = true;
    this.since = Date.now();
    while (this.queue.size) {
      await turn();
      await this.idle(() => !!this.queue.size && [...this.queue.values()].every(({ rank }) => rank === LATER));
      const first = [...this.queue.values()].sort((a, b) => this.turnOf(a) - this.turnOf(b))[0];
      if (!first) break;
      this.queue.delete(keyOf(first.talk.id, first.mode));
      this.running = { job: { ...first }, stop: new AbortController(), keys: '' };
      try {
        await this.run(this.running.job, this.running.stop.signal);
      } catch (e) {
        this.log(`the thumbnails of ${first.talk.id} were not kept: ${(e as Error).message}`);
      }
      this.running = null;
    }
    this.working = false;
  }

  private missing({ talk, mode, rank }: Job, deck: Deck): Map<number, string> {
    const keys = this.keysOf(talk, deck);
    const slides = (rank === COVER ? [deck.cover] : [deck.cover, ...keys.map((_, i) => i + 1)]).filter((slide) => keys[slide - 1]);
    const files = new Map(slides.map((slide) => [this.file(talk.id, mode, keys[slide - 1]), slide]));
    const tried = (file: string) => Date.now() - (this.failed.get(file) ?? -Infinity) < this.retryMs;
    return new Map([...files].flatMap(([file, slide]) => (existsSync(file) || tried(file) ? [] : [[slide, file]])));
  }

  private async run(job: Job, signal: AbortSignal): Promise<void> {
    const { talk, mode } = job;
    const known = this.known(talk);
    const found = !known || this.missing(job, known).size ? this.read(talk) : null;
    await turn();
    const missing = found ? this.missing(job, found.deck) : new Map<number, string>();
    const count = missing.size;
    await turn();
    if (found && count) {
      this.running!.keys = this.keysOf(talk, found.deck).join();
      const keep = async (slide: number, image: Buffer) => {
        this.write(missing.get(slide)!, image);
        missing.delete(slide);
        this.since = Date.now();
        await this.idle(() => !!missing.size && job.rank === LATER && !signal.aborted);
      };
      const starting = setInterval(() => {
        if (job.rank !== LATER || missing.size < count || signal.aborted || !this.givesWay()) return;
        this.running!.stop.abort();
        this.ask({ ...job });
      }, BUSY_MS);
      starting.unref();
      try {
        await this.render(talk, mode, [...missing.keys()], keep, found.html, signal);
      } catch (e) {
        if (!signal.aborted) this.fail(talk, [...missing.values()].slice(0, missing.size === count ? count : 1), e as Error);
      } finally {
        clearInterval(starting);
      }
      if (signal.aborted) return;
      if (missing.size && missing.size < count) this.ask({ ...job });
    }
    if (count || job.rank === LATER) this.settle(talk);
    if (count && job.rank === COVER) this.returned(talk.id, talk.themeVersion);
  }

  private fail(talk: Talk, files: string[], e: Error): void {
    const now = Date.now();
    for (const [file, at] of this.failed) if (now - at >= this.retryMs) this.failed.delete(file);
    for (const file of files) this.failed.set(file, now);
    this.log(`the thumbnail of ${talk.id} was not displayed: ${e.message}`);
  }
}
