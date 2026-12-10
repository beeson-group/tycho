const options = new URL(self.location.href).searchParams;
const SPAN = [-883656000, 1988107200];
const step = Number(options.get('step') ?? 30);
const cancelled = new Set();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gate = options.has('gate') ? new Promise((resolve) => (new BroadcastChannel(options.get('gate')).onmessage = resolve)) : null;

async function reference(array) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', array.buffer));
  return { sha256: [...digest].map((b) => b.toString(16).padStart(2, '0')).join(''), dtype: 'float64', shape: array.length === 2 ? [2] : [2, 6] };
}

async function trajectory(request) {
  const time = new Float64Array([request.epoch, request.epoch + request.duration]);
  const state = new Float64Array([384400, 0, 0, 0, 1.02, 0, 0, 384400, 0, -1.02, 0, 0]);
  const samples = { time: await reference(time), state: await reference(state) };
  const object = {
    kind: 'trajectory',
    recipe: {
      model: 'ephemeris/1',
      kernels: options.get('kernels'),
      frame: 'ECLIPJ2000',
      center: request.pair.primary,
      bodies: [10, request.pair.primary],
      epoch: request.epoch,
      state: Array.from(state.slice(0, 6)),
      duration: request.duration,
    },
    samples,
    source: { name: 'fake propagator', version: '0', from: request.id },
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
