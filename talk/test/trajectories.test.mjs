import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import {
  FILL,
  bodiesOf,
  colormapAt,
  fitView,
  parse,
  select,
  trajectoriesOf,
} from '../src/trajectories.ts';

const text = readFileSync(new URL('../src/backdrops/broucke-sample.js', import.meta.url), 'utf8');
const sample = parse(JSON.parse(text.slice(text.indexOf('(') + 1, text.lastIndexOf(')'))));
const keys = (fileTrajectories) => {
  const all = sample.families;
  assert.ok(fileTrajectories.every((r, i) => i === 0 || all.indexOf(r) > all.indexOf(fileTrajectories[i - 1])), 'a selection is not in the order of the file');
  return [...fileTrajectories].sort((a, b) => a.family - b.family || a.e - b.e).map((r) => `${r.family} ${r.frame} ${r.e}`);
};

test('the sample is parsed into the members of families 7 and 11 in four frames, with a clock t and their bodies', () => {
  assert.equal(sample.families.length, 60);
  assert.deepEqual([...new Set(sample.families.map((r) => r.family))], [7, 11]);
  assert.deepEqual([...new Set(sample.families.map((r) => r.branch))], ['periapsis', 'apoapsis']);
  assert.deepEqual([...new Set(sample.families.map((r) => r.frame))], ['pulsating', 'inertial', 'inertial-m2', 'rotating']);
  const count = (spec) => select(sample.families, spec).length;
  assert.deepEqual(['family=7,branch=periapsis', 'family=7,branch=apoapsis,frame=rotating', 'family=7,branch=apoapsis,frame=inertial-m2', 'family=11'].map(count), [24, 10, 10, 16]);
  for (const r of sample.families) {
    assert.equal(r.points.length, r.t.length);
    assert.equal(r.theta, undefined);
  }
  assert.equal(sample.bodies.length, 35);
});

