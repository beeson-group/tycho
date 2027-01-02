import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_FOLDER, ENGINE_WORKER } from '../../src/layout.mjs';

export const INDEX = 'index.0123456789abcdef.gz';
const SVG = "<svg width='10pt' height='10pt' viewBox='0 0 10 10'><path d='M0 0H10V10Z'/></svg>";
export const WORKER = `let current = '';
let engine = null;
onmessage = async ({ data }) => {
  if ('cancel' in data) return void (current === data.cancel && (current = ''));
  const { id, job, page } = data;
  current = id;
  postMessage({ id, wait: 'load' });
  postMessage({ unanswered: 1 });
  engine ??= fetch(new URL(job.engine, page)).then(({ ok }) => (postMessage({ unanswered: 0 }), ok), () => false);
  const loaded = await engine;
  if (current !== id) return;
  if (!loaded) return postMessage({ id, unable: 'the engine is not loaded' });
  postMessage({ id, wait: 'pass' });
  const start = performance.now();
  while (job.source.includes('endless') || (job.source.includes('slow') && performance.now() - start < 1000));
  await new Promise((done) => setTimeout(done));
  if (current === id) postMessage({ id, answer: { light: "${SVG}", dark: "${SVG}", factor: 1, inputs: [] } });
};`;

export const FAKE = { engine: INDEX, files: { [`/engine/${INDEX}`]: 'x', ...workerFiles(WORKER) } };
export function workerFiles(text) {
  return Object.fromEntries([ENGINE_WORKER, `@a1b2c3d4e5f6/${ENGINE_WORKER}`].map((path) => [path, text]));
}
export function withFake(talk, worker = WORKER) {
  mkdirSync(join(talk, ENGINE_FOLDER), { recursive: true });
  writeFileSync(join(talk, ENGINE_FOLDER, INDEX), 'x');
  writeFileSync(join(talk, ENGINE_WORKER), worker);
}
