import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, statSync, type Stats } from 'node:fs';
import { readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canConfine, compileFigure, deckFigures, figureHash, figureStates, findTools, insideOf, lockTex, readerOf, readFigure, STYLE, texLocked } from '../../scripts/figures.mjs';
import { ROLE_FOLDERS } from '../layout.mjs';
import type { DeckCheck } from '../session/authority.ts';
import type { FigureAnswer, FigureError, FigureJob, FigureState } from '../session/protocol.ts';
import { meterOf, readChecked, renameRetried, signature } from './disk.ts';
import type { FigureOffers } from './figure-offers.ts';
import { reasonOf } from './http.ts';

const STABLE = 300;
const COARSEST_MTIME_TICK = 2000;
const LISTING = '\0figures';
const TIKZ = ROLE_FOLDERS.tikz;
const READ = [TIKZ, ROLE_FOLDERS.table];

export type Box = { width: number | null; height: number | null };
type Output = { hash: string; inputs?: string[] };
type Compiled = { figure: Output; text: string } | { errors: FigureError[]; inputs?: string[]; hash?: string; untried?: true };
type Compile = (args: { dir: string; name: string; source: string; box: Box; tools: Tools; signal: AbortSignal; isolated: boolean; locked: boolean; session: boolean; turn?: FigureOptions['turn']; engine?: (job: FigureJob) => Promise<FigureAnswer | null> }) => Promise<Compiled>;
type Tools = { latex: string | null; dvisvgm: string | null };
export type PreviewAnswer = { figure: Output } | { errors: FigureError[] } | { superseded: true };
type Preview = { name: string; source: string; box: Box; locked: boolean; done: (answer: PreviewAnswer) => void };
type State = { name: string | null; box: Box; state: string; source?: string; file?: string; text?: string | null; output?: Output | null };

export type FigureOptions = {
  log?: (message: string) => void;
  onChange?: () => void;
  stable?: number;
  compile?: Compile;
  tools?: Tools;
  isolated?: boolean;
  offers?: FigureOffers;
  room?: (bytes: number) => Promise<void>;
  turn?: <T>(work: () => Promise<T>) => Promise<T>;
  check?: DeckCheck;
};

type Reader = ReturnType<typeof readerOf>;

export function meteredReader(read: Reader, check?: DeckCheck): Reader {
  const meter = meterOf(check);
  return (file, encoding) => {
    meter(statOf(file)?.size ?? 0);
    return read(file, encoding);
  };
}

export class FigureWatcher {
  rev = 0;
  private dir: string;
  private html: string;
  private figures: string;
  private log: (message: string) => void;
  private onChange: () => void;
  private stable: number;
  private compile: Compile;
  private tools: Tools;
  private isolated: boolean;
  private offers: FigureOffers | null;
  private room: FigureOptions['room'];
  private turn: FigureOptions['turn'];
  private check: FigureOptions['check'];
  private reader: Reader = () => null;
  private readonly native: FigureState['compiler'];
  private known: FigureState['compiler'];
  private watched = new Map<string, string>();
  private seen: { sig: string; at: number } | null = null;
  private recent = new Set<string>();
  private read = new Map<string, { sig: string; figure: Output | null }>();
  private outputs: Record<string, string | null> = {};
  private errors: Record<string, FigureError[]> = {};
  private compiled: Record<string, number> = {};
  private uncompiled = new Set<string>();
  private compiling: string | null = null;
  private tried = new Map<string, { key: string; inputs: string[] }>();
  private stale = new Set<string>();
  private previews = new Map<string, Preview>();
  private lane: Promise<void> | null = null;
  private running: { controller: AbortController; client: string | null } | null = null;
  private polled: Promise<void> | null = null;
  private stopped = false;
  private last = '';

  constructor(dir: string, html: string, options: FigureOptions = {}) {
    this.dir = dir;
    this.html = html;
    this.figures = JSON.stringify(deckFigures(html));
    this.log = options.log ?? (() => {});
    this.onChange = options.onChange ?? (() => {});
    this.stable = options.stable ?? STABLE;
    this.compile = options.compile ?? (compileFigure as unknown as Compile);
    this.tools = options.tools ?? findTools();
    this.isolated = options.isolated === true;
    this.offers = options.offers ?? null;
    this.room = options.room;
    this.turn = options.turn;
    this.check = options.check;
    this.native = !(this.tools.latex && this.tools.dvisvgm) ? 'missing' : this.isolated && !options.compile && !canConfine() ? 'unsupported' : 'found';
    this.known = this.compiler;
    this.evaluate();
  }

  private get compiler(): FigureState['compiler'] {
    return this.offers?.ready ? 'found' : this.native;
  }

  state(): FigureState {
    const uncompiled = [...this.uncompiled].filter((name) => name !== this.compiling && !this.stale.has(name)).length;
    const compiling = this.compiling ?? this.stale.values().next().value ?? null;
    const job = this.offers?.current;
    return { outputs: { ...this.outputs }, compiling, errors: { ...this.errors }, compiled: { ...this.compiled }, uncompiled, compiler: this.compiler, ...(job && { job }) };
  }

