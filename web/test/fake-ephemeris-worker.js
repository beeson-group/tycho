const options = new URL(self.location.href).searchParams;
const SPAN = [-883656000, 1988107200];
const step = Number(options.get('step') ?? 30);
const cancelled = new Set();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gate = options.has('gate') ? new Promise((resolve) => (new BroadcastChannel(options.get('gate')).onmessage = resolve)) : null;

const SAMPLES = 241;
const RADIUS = 326400;
const MONTH = 27.32 * 86400;

async function reference(array, shape) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', array.buffer));
  return { sha256: [...digest].map((b) => b.toString(16).padStart(2, '0')).join(''), dtype: 'float64', shape };
}

async function trajectory(request) {
  const [first, last] = [request.epoch, request.epoch + request.duration].sort((a, b) => a - b);
  const time = Float64Array.from({ length: SAMPLES }, (_, k) => first + ((last - first) * k) / (SAMPLES - 1));
  const state = new Float64Array(6 * SAMPLES);
  time.forEach((t, k) => {
    const angle = (2 * Math.PI * (t - request.epoch)) / MONTH;
    const rate = (2 * Math.PI) / MONTH;
    state.set([RADIUS * Math.cos(angle), RADIUS * Math.sin(angle), 0.1 * RADIUS * Math.sin(2 * angle)], 6 * k);
    state.set([-RADIUS * rate * Math.sin(angle), RADIUS * rate * Math.cos(angle), 0.2 * RADIUS * rate * Math.cos(2 * angle)], 6 * k + 3);
  });
  const at = request.duration > 0 ? 0 : SAMPLES - 1;
  const samples = { time: await reference(time, [SAMPLES]), state: await reference(state, [SAMPLES, 6]) };
  const object = {
    kind: 'trajectory',
    recipe: {
      model: 'ephemeris/1',
      kernels: options.get('kernels'),
      frame: 'ECLIPJ2000',
      center: request.pair.primary,
      bodies: [...new Set([10, request.pair.primary])].sort((a, b) => a - b),
      epoch: request.epoch,
      state: Array.from(state.slice(6 * at, 6 * at + 6)),
      duration: request.duration,
    },
    samples,
    source: { name: 'fake ephemeris worker', version: '0', from: options.get('from') },
  };
  const text = JSON.stringify({ format: 'tycho-objects', version: '1.0', objects: [object] });
  return { text, arrays: { [samples.time.sha256]: time.buffer, [samples.state.sha256]: state.buffer } };
}

async function propagate(request) {
  for (const stage of ['kernels', 'propagation'])
    for (const done of [0, 0.25, 0.5, 0.75, 1]) {
      if (cancelled.has(request.id)) return;
      if (options.has('hold') && stage === 'propagation' && done === 0.5) {
        self.postMessage({ type: 'progress', id: request.id, stage, done: Number(options.get('hold')) });
        return;
      }
      self.postMessage({ type: 'progress', id: request.id, stage, done });
      await pause(step);
    }
  if (cancelled.has(request.id)) return;
  if (options.has('fail')) return self.postMessage({ type: 'error', id: request.id, message: options.get('fail') });
  await gate;
  const made = await trajectory(request);
  self.postMessage({ type: 'trajectory', id: request.id, object: made.text, arrays: made.arrays }, Object.values(made.arrays));
  if (options.has('late')) self.postMessage({ type: 'progress', id: request.id, stage: 'propagation', done: Number(options.get('late')) });
}

self.addEventListener('message', ({ data }) => {
  if (data.type === 'cancel') cancelled.add(data.id);
  else if (data.type === 'propagate') propagate(data);
});

self.postMessage({
  type: 'ready',
  model: 'ephemeris/1',
  kernels: options.get('kernels'),
  version: '0',
  span: options.has('span') ? JSON.parse(options.get('span')) : SPAN,
});
