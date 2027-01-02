import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, statSync, type Stats } from 'node:fs';
import { readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canConfine, compileFigure, figureHash, figureState, figureStates, findTools, insideOf, lockTex, readerOf, readFigure, sourceTooLarge, STAGED_MAX, STYLE, texLocked } from '../../scripts/figures.mjs';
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
type Output = { hash: string; content?: string; version?: string; inputs?: string[] };
type Figure = { name: string; box: Box };
type Compiled = { figure: Output; text: string } | { errors: FigureError[]; inputs?: string[]; hash?: string; untried?: true };
type Compile = (args: { dir: string; name: string; source: string; box: Box; tools: Tools; signal: AbortSignal; isolated: boolean; locked: boolean; session: boolean; turn?: FigureOptions['turn']; engine?: (job: FigureJob) => Promise<FigureAnswer | null> }) => Promise<Compiled>;
type Tools = { latex: string | null; dvisvgm: string | null };
export type PreviewAnswer = { figure: Output } | { errors: FigureError[] } | { superseded: true };
type Preview = { name: string; source: string; box: Box; locked: boolean; done: (answer: PreviewAnswer) => void };
type State = Figure & { state: string; source: string; file: string; text: string | null; output: Output | null };
type Kept = { of: unknown[]; files: Map<string, string>; bytes: number; value: unknown };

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

export function meteredReader(read: Reader, meter: (bytes: number) => void): Reader {
  return (file, encoding) => {
    meter(statOf(file)?.size ?? 0);
    return read(file, encoding);
  };
}

const figuresOf = (html: string) => figureStates('', html, (figure: Figure) => figure).filter(({ state }: { state?: string }) => state !== 'invalid') as Figure[];

export class FigureWatcher {
  rev = 0;
  private dir: string;
  private figures: Figure[];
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
  private readonly native: FigureState['compiler'];
  private known: FigureState['compiler'];
  private watched = new Map<string, string>();
  private seen: { sig: string; at: number } | null = null;
  private recent = new Set<string>();
  private kept = new Map<string, Kept>();
  private outputs: Record<string, string | null> = {};
  private errors: Record<string, FigureError[]> = {};
  private compiled: Record<string, number> = {};
  private uncompiled = new Set<string>();
  private compiling: string | null = null;
  private tried = new Map<string, { hash: string; listing: string; inputs: string[] }>();
  private stale = new Set<string>();
  private previews = new Map<string, Preview>();
  private lane: Promise<void> | null = null;
  private running: { controller: AbortController; client: string | null } | null = null;
  private polled: Promise<void> | null = null;
  private stopped = false;
  private last = '';

  constructor(dir: string, html: string, options: FigureOptions = {}) {
    this.dir = dir;
    this.figures = figuresOf(html);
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
    const figures = figuresOf(html);
    if (JSON.stringify(figures) === JSON.stringify(this.figures)) return;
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
    return digest(
      READ.map((folder) => {
        try {
          return readdirSync(join(this.dir, folder));
        } catch {
          return [];
        }
      }),
    );
  }

  private watch(path: string): string {
    const known = this.watched.get(path);
    if (known !== undefined) return known;
    const s = statOf(path);
    if (s && s.mtimeMs > Date.now() - COARSEST_MTIME_TICK) this.recent.add(path);
    const sig = s ? signature(s) : '';
    this.watched.set(path, sig);
    return sig;
  }

  private states(): (State & { tried: boolean })[] {
    const listing = this.watched.get(LISTING);
    const read = readerOf(this.dir, this.isolated);
    const meter = meterOf(this.check);
    const before = this.kept;
    this.kept = new Map();
    const once = <T>(id: string, of: unknown[], work: (reader: Reader) => T): T => {
      let kept = before.get(id);
      if (kept && kept.of.every((value, i) => value === of[i]) && [...kept.files].every(([file, sig]) => this.watch(file) === sig)) meter(kept.bytes);
      else {
        const files = new Map<string, string>();
        let bytes = 0;
        const reader = meteredReader(read, (size) => (bytes += meter(size)));
        const value = work((file, encoding) => {
          files.set(file, this.watch(file));
          return reader(file, encoding);
        });
        kept = { of, files, bytes, value };
      }
      if (![...kept.files.keys()].some((file) => this.recent.has(file))) this.kept.set(id, kept);
      return kept.value as T;
    };
    try {
      this.checkPreamble();
      return this.figures.map((figure) => {
        const { name, box } = figure;
        const output = once(`${name}.js`, [], (reader) => this.outputOf(name, reader));
        const tried = this.tried.get(name);
        const { hash, ...state } = once(name, [box.width, box.height, output, tried, this.watch(STYLE), this.watch(join(this.dir, TIKZ, `${name}.tex`))], (reader) => {
          const state = this.stateOf(figure, reader, output);
          return { ...state, text: null, hash: tried && state.text !== null ? this.hashOf(state, tried.inputs, reader) : null };
        });
        return { ...state, tried: !!tried && tried.hash === hash && tried.listing === listing };
      });
    } catch (e) {
      if (!this.check) throw e;
      this.log(`the figures are not read: ${reasonOf(e)}`);
      return [];
    }
  }