  written(html: string): void {
    this.html = html;
    const figures = JSON.stringify(deckFigures(html));
    if (figures === this.figures) return;
    this.figures = figures;
    this.evaluate();
  }

  changed(): void {
    this.evaluate();
  }

  offered(): void {
    if (this.known === this.compiler) return this.update(() => {});
    this.known = this.compiler;
    this.tried.clear();
    this.evaluate();
  }

  poll(): void {
    if (this.polled || this.stopped) return;
    if (this.known !== this.compiler) this.offered();
    this.polled = this.look()
      .catch((e) => this.log(`figures: ${(e as Error).message}`))
      .finally(() => (this.polled = null));
  }

  preview(client: string, name: string, source: string, box: Box, locked = false): Promise<PreviewAnswer> {
    if (this.stopped) return Promise.resolve({ superseded: true });
    if (this.running?.client === client) this.running.controller.abort();
    return new Promise((done) => {
      this.previews.get(client)?.done({ superseded: true });
      this.previews.delete(client);
      this.previews.set(client, { name, source, box, locked, done });
      this.pump();
    });
  }

  lock(): void {
    if (texLocked(this.dir)) return;
    lockTex(this.dir);
    this.log('a guest changes the TeX of the talk, hence LaTeX reads only the files of the talk and of TeX until you delete tikz/locked.txt');
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.running?.controller.abort();
    for (const preview of this.previews.values()) preview.done({ superseded: true });
    this.previews.clear();
    await this.idle();
  }

  async idle(): Promise<void> {
    while (this.polled || this.lane) await (this.polled ?? this.lane);
  }

  private update(change: () => void): void {
    change();
    const state = JSON.stringify(this.state());
    if (state === this.last) return;
    this.last = state;
    this.rev++;
    this.onChange();
  }

  private listing(): string {
    return READ.map((folder) => {
      try {
        return readdirSync(join(this.dir, folder)).filter((name) => !name.startsWith('.')).sort().join('/');
      } catch {
        return '';
      }
    }).join('\n');
  }

  private output(name: string): Output | null {
    const file = join(this.dir, TIKZ, `${name}.js`);
    const sig = this.watched.get(file) ?? '';
    const cached = this.read.get(name);
    if (cached && sig && cached.sig === sig && !this.recent.has(file)) return cached.figure;
    const figure = readFigure(this.dir, name, this.reader) as Output | null;
    this.read.set(name, { sig, figure });
    return figure;
  }

  private states(): State[] {
    this.reader = meteredReader(readerOf(this.dir, this.isolated), this.check);
    try {
      this.checkPreamble();
      return figureStates(this.dir, this.html, (name: string) => this.output(name), this.reader) as State[];
    } catch (e) {
      if (!this.check) throw e;
      this.log(`the figures are not read: ${reasonOf(e)}`);
      return [];
    }
  }

  private checkPreamble(): void {
    const preamble = join(this.dir, 'preamble.tex');
    if (this.check && existsSync(preamble)) readChecked(preamble, this.check);
  }

  private isTried(figure: State, listing: string): boolean {
    const tried = this.tried.get(figure.name!);
    if (!tried) return false;
    try {
      return tried.key === this.key(figure, tried.inputs, listing);
    } catch (e) {
      if (!this.check) throw e;
      return true;
    }
  }

  private key(figure: State, inputs: string[], listing: string): string {
    return `${figureHash({ dir: this.dir, source: figure.text!, box: figure.box, inputs, reader: this.reader })}\n${listing}`;
  }

  private evaluate(): void {
    const watched = new Map<string, string>();
    this.recent = new Set();
    const watch = (path: string) => {
      const s = statOf(path);
      if (s && s.mtimeMs > Date.now() - COARSEST_MTIME_TICK) this.recent.add(path);
      watched.set(path, s ? signature(s) : '');
    };
    watch(join(this.dir, 'preamble.tex'));
    watch(STYLE);
    for (const { name } of deckFigures(this.html)) if (name && /^[\w-]+$/.test(name)) watch(join(this.dir, TIKZ, `${name}.js`));
    this.watched = watched;
    const listing = this.listing();
    watched.set(LISTING, listing);
    const states = this.states();
    const names = new Set(states.flatMap((figure) => (figure.state === 'invalid' ? [] : [figure.name!])));
    this.update(() => {
      this.outputs = {};
      this.uncompiled = new Set(states.flatMap((figure) => (figure.state === 'stale' || figure.state === 'missing' ? [figure.name!] : [])));
      for (const name of Object.keys(this.errors)) if (!names.has(name)) delete this.errors[name];
      for (const name of this.stale) if (!names.has(name)) this.stale.delete(name);
      for (const figure of states) {
        if (figure.state === 'invalid') continue;
        const name = figure.name!;
        this.outputs[name] = figure.output?.hash ?? null;
        watch(join(this.dir, figure.source!));
        const tried = this.tried.get(name);
        for (const input of [...(figure.output?.inputs ?? []), ...(tried?.inputs ?? [])]) watch(join(this.dir, input));
        if (figure.state === 'current') {
          delete this.errors[name];
          this.tried.delete(name);
          this.stale.delete(name);
        } else if (figure.state !== 'no source' && this.compiler === 'found' && !this.isTried(figure, listing)) this.stale.add(name);
      }
    });
    this.pump();
  }