test('a malformed file is rejected with the reason', () => {
  assert.throws(() => parse([]), /"families"/);
  assert.throws(() => parse({ families: [{ points: [[0, 0]] }] }), /trajectory 0 .* two \[x, y\] pairs/);
  assert.throws(
    () =>
      parse({
        families: [
          {
            points: [
              [0, 0],
              [1, 'a'],
            ],
          },
        ],
      }),
    /trajectory 0/,
  );
  assert.throws(
    () =>
      parse({
        families: [
          {
            points: [
              [0, 0],
              [1, 1],
            ],
            theta: [0],
          },
        ],
      }),
    /"theta" of its trajectory 0/,
  );
  assert.deepEqual(
    parse({
      families: [
        {
          points: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
    }).bodies,
    [],
  );
});

test('records are selected by equal values, alternatives, bounds, and groups', () => {
  const all = sample.families;
  assert.equal(select(all, undefined).length, 60);
  assert.equal(select(all, ' ').length, 60);
  assert.deepEqual(keys(select(all, 'family=7, frame=pulsating')), [
    '7 pulsating 0',
    '7 pulsating 0.07',
    '7 pulsating 0.145',
    '7 pulsating 0.215',
    '7 pulsating 0.285',
    '7 pulsating 0.355',
    '7 pulsating 0.43',
    '7 pulsating 0.5',
  ]);
  assert.equal(select(all, 'family=7|11,frame=inertial').length, 16);
  assert.deepEqual(keys(select(all, 'frame=pulsating,e>0.2,e<=0.453')), [
    '7 pulsating 0.215',
    '7 pulsating 0.285',
    '7 pulsating 0.355',
    '7 pulsating 0.43',
    '11 pulsating 0.26',
    '11 pulsating 0.325',
    '11 pulsating 0.39',
    '11 pulsating 0.453',
  ]);
  assert.deepEqual(keys(select(all, 'family=7,frame=pulsating,e<0.1; family=11,frame=pulsating,e>=0.45')), [
    '7 pulsating 0',
    '7 pulsating 0.07',
    '11 pulsating 0.453',
  ]);
  assert.deepEqual(keys(select(all, 'branch=apoapsis,frame=rotating,e>0.85')), ['7 rotating 0.8825', '7 rotating 0.93', '7 rotating 0.975']);
  assert.equal(select(all, 'family=8').length, 0);
  assert.equal(select(all, 'branch>1').length, 0);
  assert.throws(() => select(all, 'family'), /"family" is not a term/);
  assert.throws(() => select(all, 'e<small'), /"small" in "e<small" is not a number/);
});

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const css = readFileSync(new URL('../theme/beeson.css', import.meta.url), 'utf8');
const token = (mode, name) => {
  const blocks = [css.slice(css.indexOf(`html[data-theme="${mode}"] {`)), css.slice(css.indexOf('\n:root {'))].map((text) => text.split('}')[0]);
  const value = new RegExp(`--${name}:\\s*([^;]+);`, 'i').exec(blocks.join('\n'))[1];
  return value.startsWith('var(--') ? token(mode, value.slice(6, -1)) : value;
};

const oklab = (h) => {
  const [r, g, b] = rgb(h).map(linear);
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const distance = (a, b) => 100 * Math.hypot(...oklab(a).map((v, i) => v - oklab(b)[i]));

const MATPLOTLIB = {
  viridis: { 0: '#440154', 0.25: '#3b528b', 0.29: '#365d8d', 0.5: '#21918c', 0.57: '#1fa188', 0.85: '#9bd93c', 1: '#fde725' },
  plasma: { 0: '#0d0887', 0.25: '#7e03a8', 0.35: '#a11b9b', 0.5: '#cc4778', 0.62: '#e56a5d', 0.85: '#feba2c', 1: '#f0f921' },
  Blues_r: { 0: '#08306b', 0.17: '#115ca5', 0.25: '#2171b5', 0.393: '#4896c8', 0.5: '#6caed6', 0.683: '#b0d2e7', 1: '#f7fbff' },
  magma: { 0: '#000004', 0.18: '#331067', 0.25: '#51127c', 0.5: '#b73779', 0.62: '#e44f64', 0.85: '#feb77e', 0.88: '#fec68a', 1: '#fcfdbf' },
};

test('a colormap is displayed within 1 of matplotlib in OKLab distance times 100', () => {
  for (const [name, colors] of Object.entries(MATPLOTLIB)) {
    for (const [x, color] of Object.entries(colors)) {
      const d = distance(colormapAt(name, +x), color);
      assert.ok(d < 1, `${name} at ${x} is ${colormapAt(name, +x)}, at ${d.toFixed(2)} from ${color}`);
    }
  }
  assert.equal(colormapAt('viridis', -1), '#440154');
  assert.equal(colormapAt('viridis', 2), '#fde725');
});

function measure(trajectories, box, view) {
  const scale = box.height / 2 / view.half;
  let held = 0,
    x0 = Infinity,
    x1 = -Infinity;
  for (const s of trajectories) {
    const p = s.pts,
      n = p.length / 2;
    for (let i = 1; i < n; i++) {
      const x = (p[2 * i] + p[2 * i - 2]) / 2,
        y = (p[2 * i + 1] + p[2 * i - 1]) / 2;
      if (Math.abs(x - view.cx) * scale <= box.width / 2 && Math.abs(y - view.cy) * scale <= box.height / 2)
        held += 1 / (n - 1);
    }
    for (let i = 0; i < n; i++) {
      const x = box.left + (p[2 * i] - view.cx) * scale + box.width / 2;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
    }
  }
  return { held: held / trajectories.length, x0, x1 };
}

test('a fitted window contains the fill of tubes, and keeps the trajectories clear of an inner side', () => {
  const slide = { width: 1920, height: 1080 };
  const trajectories = trajectoriesOf(sample, select(sample.families, 'frame=pulsating'));
  const plate = { left: 0, top: 0, width: 1920, height: 1080 };
  const full = measure(trajectories, plate, fitView(trajectories, plate, slide));
  assert.ok(Math.abs(full.held - FILL) < 0.01, `held ${full.held}`);

  const section = { left: 1040, top: 0, width: 880, height: 1080 };
  const right = measure(trajectories, section, fitView(trajectories, section, slide));
  assert.ok(right.x0 >= section.left + 40 - 1e-6, `x0 ${right.x0}`);
  assert.ok(right.held >= FILL - 1e-9, `held ${right.held}`);

  assert.equal(fitView([], plate, slide), null);
});

test('the bodies are displayed only when every chosen member puts them at the same positions', () => {
  const at = (spec) => bodiesOf(sample, select(sample.families, spec)).map((d) => `${d.x} ${d.mass}`);
  assert.deepEqual(at('family=7,frame=pulsating'), ['-0.0122 0.987845', '0.9878 0.012155']);
  assert.deepEqual(at('family=11,frame=pulsating'), ['-0.5 0.5', '0.5 0.5']);
  assert.deepEqual(at('frame=pulsating'), []);
  assert.deepEqual(at('frame=inertial'), []);
  assert.deepEqual(at('family=7,frame=inertial-m2'), []);
  assert.deepEqual(at('family=7,branch=apoapsis,frame=rotating,e=0.5575'), ['-0.0188 0.987845', '1.5284 0.012155']);
  assert.deepEqual(at('family=7,branch=apoapsis,frame=rotating'), []);
  const file = (bodies) => ({ families: [], bodies });
  const fileTrajectories = [{ points: [], family: 1 }, { points: [], family: 2 }];
  const near = file([{ family: 1, mu: 0.5, m1: [-0.5, 0], m2: [0.5, 0] }, { family: 2, mu: 0.5, m1: [-0.50005, 0], m2: [0.5, 0.00005] }]);
  assert.deepEqual(bodiesOf(near, fileTrajectories).map((d) => `${d.x} ${d.y} ${d.mass}`), ['-0.5 0 0.5', '0.5 0 0.5']);
  const far = file([{ family: 1, m1: [-0.5, 0] }, { family: 2, m1: [-0.5002, 0] }]);
  assert.deepEqual(bodiesOf(far, fileTrajectories), []);
  assert.deepEqual(bodiesOf(file([{ family: 1, m1: [-0.5, 0] }]), fileTrajectories), []);
  assert.deepEqual(bodiesOf(file([{ m1: [-0.5, 0] }]), fileTrajectories).map((d) => d.x), [-0.5]);
  assert.deepEqual(bodiesOf(file([]), fileTrajectories), []);
});

test('a backdrop of a missing or malformed file is left empty after one warning', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/trajectories.html', 'still'));
  await page.waitFor(deckSettled);
  const seen = await page.evaluate(`({
    warnings: window.warnings,
    counts: Beeson.backdrops.map((b) => b.trajectories.length),
  })`);
  assert.deepEqual(
    seen.counts.map((n) => n > 0),
    [true, false, false, false, false, false, true, true, true],
  );
  const reasons = [
    /missing\.js is not displayed, since it was not found/,
    /trajectories-malformed\.js is not displayed, since it does not have a list "families"/,
    /broucke-sample\.json is not displayed, since a JSON file cannot be read in a deck opened from the disk/,
    /data-trajectories-select="family=99" does not match/,
    /data-trajectories-colormap="inferno" is not used, since "inferno" is not viridis, plasma, magma, or Blues_r\. The trajectories are colored from the palette/,
    /data-trajectories-shade="e" is ignored, since data-trajectories-colormap is given/,
  ];
  assert.equal(seen.warnings.length, reasons.length, seen.warnings.join('\n'));
  for (const reason of reasons) assert.equal(seen.warnings.filter((w) => reason.test(w)).length, 1, `${reason}`);
  const thrown = page.errors.filter((e) => !/Failed to load resource/.test(e));
  assert.deepEqual(thrown, []);

  const painted = await page.evaluate(`(() => {
    const { base } = Beeson.backdrops[0];
    return base.getContext('2d').getImageData(0, 0, base.width, base.height).data.some(Boolean);
  })()`);
  assert.ok(painted);
});

