// A page that computes what it shows, for the tests of the event `tycho-input`. Nine circles of radii 0.2 to 1 are colored by their radius,
// and the page draws a rosette for the circle that the shared input `r` selects. At each event of `r` the page computes the rosette of the
// new radius and gives it to the viewer with updateArrays. The page loads the runtime from the file tycho.js beside it.
export const INPUT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100vw; height: 100vh; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const RADII = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const SAMPLES = 181;
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'A family and the orbit of one member',
  frames: { a: {} },
  trajectory_sets: {
    family: {
      frame: 'a', trajectories: RADII.length, offsets: 'family/offsets', positions: 'family/positions',
      channels: { time: { array: 'family/time' } }, parameters: { radius: { array: 'family/radius', label: 'radius', unit: 'DU' } },
    },
    orbit: { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } },
  },
  inputs: { r: { kind: 'parameter', parameter: 'radius', default: 0.2, scope: 'shared' } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'family' }, member: { input: 'r' } },
      layers: [
        { kind: 'trajectories', sets: { set: 'family' }, members: 'all', color: { colormap: 'viridis', parameter: 'radius' }, highlight: { input: 'r' } },
        { kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' },
      ],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
function family() {
  const n = RADII.length * SAMPLES;
  const positions = new Float64Array(3 * n), time = new Float64Array(n), offsets = new Uint32Array(RADII.length + 1);
  RADII.forEach((radius, k) => {
    offsets[k + 1] = (k + 1) * SAMPLES;
    for (let i = 0; i < SAMPLES; i++) {
      const at = k * SAMPLES + i, th = (2 * Math.PI * i) / (SAMPLES - 1);
      positions[3 * at] = radius * Math.cos(th);
      positions[3 * at + 1] = radius * Math.sin(th);
      time[at] = i;
    }
  });
  return { 'family/offsets': offsets, 'family/positions': { data: positions, shape: [n, 3] }, 'family/time': time, 'family/radius': Float64Array.from(RADII) };
}
// the rosette of a radius, which stands in for an orbit that a page integrates
function orbit(radius) {
  const positions = new Float64Array(3 * SAMPLES), time = new Float64Array(SAMPLES);
  for (let i = 0; i < SAMPLES; i++) {
    const th = (2 * Math.PI * i) / (SAMPLES - 1), rho = radius * (1 + 0.12 * Math.cos(6 * th));
    positions[3 * i] = rho * Math.cos(th);
    positions[3 * i + 1] = rho * Math.sin(th);
    time[i] = i;
  }
  return { 'orbit/offsets': Uint32Array.of(0, SAMPLES), 'orbit/positions': { data: positions, shape: [SAMPLES, 3] }, 'orbit/time': time };
}
// the events of the viewer, each with the count of animation frames at which it fired
const log = [];
let frameNo = 0;
const count = () => { frameNo++; requestAnimationFrame(count); };
requestAnimationFrame(count);
document.addEventListener('tycho-input', (ev) => {
  log.push({ ...ev.detail, frameNo });
  if (ev.detail.id === 'r') void viewer.updateArrays(orbit(ev.detail.value));
});
const frame = () => new Promise((r) => requestAnimationFrame(r));
const bar = () => viewer.shadowRoot.querySelector('.cbar-g');
// the radius of the rosette that the viewer holds
const drawn = () => viewer.geometry.data.array('orbit/positions').data[0] / 1.12;
const ready = (async () => {
  await viewer.loadArrays(scene, { ...family(), ...orbit(0.2) });
  while (bar() === null) await frame();
  await frame();
})();
</script></body></html>`;