  private async look(): Promise<void> {
    const sigs = await Promise.all(
      [...this.watched.keys()].map(async (path) => [path, path === LISTING ? await listingOf(this.dir) : await stat(path).then(signature, () => '')] as const),
    );
    const now = performance.now();
    if (this.recent.size || sigs.some(([path, sig]) => this.watched.get(path) !== sig)) {
      const all = sigs.map(([path, sig]) => `${path}\n${sig}`).join('\n');
      if (this.seen?.sig !== all) this.seen = { sig: all, at: now };
      else if (now - this.seen.at >= this.stable) {
        this.seen = null;
        this.evaluate();
      }
    } else this.seen = null;
  }

  private pump(): void {
    if (this.lane || this.stopped || (!this.previews.size && !this.stale.size)) return;
    this.lane = (async () => {
      while (!this.stopped) {
        const waiting = [...this.previews];
        const [client, preview] = waiting.find(([, { locked }]) => !locked) ?? waiting[0] ?? [];
        if (preview) {
          this.previews.delete(client!);
          const out = await this.compileOne(client!, preview).catch((e) => ({ errors: [{ file: null, line: null, message: reasonOf(e) }] }));
          preview.done(out === null ? { superseded: true } : 'errors' in out ? { errors: out.errors } : { figure: out.figure });
          if (!preview.locked) continue;
        }
        const name = this.stale.values().next().value;
        if (name === undefined) break;
        this.stale.delete(name);
        await this.write(name);
        this.compiling = null;
        this.evaluate();
      }
    })()
      .catch((e) => this.log(`figures: ${(e as Error).message}`))
      .finally(() => {
        this.lane = null;
        this.update(() => (this.compiling = null));
        this.pump();
      });
  }

  private async compileOne(client: string | null, { name, source, box, locked = false }: { name: string; source: string; box: Box; locked?: boolean }): Promise<Compiled | null> {
    this.checkPreamble();
    const controller = new AbortController();
    this.running = { controller, client };
    try {
      const out = await this.compile({ dir: this.dir, name, source, box, tools: this.tools, signal: controller.signal, isolated: this.isolated, locked, session: true, turn: this.turn, ...(this.offers && { engine: (job: FigureJob) => this.offers!.run(job, client, controller.signal) }) });
      return controller.signal.aborted ? null : out;
    } finally {
      this.running = null;
    }
  }

  private async write(name: string): Promise<void> {
    const listing = this.listing();
    const figure = this.states().find((f) => f.name === name);
    if (!figure || (figure.state !== 'stale' && figure.state !== 'missing')) return;
    if (this.isTried(figure, listing)) return;
    this.update(() => (this.compiling = name));
    const out = await this.compileOne(null, { name, source: figure.text!, box: figure.box });
    if (out === null || ('untried' in out && out.untried)) return;
    this.compiled[name] = Date.now();
    const inputs = ('errors' in out ? out.inputs : out.figure.inputs) ?? [];
    const used = 'errors' in out ? out.hash : out.figure.hash;
    this.tried.set(name, { key: used ? `${used}\n${listing}` : this.key(figure, inputs, listing), inputs });
    if ('errors' in out) {
      this.errors[name] = out.errors;
      for (const error of out.errors) this.log(`${error.file ?? figure.source}${error.line === null ? '' : `:${error.line}`}: ${error.message}`);
      this.log(`${figure.file}: not compiled${figure.state === 'stale' ? ', the last good output is kept' : ''}`);
      return;
    }
    const now = this.states().find((f) => f.name === name);
    if (now?.text !== figure.text || JSON.stringify(now?.box) !== JSON.stringify(figure.box)) return;
    const folder = this.isolated ? insideOf(this.dir, TIKZ) : join(this.dir, TIKZ);
    const file = join(folder ?? this.dir, `${name}.js`);
    const tmp = join(folder ?? this.dir, `.${name}.js.${randomBytes(6).toString('hex')}.tmp`);
    try {
      if (folder === null) throw new Error(`${TIKZ} is a link out of the talk folder`);
      await this.room?.(Buffer.byteLength(out.text) - (statOf(file)?.size ?? 0));
      await writeFile(tmp, out.text);
      await renameRetried(tmp, file);
      delete this.errors[name];
      this.log(`${figure.file}: compiled`);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      this.errors[name] = [{ file: figure.file!, line: null, message: `could not write ${figure.file}: ${reasonOf(e)}` }];
      this.log(`could not write ${file}: ${(e as Error).message}`);
    }
  }
}

function statOf(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

const listingOf = async (dir: string) =>
  (
    await Promise.all(
      READ.map((folder) =>
        readdir(join(dir, folder)).then(
          (names) => names.filter((name) => !name.startsWith('.')).sort().join('/'),
          () => '',
        ),
      ),
    )
  ).join('\n');
