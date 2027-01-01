import { ENGINE_FOLDER } from '../layout.mjs';
import type { FigureAnswer, FigureJob } from '../session/protocol.ts';
import { Engine, type Program } from './engine.ts';

export type Asked = { id: string; job: FigureJob; page: string } | { cancel: string };
export type Told = { id: string; wait: 'load' | 'pass' } | { id: string; answer: FigureAnswer } | { unable: string };

class Canceled extends Error {}
class Unable extends Error {}

const scope = self as unknown as { postMessage(told: Told): void; onmessage: ((ev: MessageEvent<Asked>) => void) | null };
const folder = new URL(ENGINE_FOLDER.replace(/^theme\//, '') + '/', import.meta.url);
let engine: Promise<Engine> | null = null;
let current = '';
let page = '';

async function get(url: URL): Promise<Response> {
  scope.postMessage({ id: current, wait: 'load' });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname} was answered with ${response.status}`);
  return response;
}

async function pack(name: string): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const { body } = await get(new URL(`${name}.gz`, folder));
    return new Uint8Array(await new Response(body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  } catch (e) {
    throw new Unable((e as Error).message);
  }
}

async function program(name: string): Promise<Program> {
  const [{ default: start }, wasm] = await Promise.all([import(new URL(`${name}.mjs`, folder).href) as Promise<{ default: Program['start'] }>, pack(`${name}.wasm`).then((bytes) => WebAssembly.compile(bytes))]);
  return { start, wasm };
}

async function load(): Promise<Engine> {
  const [tex, dvisvgm, index] = await Promise.all([program('tex'), program('dvisvgm'), pack('index')]);
  const talk = async (path: string) => new Uint8Array(await (await get(new URL(path.split('/').map(encodeURIComponent).join('/'), page))).arrayBuffer());
  return new Engine(tex, dvisvgm, JSON.parse(new TextDecoder().decode(index)), { pack, talk });
}

async function compile(id: string, job: FigureJob): Promise<void> {
  const step = async () => {
    scope.postMessage({ id, wait: 'pass' });
    await new Promise((done) => setTimeout(done));
    if (current !== id) throw new Canceled();
  };
  let ready: Engine;
  try {
    ready = await (engine ??= load());
  } catch (e) {
    return scope.postMessage({ unable: (e as Error).message });
  }
  try {
    scope.postMessage({ id, answer: await ready.compile(job, step) });
  } catch (e) {
    if (e instanceof Canceled) return;
    if (e instanceof Unable) return scope.postMessage({ unable: e.message });
    scope.postMessage({ id, answer: { errors: [{ file: `tikz/${job.name}.tex`, line: null, message: 'latex failed without an error in its log' }], inputs: [], incomplete: true } });
  }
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
