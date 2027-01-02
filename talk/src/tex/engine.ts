import { AFTER_PACKAGES, applyBoxTransforms, blankSpecials, DVISVGM_ARGS, errorsOf, fitFigure, LATEX_ARGS, LONG_LINES, needsGhostscript, PREAMBLE, refusedSpecial, SOURCE, STYLE_FILE, sizeOfSvg, UNREAD, WRAPPER, wrapperOf } from '../figure-passes.mjs';
import type { FigureAnswer, FigureError, FigureJob } from '../session/protocol.ts';

export type Packs = { names: string[]; files: Record<string, [pack: number, at: number, size: number]> };

type Node = { path: string; size: number; mode: number; id: number; node_ops: object; stream_ops: object };
type Stream = { node: Node; position: number };
type FileSystem = {
  ErrnoError: new (code: number) => Error;
  chdir(path: string): void;
  createNode(parent: Node | null, name: string, mode: number): Node;
  mkdir(path: string): void;
  mount(type: object, options: object, path: string): void;
  readFile(path: string): Uint8Array;
  readdir(path: string): string[];
  writeFile(path: string, data: Uint8Array | string): void;
};
type Module = { FS: FileSystem; ENV: Record<string, string>; callMain(args: string[]): number | undefined };
export type Program = { start: (options: object) => Promise<Module>; wasm: WebAssembly.Module };

