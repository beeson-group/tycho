import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { agentText, logoFile, shortModel } from '../src/session/client/agents.ts';
import { frame, front } from './helpers/apply.mjs';
import { C, clean, show } from './helpers/client.mjs';
import { boxOf, el, select, session, untilDrawn } from './helpers/presence.mjs';

const AGENTS = {
  Ana: { vendor: 'anthropic', model: 'Claude Opus 5.6', harness: 'claude', phase: 'editing' },
  Cal: { vendor: 'openai', model: 'gpt-6.3-astra', harness: 'codex', phase: 'editing' },
  Dee: { vendor: 'anthropic', model: 'claude-opus-5-6', harness: 'cursor', phase: 'reading' },
  Eve: { vendor: 'google', model: 'Gemini 3 Pro', harness: 'antigravity', phase: 'working' },
};
const FULL = 'Claude Opus 5.6 · claude · Owner of Ana · editing';

const shape = (id, x, y, w, h) => `<div class="shape tone-accent" id="${id}" style="width: ${w}px; height: ${h}px; translate: ${x}px ${y}px"><p>${id}</p></div>`;
const onOne = (...html) => ['  <p>First slide</p>', `  <p>First slide</p>\n  ${html.join('\n  ')}`];

const asAgents = (page, agents) => page.evaluate(`(() => {
  const client = ${C};
  const agents = ${JSON.stringify(agents)};
  const told = (list) => list.map((p) => (agents[p.name] ? { ...p, agent: { ...agents[p.name], owner: 'Owner of ' + p.name, ownerColor: p.color } } : p));
  let people = told(client.people);
  Object.defineProperty(client, 'people', { configurable: true, get: () => people, set: (list) => (people = told(list)) });
  client.emit('people');
})()`);