  private outputOf(name: string, reader: Reader): Output | null {
    const figure = readFigure(this.dir, name, reader) as Output | null;
    return figure && { hash: figure.hash, content: figure.content, version: figure.version, inputs: figure.inputs };
  }

  private stateOf(figure: Figure, reader: Reader, output = this.outputOf(figure.name, reader)): State {
    const source = `${TIKZ}/${figure.name}.tex`;
    const large = this.isolated && (statOf(join(this.dir, source))?.size ?? 0) > STAGED_MAX;
    if (large) return { ...figure, file: `${TIKZ}/${figure.name}.js`, source, text: null, output, state: 'too large' };
    const state = figureState(this.dir, figure, reader, output) as State;
    if (state.text !== null) this.check?.(state.text);
    return state;
  }

  private hashOf(figure: State, inputs: string[], reader: Reader): string {
    return figureHash({ dir: this.dir, source: figure.text!, box: figure.box, inputs, reader });
  }

  private checkPreamble(): void {
    const preamble = join(this.dir, 'preamble.tex');
    if (this.check && existsSync(preamble)) readChecked(preamble, this.check);
  }

  private evaluate(): void {
    this.watched = new Map([[LISTING, this.listing()]]);
    this.recent = new Set();
    this.watch(join(this.dir, 'preamble.tex'));
    this.watch(STYLE);
    const states = this.states();
    const names = new Set(states.map(({ name }) => name));
    this.update(() => {
      this.outputs = {};
      this.uncompiled = new Set(states.flatMap(({ name, state }) => (state === 'current' || state === 'no source' ? [] : [name])));
      for (const name of Object.keys(this.errors)) if (!names.has(name)) delete this.errors[name];
      for (const name of this.stale) if (!names.has(name)) this.stale.delete(name);
      for (const { name, state, output, tried } of states) {
        this.outputs[name] = output?.hash ?? null;
        if (state === 'current') {
          delete this.errors[name];
          this.tried.delete(name);
          this.stale.delete(name);
        } else if (state === 'too large') this.errors[name] = [sourceTooLarge(name)];
        else if (state !== 'no source' && this.compiler === 'found' && !tried) this.stale.add(name);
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
        await new Promise(setImmediate);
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
    const reader = meteredReader(readerOf(this.dir, this.isolated), meterOf(this.check));
    const named = () => this.figures.find((figure) => figure.name === name);
    const found = named();
    const figure = found && this.stateOf(found, reader);
    if (!figure || (figure.state !== 'stale' && figure.state !== 'missing')) return;
    const tried = this.tried.get(name);
    if (tried && tried.listing === listing && tried.hash === this.hashOf(figure, tried.inputs, reader)) return;
    this.update(() => (this.compiling = name));
    const out = await this.compileOne(null, { name, source: figure.text!, box: figure.box });
    if (out === null || ('untried' in out && out.untried)) return;
    this.compiled[name] = Date.now();
    const inputs = ('errors' in out ? out.inputs : out.figure.inputs) ?? [];
    const used = 'errors' in out ? out.hash : out.figure.hash;
    this.tried.set(name, { hash: used ?? this.hashOf(figure, inputs, reader), listing, inputs });
    if ('errors' in out) {
      this.errors[name] = out.errors;
      for (const error of out.errors) this.log(`${error.file ?? figure.source}${error.line === null ? '' : `:${error.line}`}: ${error.message}`);
      this.log(`${figure.file}: not compiled${figure.state === 'stale' ? ', the last good output is kept' : ''}`);
      return;
    }
    if (JSON.stringify(named()) !== JSON.stringify(found) || reader(join(this.dir, figure.source)) !== figure.text) return;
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

const digest = (folders: string[][]) =>
  createHash('sha256')
    .update(folders.map((names) => names.filter((name) => !name.startsWith('.')).sort().join('/')).join('\n'))
    .digest('hex');

const listingOf = async (dir: string) => digest(await Promise.all(READ.map((folder) => readdir(join(dir, folder)).catch(() => []))));
