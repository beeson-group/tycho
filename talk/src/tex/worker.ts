import type { FigureAnswer, OfferedJob } from '../session/protocol.ts';
import { FAILED } from '../figure-passes.mjs';
import { Engine, type Packs, type Program } from './engine.ts';

export type Asked = { id: string; job: OfferedJob; page: string } | { cancel: string };
export type Told = ({ id: string } & ({ wait: 'load' | 'pass' } | { answer: FigureAnswer } | { unable: string })) | { unanswered: number };
type Index = Packs & Record<'tex' | 'dvisvgm', { start: string; wasm: string }>;

class Canceled extends Error {}
class Unable extends Error {}

const RETRY = 2000;
const scope = self as unknown as { postMessage(told: Told): void; onmessage: ((ev: MessageEvent<Asked>) => void) | null };
let engine: Promise<Engine> | null = null;
let loaded = '';
let current = '';
let page = '';
let answered = false;
let unanswered = 0;

async function asked<T>(request: Promise<T>): Promise<T> {
  scope.postMessage({ unanswered: ++unanswered });
  try {
    return await request;
  } finally {
    scope.postMessage({ unanswered: --unanswered });
  }
}

async function get(url: URL): Promise<Uint8Array<ArrayBuffer>> {
  const id = current;
  if (!answered) scope.postMessage({ id, wait: 'load' });
  const read = async () => {
    const response = await fetch(url);
    return { status: response.status, bytes: response.ok ? new Uint8Array(await response.arrayBuffer()) : null };
  };
  const again = async (e: unknown): ReturnType<typeof read> => {
    if (!answered) await new Promise((done) => setTimeout(done, RETRY));
    if (answered || current !== id) throw e;
    return read().catch(again);
  };
  const { status, bytes } = await asked(read().catch(again));
  if (!bytes) throw new Error(`${url.pathname} was answered with ${status}`);
  return bytes;
}

async function load(from: string): Promise<Engine> {
  const pack = async (name: string) => {
    try {
      const packed = new Blob([await get(new URL(name, from))]).stream();
      return new Uint8Array(await new Response(packed.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    } catch (e) {
      throw new Unable((e as Error).message);
    }
  };
  const index: Index = JSON.parse(new TextDecoder().decode(await pack(from)));
  const program = async ({ start, wasm }: Index['tex']): Promise<Program> => {
    const url = new URL(start, from);
    const script = asked(import(url.href)).catch(() => get(url).then(() => import(`${url.href}#`))) as Promise<{ default: Program['start'] }>;
    const [module, compiled] = await Promise.all([script, pack(wasm).then((bytes) => WebAssembly.compile(bytes))]);
    return { start: module.default, wasm: compiled };
  };
  const talk = (path: string) => get(new URL(path.split('/').map(encodeURIComponent).join('/'), page));
  const [tex, dvisvgm] = await Promise.all([program(index.tex), program(index.dvisvgm)]);
  return new Engine(tex, dvisvgm, index, { pack, talk });
}

async function compile(id: string, job: OfferedJob): Promise<void> {
  answered = false;
  const pause = async () => {
    await new Promise((done) => setTimeout(done));
    if (current !== id) throw new Canceled();
  };
  const step = async () => {
    await pause();
    scope.postMessage({ id, wait: 'pass' });
  };
  let ready: Engine;
  try {
    const from = new URL(job.engine, page).href;
    if (from !== loaded) engine = load((loaded = from));
    ready = await engine!;
  } catch (e) {
    loaded = '';
    return scope.postMessage({ id, unable: (e as Error).message });
  }
  try {
    scope.postMessage({ id, answer: await ready.compile(job, step) });
  } catch (e) {
    if (e instanceof Canceled) return;
    if (e instanceof Unable) return scope.postMessage({ id, unable: e.message });
    scope.postMessage({ id, answer: { errors: [{ file: `tikz/${job.name}.tex`, line: null, message: FAILED }], inputs: [], incomplete: true } });
  }
  answered = true;
  await ready.prepare(pause).catch(() => {});
}

let lane = Promise.resolve();
scope.onmessage = ({ data }) => {
  if ('cancel' in data) {
    if (current === data.cancel) current = '';
    return;
  }
  current = data.id;
  page = data.page;
  lane = lane.then(() => (current === data.id ? compile(data.id, data.job) : undefined));
};
