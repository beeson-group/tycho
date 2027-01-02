import type { FigureAnswer, OfferedJob } from '../protocol.ts';
import type { Asked, Told } from '../../tex/worker.ts';
import type { Client } from './client.ts';
import { handheld } from './dom.ts';
import { SCRIPT } from './script.ts';

const WAITS = { load: 120_000, pass: 30_000, cut: 3000, next: 300_000 };
const MOST = 16 * 1024 * 1024;

export function install(client: Client): void {
  let worker: Worker | null = null;
  let loaded = false;
  let phase: keyof typeof WAITS = 'next';
  let current = '';
  let job: OfferedJob | null = null;
  let timer = 0;
  let unanswered = 0;

  const wait = (what: typeof phase) => {
    clearTimeout(timer);
    phase = what;
    timer = window.setTimeout({ load: dropped, pass: late, cut: again, next: stop }[what], WAITS[what]);
  };
  const stop = () => {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    loaded = false;
    unanswered = 0;
    phase = 'next';
  };
  const again = () => {
    stop();
    if (job) ask(job);
  };
  const answer = (out: FigureAnswer | null) => {
    const id = current;
    const post = (answer: FigureAnswer | object | null) => client.transport.post('figures/answer', { token: client.token, id, answer });
    const large = out && JSON.stringify(out).length > MOST;
    const sent = large ? { errors: [{ file: `tikz/${job?.name}.tex`, line: null, message: `tikz/${job?.name}.js would be larger than ${MOST / 1024 / 1024} MB` }], inputs: [], incomplete: true } : out;
    if (id) post(sent).catch(() => out && post({})).catch(() => {});
  };
  const failed = (message: string) => {
    stop();
    answer({ errors: [{ file: null, line: null, message }], inputs: [], incomplete: true });
  };
  const late = () => failed(`latex does not run: it did not end within ${WAITS.pass / 1000} s`);
  const lost = () => failed('latex is not found');
  const dropped = () => (unanswered ? failed('The figure was not compiled, since the connection was lost. Edit the figure to try again.') : lost());
  const hear = ({ data }: MessageEvent<Told>) => {
    if ('unanswered' in data) return void (unanswered = data.unanswered);
    const pass = 'wait' in data && data.wait === 'pass';
    if (!current || data.id !== current) {
      if (pass && phase !== 'cut') wait('cut');
    } else if ('unable' in data) lost();
    else if ('wait' in data) {
      loaded ||= pass;
      wait(data.wait);
    } else {
      wait('next');
      answer(data.answer);
    }
  };
  const start = (): Worker => {
    const made = new Worker(new URL('tex-worker.mjs', SCRIPT || new URL('theme/', document.baseURI)), { type: 'module' });
    made.onmessage = hear;
    made.onerror = lost;
    return made;
  };
  const ask = (job: OfferedJob) => {
    try {
      worker ??= start();
    } catch {
      client.compiles = false;
      return answer(null);
    }
    if (phase !== 'cut') wait(loaded ? 'pass' : 'load');
    worker.postMessage({ id: current, job, page: location.href } satisfies Asked);
  };
  const compile = async (id: string) => {
    const taken = await client.transport.post<OfferedJob>('figures/job', { token: client.token, id }).catch(() => null);
    if (!taken || id !== current) return;
    job = taken;
    ask(taken);
  };

  client.compiles = !client.readOnly && !handheld() && typeof WebAssembly === 'object' && typeof Worker === 'function' && typeof DecompressionStream === 'function';
  client.on('figures', ({ job: offered }) => {
    const id = offered?.client === client.client ? offered.id : '';
    if (id === current) return;
    if (phase !== 'next') worker?.postMessage({ cancel: current } satisfies Asked);
    if (phase === 'pass') wait('cut');
    else if (phase === 'load') wait('next');
    current = id;
    job = null;
    if (id) void compile(id);
  });
}