const FOLDER = 0o40555;
const FILE = 0o100444;
const NO_ENTRY = 44;
const INVALID = 28;
const TREE = '/texmf';
const TALK = '/talk';
const OUT = '/out';
const FORMAT = `${WRAPPER}.fmt`;
const DUMP = `${Array.from({ length: 16 }, (_, stream) => `\\ifeof${stream} `).join('')}\\dump${'\\fi'.repeat(16)}\n`;
const LOST = /(?:can't|cannot|could not|unable to) (?:find|open|read|load|embed|process)|not found|no (?:valid )?font/i;
const SUBSTITUTED = /No file \S+\.fd\./;
const NO_OUTLINE = [/can't embed font '([^']+)'/, /no font file found for '([^']+)'/];

class Unloaded {
  readonly key: string;
  constructor(key: string) {
    this.key = key;
  }
}

class Folder {
  readonly names = new Map<string, Folder | number>();
  add(path: string, size: number): void {
    const parts = path.split('/');
    const name = parts.pop()!;
    let folder: Folder = this;
    for (const part of parts) {
      const next = folder.names.get(part);
      if (next instanceof Folder) folder = next;
      else folder.names.set(part, (folder = new Folder()));
    }
    folder.names.set(name, size);
  }
  list(path = '.'): string {
    const inner = [...this.names].flatMap(([name, entry]) => (entry instanceof Folder ? [entry.list(`${path}/${name}`)] : []));
    return `\n${path}:\n${[...this.names.keys()].join('\n')}\n${inner.join('')}`;
  }
}

function mount(FS: FileSystem, at: string, root: Folder, read: (path: string) => Uint8Array): void {
  const fail = (code: number) => {
    throw new FS.ErrnoError(code);
  };
  const make = (parent: Node | null, name: string, entry: Folder | number): Node => {
    const folder = entry instanceof Folder;
    const node = FS.createNode(parent, name, folder ? FOLDER : FILE);
    node.path = parent?.path ? `${parent.path}/${name}` : parent ? name : '';
    node.size = folder ? 4096 : entry;
    const time = new Date(0);
    const getattr = () => ({ dev: 1, ino: node.id, mode: node.mode, nlink: 1, uid: 0, gid: 0, rdev: 0, size: node.size, atime: time, mtime: time, ctime: time, blksize: 4096, blocks: Math.ceil(node.size / 4096) });
    node.node_ops = folder
      ? {
          getattr,
          lookup: (_: Node, name: string) => (entry.names.has(name) ? make(node, name, entry.names.get(name)!) : fail(NO_ENTRY)),
          readdir: () => ['.', '..', ...entry.names.keys()],
        }
      : { getattr };
    node.stream_ops = {
      llseek: (stream: Stream, offset: number, whence: number) => {
        const position = offset + (whence === 1 ? stream.position : whence === 2 ? node.size : 0);
        return position < 0 ? fail(INVALID) : position;
      },
      read: (_: Stream, buffer: Uint8Array, offset: number, length: number, position: number) => {
        const bytes = read(node.path).subarray(position, position + length);
        buffer.set(bytes, offset);
        return bytes.length;
      },
    };
    return node;
  };
  FS.mkdir(at);
  FS.mount({ mount: () => make(null, '/', root) }, {}, at);
}

type Saved = { key: string; read: Map<string, Uint8Array>; format: Uint8Array | null };
const shape = (cut: string, font: string) => `\\DeclareFontShape{T1}${cut}{<->${font}}{}`;
const SHAPES = [shape('{cmr}{bx}{sc}', 'ssub*cmr/bx/n'), shape('{cmr}{bx}{scsl}', 'ssub*cmr/bx/n'), shape('{cmr}{b}{scsl}', 'ssub*cmr/b/n'), shape('{cmss}{sbc}{n}', 'ec-lmssdc10')].join('');

function missingFont(log: string, said: string): string | undefined {
  const family = [...log.matchAll(/Font shape `([^/']+)\/([^/']+)\//g)].find(([, encoding, name]) => log.includes(`No file ${encoding}${name}.fd.`))?.[2];
  return family ?? NO_OUTLINE.map((pattern) => pattern.exec(said)?.[1]).find(Boolean);
}

export type Sources = { pack: (name: string) => Promise<Uint8Array>; talk: (path: string) => Promise<Uint8Array> };

export class Engine {
  private tex: Program;
  private dvisvgm: Program;
  private packs: Packs;
  private sources: Sources;
  private loaded = new Map<string, Uint8Array>();
  private tree = new Folder();
  private saved = new Map<string, Saved>();
  prepare: (step: () => Promise<void>) => Promise<void> = async () => {};

  constructor(tex: Program, dvisvgm: Program, packs: Packs, sources: Sources) {
    this.tex = tex;
    this.dvisvgm = dvisvgm;
    this.packs = packs;
    this.sources = sources;
    for (const [path, [, , size]] of Object.entries(packs.files)) this.tree.add(path, size);
    const list = new TextEncoder().encode(`% ls-R -- filename database for kpathsea; do not change this line.\n${this.tree.list()}`);
    this.tree.add('ls-R', list.length);
    this.loaded.set('ls-R', list);
  }

  async compile(job: FigureJob, step: () => Promise<void> = async () => {}): Promise<FigureAnswer> {
    const files = new Folder();
    for (const [path, size] of Object.entries(job.files)) files.add(path, size);
    const own = new Map<string, Uint8Array>();
    const readTalk = (path: string) => {
      const bytes = own.get(path);
      if (!bytes) throw new Unloaded(path);
      return bytes;
    };
    const load = async (path: string) => {
      const bytes = own.get(path) ?? (await this.sources.talk(path));
      own.set(path, bytes);
      return bytes;
    };
    const run = async (program: Program, name: string, args: string[], written: Record<string, Uint8Array | string>, wanted: string[]) => {
      for (;;) {
        await step();
        try {
          return await this.run(program, name, args, written, wanted, files, readTalk);
        } catch (e) {
          if (!(e instanceof Unloaded)) throw e;
          if (Object.hasOwn(job.files, e.key)) await load(e.key);
          else this.loaded.set(e.key, await this.sources.pack(e.key));
        }
      }
    };
    const texts: Record<string, string> = { [`${SOURCE}.tex`]: job.source, [STYLE_FILE]: job.style, ...(job.preamble === null ? {} : { [`${PREAMBLE}.tex`]: job.preamble }) };
    const localOf = (path: string) => (path.startsWith(`${TALK}/`) ? path.slice(TALK.length + 1) : path.startsWith('/') ? null : path.replace(/^\.\//, ''));
    const source = `tikz/${job.name}.tex`;
    const decode = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? undefined);
    const inputsOf = (fls: Uint8Array | null) => [...decode(fls).matchAll(/^INPUT (.+)$/gm)].flatMap(([, path]) => localOf(path.trim()) ?? []).filter((path) => Object.hasOwn(job.files, path));
    const latexOf = (format: string[], written: Record<string, Uint8Array | string>, wanted: string[]) => run(this.tex, 'pdftex', ['-progname=latex', ...LATEX_ARGS, `-output-directory=${OUT}`, ...format, `${WRAPPER}.tex`], { ...texts, ...written }, wanted);
    const heads = new Map<string, string>();
    const keyOf = (head: string) => JSON.stringify([head, job.style, job.preamble, Object.keys(job.files).sort()]);
    const savedOf = async (mode: string, head: string) => {
      const saved = this.saved.get(mode);
      if (saved?.key !== keyOf(head)) return null;
      for (const [path, bytes] of saved.read) {
        const now = await load(path);
        if (now.length !== bytes.length || now.some((byte, at) => byte !== bytes[at])) return null;
      }
      return saved;
    };
    const save = async (mode: string, head: string) => {
      const written = { [`${WRAPPER}.tex`]: head + DUMP };
      const { status, files, left } = await latexOf(['-ini', '&latex'], written, ['fls', 'log', 'fmt']);
      const log = decode(files.log);
      const expected = ['.', '..', FORMAT, `${WRAPPER}.fls`, `${WRAPPER}.log`, ...Object.keys({ ...texts, ...written })];
      const whole = status === 0 && !SUBSTITUTED.test(log) && left.every((name) => expected.includes(name));
      const read: Saved['read'] = new Map();
      for (const path of inputsOf(files.fls)) read.set(path, await load(path));
      this.saved.set(mode, { key: keyOf(head), read, format: whole ? files.fmt : null });
    };
    this.prepare = async (next) => {
      step = next;
      for (const [mode, head] of heads) {
        if (await savedOf(mode, head)) continue;
        this.saved.delete(mode);
        await save(mode, head).catch((e) => {
          if (!(e instanceof WebAssembly.RuntimeError)) throw e;
          this.saved.set(mode, { key: keyOf(head), read: new Map(), format: null });
        });
      }
    };
    let incomplete = false;
    const pass = async (mode: string, fit: object) => {
      const whole = SHAPES + wrapperOf({ mode, preamble: job.preamble !== null, ...fit });
      const cut = whole.indexOf(AFTER_PACKAGES);
      heads.set(mode, whole.slice(0, cut));
      const saved = await savedOf(mode, whole.slice(0, cut));
      const format = saved?.format;
      const wrapper = format ? whole.slice(cut) : whole;
      const latex = await latexOf([`-fmt=${format ? `${OUT}/${FORMAT}` : 'latex'}`], { [`${WRAPPER}.tex`]: wrapper, ...(format && { [FORMAT]: format }) }, ['fls', 'log', 'dvi']);
      const inputs = [...new Set([...(format ? saved.read.keys() : []), ...inputsOf(latex.files.fls)])].sort();
      const log = decode(latex.files.log);
      const failed = (message: string) => ({ errors: [{ file: source, line: null, message }], inputs });
      if (latex.status !== 0) {
        const errors: FigureError[] = errorsOf(log || latex.said, { name: job.name, localOf, lock: job.lock as null, texts: { [WRAPPER]: wrapper, [SOURCE]: job.source, [PREAMBLE]: job.preamble } });
        incomplete ||= errors.some(({ message }) => UNREAD.test(message));
        return { errors, inputs };
      }
      const { dvi } = latex.files;
      const refused = dvi && job.lock !== null ? blankSpecials(dvi) : null;
      if (refused !== null) return failed(refusedSpecial(new TextDecoder().decode(Uint8Array.from(refused, (c) => c.charCodeAt(0)))));
      if (dvi) applyBoxTransforms(dvi);
      const svg = dvi ? await run(this.dvisvgm, 'dvisvgm', [...DVISVGM_ARGS, `--output=${OUT}/${WRAPPER}.svg`, `${OUT}/${WRAPPER}.dvi`], { [`${WRAPPER}.dvi`]: dvi }, ['svg']) : null;
      incomplete ||= SUBSTITUTED.test(log) || !svg?.files.svg || needsGhostscript(dvi!) || LOST.test(svg.said);
      const font = missingFont(log, svg?.said ?? '');
      if (font) {
        incomplete = true;
        return { errors: [{ file: null, line: null, message: `The font ${font} is not available. Use another font.` }], inputs };
      }
      if (!svg?.files.svg || svg.status !== 0) return failed(`dvisvgm failed: ${svg?.said.trim().split('\n').pop() ?? 'there is no page'}`);
      const text = decode(svg.files.svg);
      const { width, height } = sizeOfSvg(text);
      return Number.isNaN(width + height) ? failed('dvisvgm wrote a figure without a size') : { svg: text, width, height, inputs };
    };
    const { light, dark, factor, errors, inputs } = await fitFigure({ source: job.source, box: job.box, pass });
    return { ...(errors ? { errors } : { light, dark, factor }), inputs, ...((incomplete as boolean) ? { incomplete: true as const } : {}) };
  }

  private readTree(path: string): Uint8Array {
    const own = this.loaded.get(path);
    if (own) return own;
    const [pack, at, size] = this.packs.files[path];
    const bytes = this.loaded.get(this.packs.names[pack]);
    if (!bytes) throw new Unloaded(this.packs.names[pack]);
    return bytes.subarray(at, at + size);
  }

  private async run(program: Program, name: string, args: string[], written: Record<string, Uint8Array | string>, wanted: string[], talk: Folder, readTalk: (path: string) => Uint8Array) {
    const said: string[] = [];
    const print = (line: string) => said.push(line);
    const module = await program.start({
      noInitialRun: true,
      thisProgram: `/bin/${name}`,
      print,
      printErr: print,
      preRun: [({ ENV }: Module) => Object.assign(ENV, { TEXMFCNF: `${TREE}/web2c`, TEXINPUTS: `${OUT}:`, HOME: OUT, openin_any: 'p', openout_any: 'p', ...LONG_LINES })],
      instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
        void WebAssembly.instantiate(program.wasm, imports).then((instance) => done(instance, program.wasm));
        return {};
      },
    });
    const { FS } = module;
    FS.mkdir('/bin');
    FS.writeFile(`/bin/${name}`, '');
    mount(FS, TREE, this.tree, (path) => this.readTree(path));
    mount(FS, TALK, talk, readTalk);
    FS.mkdir(OUT);
    for (const [file, data] of Object.entries(written)) FS.writeFile(`${OUT}/${file}`, data);
    FS.chdir(TALK);
    let status = 0;
    try {
      status = module.callMain([...args]) ?? 0;
    } catch (e) {
      if ((e as Error).name !== 'ExitStatus') throw e;
      status = (e as { status: number }).status;
    }
    const files: Record<string, Uint8Array | null> = {};
    for (const kind of wanted) {
      try {
        files[kind] = FS.readFile(`${OUT}/${WRAPPER}.${kind}`);
      } catch {
        files[kind] = null;
      }
    }
    return { status, said: said.join('\n'), files, left: FS.readdir(OUT) };
  }
}
