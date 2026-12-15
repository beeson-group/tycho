import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const USAGE = `usage: node observer/catalog/scan.mjs [<root of the catalog>] [--release <name>]

  Tells, with isCandidate of the runtime built in web/dist/, whether each member of every branch of a built release, mirrored branches included,
  is a candidate. Names each candidate, and exits with status 1 when there is one.
  The root is observer/_build/catalog by default, and the release is the latest one of its releases.json.`;
const ROWS_PER_TASK = 2000;

const runtime = await import(new URL('../../web/dist/tycho.esm.js', import.meta.url).href);
const fetchOverNetwork = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith('file:')) return fetchOverNetwork(input, init);
  try {
    return new Response(await readFile(new URL(url)));
  } catch {
    return new Response('', { status: 404 });
  }
};

const loaded = new Map();

async function scanRows({ catalog, release }, { path, start, end }) {
  if (!loaded.has(path)) loaded.set(path, runtime.members(path, { catalog, release }));
  const { state, period, massRatio } = await loaded.get(path);
  const rows = [];
  for (let i = start; i < end; i++) if (runtime.isCandidate([state.subarray(6 * i, 6 * i + 6), period[i], massRatio])) rows.push(i);
  return rows;
}

async function main(args) {
  if (args.includes('--help')) {
    console.error(USAGE);
    process.exit(2);
  }
  const at = args.indexOf('--release');
  const release = at === -1 ? undefined : args[at + 1];
  const positional = args.filter((arg, k) => !arg.startsWith('--') && (at === -1 || k !== at + 1));
  const catalog = pathToFileURL(resolve(positional[0] ?? 'observer/_build/catalog') + '/').href;
  const started = performance.now();
  const found = await runtime.manifest({ catalog, release });
  const options = { catalog, release: found.release };
  const tasks = found.branches.flatMap((branch) =>
    Array.from({ length: Math.ceil(branch.count / ROWS_PER_TASK) }, (_, k) => ({
      path: branch.path,
      start: k * ROWS_PER_TASK,
      end: Math.min(branch.count, (k + 1) * ROWS_PER_TASK),
    })),
  );
  const candidates = new Map(found.branches.map((branch) => [branch.path, []]));
  let next = 0;
  const threads = Math.max(1, Math.min(availableParallelism(), tasks.length));
  await Promise.all(
    Array.from(
      { length: threads },
      () =>
        new Promise((done, failed) => {
          const worker = new Worker(new URL(import.meta.url), { workerData: options });
          const give = () => worker.postMessage(next < tasks.length ? tasks[next++] : null);
          worker.on('message', ({ path, rows }) => {
            candidates.get(path).push(...rows);
            give();
          });
          worker.on('error', failed);
          worker.on('exit', (code) => (code === 0 ? done() : failed(new Error(`a worker of the scan exited with status ${code}`))));
          give();
        }),
    ),
  );
  let count = 0;
  for (const [path, rows] of candidates)
    for (const row of rows.sort((a, b) => a - b)) {
      console.log(`${path} row ${row} is a candidate`);
      count++;
    }
  const members = found.branches.reduce((sum, branch) => sum + branch.count, 0);
  const mirrored = found.branches.filter((branch) => branch.mirror).length;
  const seconds = Math.round((performance.now() - started) / 1000);
  console.log(
    `scanned ${members.toLocaleString('en-US')} members of ${found.branches.length} branches of release ${found.release}, ${mirrored} of them mirrored, ` +
      `with ${threads} threads in ${seconds} s: ${count} candidates`,
  );
  process.exitCode = count === 0 ? 0 : 1;
}

if (isMainThread)
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
else
  parentPort.on('message', async (task) => {
    if (task === null) return parentPort.close();
    parentPort.postMessage({ path: task.path, rows: await scanRows(workerData, task) });
  });