const emulate = (page, scheme) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
const theme = async (page, mode) => {
  await page.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(mode)}`);
  await frame(page);
};
const hover = async (page, x, y) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await frame(page);
};

const LOGO = `(n) => {
  const s = getComputedStyle(n);
  const r = n.getBoundingClientRect();
  const g = n.querySelector('.beeson-agent-glyph');
  return { w: r.width, h: r.height, radius: s.borderRadius, circle: s.backgroundColor, file: getComputedStyle(g).backgroundImage.match(/([\\w-]+)\\.svg/)?.[1], filter: getComputedStyle(g).filter };
}`;
const FLAG = `(() => {
  const f = document.querySelector('.beeson-presence .flag.agent');
  if (!f) return null;
  const box = (n) => { const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const tone = document.createElement('i');
  tone.style.color = 'var(--tone)';
  f.append(tone);
  const color = getComputedStyle(tone).color;
  tone.remove();
  return { ...box(f), text: f.innerText.trim(), label: f.getAttribute('aria-label'), role: f.getAttribute('role'), hidden: !!f.closest('[aria-hidden="true"]'), fill: getComputedStyle(f).backgroundColor, tone: color, logo: (${LOGO})(f.querySelector('.beeson-agent-logo')) };
})()`;

test('the short name of a model leaves out its company, in the form of its label and in the form of its id', () => {
  const names = {
    'Claude Opus 5.6': 'Opus 5.6',
    'claude-opus-5-6': 'Opus 5.6',
    'claude-haiku-4-5-20251001': 'Haiku 4.5',
    'GPT-6.3 Astra': '6.3 Astra',
    'gpt-6.3-astra': '6.3 Astra',
    'gpt-5.5': '5.5',
    'gpt-5.5-codex': '5.5 Codex',
    'Gemini 3 Pro': '3 Pro',
    'gemini-3-pro': '3 Pro',
    'composer-2': 'Composer 2',
    Claude: 'Claude',
    Codex: 'Codex',
    Gemini: 'Gemini',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(names).map((name) => [name, shortModel(name)])), names);
});

test('the logo of an agent is chosen by its harness, and any other harness has the neutral icon', () => {
  const files = ['claude', 'codex', 'cursor', 'antigravity', 'opencode', 'constructor'].map(logoFile);
  assert.deepEqual(files, ['claude-color', 'openai', 'cursor', 'antigravity-color', 'agent', 'agent']);
  for (const file of files) assert.ok(existsSync(`theme/vendor/agent-icons/${file}.svg`), file);
  assert.equal(agentText({ ...AGENTS.Ana, owner: 'Owner of Ana', ownerColor: 0 }), FULL);
});

test('the label of an agent on the slide has its logo in a black circle and the short model name, and the full text on hover and for screen readers', { timeout: 180_000 }, async (t) => {
  const { pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { edits: [onOne(shape('mid', 600, 500, 300, 100), shape('edge', 1700, 700, 200, 100))] });
  await show(ana, 'One');
  await show(ben, 'One');
  await asAgents(ben, AGENTS);
  await select(ana, el(0, '#mid'));
  await untilDrawn(ben, (d) => d.flags.length === 1, 'the label of the agent on the page of Ben');
  for (const mode of ['light', 'dark']) {
    await theme(ben, mode);
    const f = await ben.evaluate(FLAG);
    assert.equal(f.text, 'Opus 5.6');
    assert.equal(f.h, 18);
    assert.equal(f.fill, f.tone, 'the label is filled with the color of the owner');
    assert.deepEqual(f.logo, { w: 14, h: 14, radius: '50%', circle: 'rgb(0, 0, 0)', file: 'claude-color', filter: 'none' }, mode);
    assert.deepEqual([f.role, f.label, f.hidden], ['img', FULL, false]);
  }

  const parts = `[...document.querySelectorAll('.beeson-presence .frame, .beeson-edit-titlebar button, #mid, #edge')].map((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })`;
  const before = await ben.evaluate(parts);
  const short = await ben.evaluate(FLAG);
  await hover(ben, short.x + short.w / 2, short.y + short.h / 2);
  const long = await ben.evaluate(FLAG);
  assert.equal(long.text, FULL, 'the full text is displayed while the pointer is on the label');
  assert.deepEqual([long.x, long.y + long.h], [short.x, short.y + short.h], 'the label keeps its corner');
  assert.deepEqual(await ben.evaluate(parts), before, 'the other parts keep their places');
  await ben.evaluate(`${C}.emit('resolved')`);
  await frame(ben);
  assert.equal((await ben.evaluate(FLAG)).text, FULL, 'the full text is still displayed after the label is drawn again');
  await hover(ben, short.x, short.y + 300);
  assert.equal((await ben.evaluate(FLAG)).text, 'Opus 5.6');
  const mid = await boxOf(ben, el(0, '#mid'));
  await hover(ben, mid.x + mid.w / 2, mid.y + mid.h / 2);
  assert.equal((await ben.evaluate(FLAG)).text, FULL, 'the full text is displayed while the pointer is on the element');
  await hover(ben, short.x, short.y + 300);

  await select(ana, el(0, '#edge'));
  await untilDrawn(ben, (d) => d.flags.length === 1 && d.flags[0].x > short.x + 100, 'the label at the right edge');
  const edge = await ben.evaluate(FLAG);
  await hover(ben, edge.x + 5, edge.y + 5);
  const wide = await ben.evaluate(FLAG);
  const right = await ben.evaluate(`${C}.app.stage.viewport.right`);
  assert.equal(wide.text, FULL);
  assert.ok(wide.x + wide.w <= right + 0.5, `the full text ends at ${wide.x + wide.w}, left of the edge of the canvas at ${right}`);
  clean(ana);
  clean(ben);
});

test('the full text of the label of an agent is displayed whole after a tap on a phone, until the next tap', { timeout: 120_000 }, async (t) => {
  const { pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { edits: [onOne(shape('edge', 1500, 500, 300, 200))], pages: [{}, { width: 390, height: 844, mobile: true }] });
  await show(ana, 'One');
  await show(ben, 'One');
  await asAgents(ben, { Ana: { ...AGENTS.Ana, model: 'Claude Opus 5.6 with a name of forty letters' } });
  await select(ana, el(0, '#edge'));
  await untilDrawn(ben, (d) => d.flags.length === 1, 'the label of the agent on the phone of Ben');
  const tap = async (x, y) => {
    await ben.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await ben.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await frame(ben);
  };
  const short = await ben.evaluate(FLAG);
  await tap(short.x + 8, short.y + 8);
  const long = await ben.evaluate(FLAG);
  const v = await ben.evaluate(`(() => { const v = ${C}.app.stage.viewport; return { left: v.left, right: v.right }; })()`);
  assert.match(long.text, /editing$/);
  assert.ok(long.x >= v.left - 0.5 && long.x + long.w <= v.right + 0.5, `the full text from ${long.x} to ${long.x + long.w} is in the canvas from ${v.left} to ${v.right}`);
  await tap(v.left + 20, short.y + 120);
  assert.doesNotMatch((await ben.evaluate(FLAG)).text, /editing$/);
  clean(ana);
  clean(ben);
});

test('the logo of an agent in the title bar follows the theme of the bar, whatever the theme of the slide', { timeout: 180_000 }, async (t) => {
  const { pages } = await session(t, ['Ana', 'Ben', 'Cal', 'Dee', 'Eve']);
  const ben = pages[1];
  await front(ben);
  await ben.waitFor(`${C}.people.length === 5`);
  await asAgents(ben, AGENTS);
  const bar = `[...document.querySelectorAll('.beeson-session-avatar.agent')].map((b) => ({ ...(${LOGO})(b), dot: getComputedStyle(b.querySelector('.agent-owner-dot')).backgroundColor, title: b.title }))`;
  for (const scheme of ['light', 'dark']) {
    for (const mode of ['light', 'dark']) {
      await emulate(ben, scheme);
      await theme(ben, mode);
      const got = await ben.evaluate(bar);
      const mono = scheme === 'dark' ? 'invert(1)' : 'none';
      const at = `${mode} slide under a ${scheme} system`;
      assert.deepEqual(got.map((b) => [b.file, b.filter]), [['claude-color', 'none'], ['openai', mono], ['cursor', mono], ['antigravity-color', 'none']], at);
      for (const b of got) assert.equal(b.circle, scheme === 'dark' ? 'rgb(35, 35, 37)' : 'rgb(255, 255, 255)', at);
      assert.equal(got[0].dot, got[3].dot, 'the first and the fifth person have one color');
      assert.equal(new Set(got.map((b) => b.dot)).size, 3, 'each dot has the color of its owner');
      assert.equal(got[0].title, FULL);
    }
  }
  for (const page of pages) clean(page);
});

test('the mark of an agent on a thumbnail is its logo in a black circle with a ring in the color of its owner', { timeout: 120_000 }, async (t) => {
  const { pages: [ana, ben, cal] } = await session(t, ['Ana', 'Ben', 'Cal']);
  await asAgents(ben, { Ana: AGENTS.Ana });
  await show(ana, 'Two');
  await show(cal, 'Two');
  await show(ben, 'One');
  await ben.waitFor(`document.querySelectorAll('.beeson-edit-nav .beeson-session-dots i').length === 2`);
  const marks = await ben.evaluate(`[...document.querySelectorAll('.beeson-edit-nav .beeson-session-dots i')].map((n) => ({ agent: n.classList.contains('agent'), label: n.getAttribute('aria-label'), tone: (() => { const probe = document.createElement('i'); probe.style.color = n.style.getPropertyValue('--tone'); document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; })(), ring: getComputedStyle(n).boxShadow, w: n.getBoundingClientRect().width, logo: n.querySelector('.beeson-agent-logo') && (${LOGO})(n.querySelector('.beeson-agent-logo')) }))`);
  const [person, agent] = [marks.find((m) => !m.agent), marks.find((m) => m.agent)];
  assert.deepEqual([person.w, person.logo, person.ring], [16, null, `${person.tone} 0px 0px 0px 1.5px`], 'a person has a circle of the same size');
  assert.deepEqual(agent.logo, { w: 16, h: 16, radius: '50%', circle: 'rgb(0, 0, 0)', file: 'claude-color', filter: 'none' });
  assert.equal(agent.ring, `${agent.tone} 0px 0px 0px 1.5px`);
  for (const page of [ana, ben, cal]) clean(page);
});
