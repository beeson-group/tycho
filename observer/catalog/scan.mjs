import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const USAGE = `usage: node observer/catalog/scan.mjs [<root of the catalog>] [--release <name>]

  Checks every member of every branch of a built release, mirrored branches included, with the runtime built in web/dist/:
  that it is not a candidate and that its stored stability index agrees with its monodromy matrix. Names each failure,
  and exits with status 1 when there is one.
  The root is observer/_build/catalog by default, and the release is the latest one of its releases.json.`;
const ROWS_PER_TASK = 2000;
const STABILITY_TOLERANCE = 0.005;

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

function norm(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i];
  return Math.sqrt(sum);
}

function apart(a, b) {
  let sum = 0;
  for (let i = 0; i < 6; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function complexSqrt(re, im) {
  const r = Math.hypot(re, im);
  const a = Math.sqrt(Math.max(0, (r + re) / 2));
  const b = Math.sqrt(Math.max(0, (r - re) / 2));
  return [a, im < 0 ? -b : b];
}

function projectedStabilityIndex(state, period, massRatio) {
  const { states } = runtime.propagate(state, massRatio, period, { rtol: 1e-13, atol: 1e-13 });
  const count = states.length / 6;
  let best = 0;
  let bestDist = -1;
  for (let j = 0; j < count; j++) {
    const x = states[6 * j];
    const y = states[6 * j + 1];
    const z = states[6 * j + 2];
    const s = y * y + z * z;
    const r1 = Math.sqrt((x + massRatio) * (x + massRatio) + s);
    const r2 = Math.sqrt((x - 1 + massRatio) * (x - 1 + massRatio) + s);
    const d = Math.min(r1, r2);
    if (d > bestDist) {
      bestDist = d;
      best = j;
    }
  }
  const point = states.subarray(6 * best, 6 * best + 6);
  const { matrix } = runtime.monodromy([point, period, massRatio]);
  const flow = new Float64Array(6);
  runtime.derivative(point, massRatio, flow);
  const gradient = Float64Array.of(flow[3] - 2 * point[4], flow[4] + 2 * point[3], flow[5], -point[3], -point[4], -point[5]);
  const eNorm = norm(flow);
  const e = flow.map((v) => v / eNorm);
  let dot = 0;
  for (let i = 0; i < 6; i++) dot += gradient[i] * e[i];
  const hRaw = gradient.map((v, i) => v - dot * e[i]);
  const hNorm = norm(hRaw);
  const h = hRaw.map((v) => v / hNorm);
  const me = new Float64Array(6);
  const mh = new Float64Array(6);
  for (let i = 0; i < 6; i++) {
    let se = 0;
    let sh = 0;
    for (let k = 0; k < 6; k++) {
      se += matrix[6 * i + k] * e[k];
      sh += matrix[6 * i + k] * h[k];
    }
    me[i] = se;
    mh[i] = sh;
  }
  const projected = new Float64Array(36);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) projected[6 * i + j] = matrix[6 * i + j] - me[i] * e[j] - mh[i] * h[j];
  }
  let total = 0;
  let squared = 0;
  for (let i = 0; i < 6; i++) {
    total += projected[7 * i];
    for (let k = 0; k < 6; k++) squared += projected[6 * i + k] * projected[6 * k + i];
  }
  const product = (total * total - squared) / 2 - 2;
  const [rRe, rIm] = complexSqrt(total * total - 4 * product, 0);
  const sign = total >= 0 ? 1 : -1;
  const largeRe = (total + sign * rRe) / 2;
  const largeIm = (sign * rIm) / 2;
  const lMod2 = largeRe * largeRe + largeIm * largeIm;
  const smallRe = lMod2 > 0 ? (product * largeRe) / lMod2 : 0;
  const smallIm = lMod2 > 0 ? (-product * largeIm) / lMod2 : 0;
  let largest = 1;
  for (const [re, im] of [
    [largeRe / 2, largeIm / 2],
    [smallRe / 2, smallIm / 2],
  ]) {
    const [dRe, dIm] = complexSqrt(re * re - im * im - 1, 2 * re * im);
    const size = Math.hypot(re + dRe, im + dIm);
    largest = Math.max(largest, size, 1 / size);
  }
  return (largest + 1 / largest) / 2;
}

function disagrees(computed, stored) {
  return !Number.isFinite(computed) || Math.abs(computed - stored) > STABILITY_TOLERANCE * Math.max(Math.abs(stored), Math.abs(computed));
}

const loaded = new Map();

async function scanRows({ catalog, release }, { path, start, end }) {
  if (!loaded.has(path)) loaded.set(path, runtime.members(path, { catalog, release }));
  const { state, period, stability, massRatio } = await loaded.get(path);
  const rows = [];
  const mismatches = [];
  for (let i = start; i < end; i++) {
    const s = state.subarray(6 * i, 6 * i + 6);
    const orbit = [s, period[i], massRatio];
    let matrix;
    let candidate = false;
    try {
      const result = runtime.monodromy(orbit);
      matrix = result.matrix;
      const closure = apart(result.state, s);
      if (!(closure <= runtime.CLOSURE_TOLERANCE * norm(matrix))) candidate = true;
      else if (closure > 1e-7) candidate = runtime.isCandidate(orbit);
    } catch {
      candidate = true;
    }
    if (candidate) {
      rows.push(i);
      continue;
    }
    const stored = stability[i];
    const computed = runtime.stabilityIndex(matrix);
    if (disagrees(computed, stored)) {
      const projected = projectedStabilityIndex(s, period[i], massRatio);
      if (disagrees(projected, stored)) mismatches.push({ row: i, stored, computed: projected });
    }
  }
  return { rows, mismatches };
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
  const mismatches = new Map(found.branches.map((branch) => [branch.path, []]));
  let next = 0;
  const threads = Math.max(1, Math.min(availableParallelism(), tasks.length));
  await Promise.all(
    Array.from(
      { length: threads },
      () =>
        new Promise((done, failed) => {
          const worker = new Worker(new URL(import.meta.url), { workerData: options });
          const give = () => worker.postMessage(next < tasks.length ? tasks[next++] : null);
          worker.on('message', ({ path, rows, mismatches: foundMismatches }) => {
            candidates.get(path).push(...rows);
            mismatches.get(path).push(...foundMismatches);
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
  let mismatchCount = 0;
  for (const [path, list] of mismatches)
    for (const { row, stored, computed } of list.sort((a, b) => a.row - b.row)) {
      console.log(`${path} row ${row} has stability ${stored} instead of ${computed}`);
      mismatchCount++;
    }
  const members = found.branches.reduce((sum, branch) => sum + branch.count, 0);
  const mirrored = found.branches.filter((branch) => branch.mirror).length;
  const seconds = Math.round((performance.now() - started) / 1000);
  console.log(
    `scanned ${members.toLocaleString('en-US')} members of ${found.branches.length} branches of release ${found.release}, ${mirrored} of them mirrored, ` +
      `with ${threads} threads in ${seconds} s: ${count} candidates, ${mismatchCount} stability mismatches`,
  );
  process.exitCode = count === 0 && mismatchCount === 0 ? 0 : 1;
}

if (isMainThread)
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
else
  parentPort.on('message', async (task) => {
    if (task === null) return parentPort.close();
    const { rows, mismatches } = await scanRows(workerData, task);
    parentPort.postMessage({ path: task.path, rows, mismatches });
  });
