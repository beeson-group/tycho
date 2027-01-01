import type { FigureAnswer, OfferedJob } from '../protocol.ts';
import type { Asked, Told } from '../../tex/worker.ts';
import type { Client } from './client.ts';
import { handheld } from './dom.ts';
import { SCRIPT } from './script.ts';

const WAITS = { load: 120_000, pass: 30_000 };
const MOST = 16 * 1024 * 1024;

export function install(client: Client): void {
  let worker: Worker | null = null;
  let busy = false;
  let current = '';
  let name = '';
  let timer = 0;

  const wait = (then: () => void, ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(then, ms);
  };
  const stop = () => {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    busy = false;
  };
  const answer = (out: FigureAnswer | null) => {
    const id = current;
    const post = (answer: FigureAnswer | object | null) => client.transport.post('figures/answer', { token: client.token, id, answer });
    const large = out && JSON.stringify(out).length > MOST;
    const sent = large ? { errors: [{ file: `tikz/${name}.tex`, line: null, message: `tikz/${name}.js would be larger than ${MOST / 1024 / 1024} MB` }], inputs: [], incomplete: true } : out;
    if (id) post(sent).catch(() => out && post({})).catch(() => {});
  };
  const unable = () => {
    client.compiles = false;
    stop();
    answer(null);
  };
  const late = () => {
    stop();
    answer({ errors: [{ file: null, line: null, message: `latex does not run: it did not end within ${WAITS.pass / 1000} s` }], inputs: [], incomplete: true });
  };
  const hear = ({ data }: MessageEvent<Told>) => {
    if (data.id !== current) return;
    if ('unable' in data) unable();
    else if ('wait' in data) wait(data.wait === 'load' ? unable : late, WAITS[data.wait]);
    else {
      clearTimeout(timer);
      busy = false;
      answer(data.answer);
    }
  };
  const start = (): Worker => {
    const made = new Worker(new URL('tex-worker.mjs', SCRIPT || new URL('theme/', document.baseURI)), { type: 'module' });
    made.onmessage = hear;
    made.onerror = unable;
    return made;
  };
  const compile = async (id: string) => {
    const job = await client.transport.post<OfferedJob>('figures/job', { token: client.token, id }).catch(() => null);
    if (!job || id !== current) return;
    name = job.name;
    try {
      worker ??= start();
    } catch {
      return unable();
    }
    busy = true;
    wait(unable, WAITS.load);
    worker.postMessage({ id, job, page: location.href } satisfies Asked);
  };

  client.compiles = !client.readOnly && !handheld() && typeof WebAssembly === 'object' && typeof Worker === 'function' && typeof DecompressionStream === 'function';
  client.on('figures', ({ job, compiling }) => {
    const id = job?.client === client.client ? job.id : '';
    if (id !== current) {
      if (busy) {
        worker?.postMessage({ cancel: current } satisfies Asked);
        wait(stop, WAITS.pass);
      }
      current = id;
      if (id) void compile(id);
    }
    if (!id && !compiling && !busy) stop();
  });
}
