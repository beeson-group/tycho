import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { callIn, front, waitIn } from './apply.mjs';
import { C, HISTORY_KEY, TALK } from './client.mjs';
import { click, press } from './editor.mjs';
import { startEdit, stopEdit, talkFolder } from './session.mjs';

export const MIN = 60_000;
export const QUICK = { TYCHO_TALK_HISTORY: JSON.stringify({ quiet: 2000 }) };
export const HELD = { TYCHO_TALK_HISTORY: JSON.stringify({ quiet: 3_600_000, longest: 3_600_000 }) };

export const PANE = '.beeson-session-history';
export const SHOWN = `!!document.querySelector('.panel.history:not([hidden]) ${PANE}')`;
export const VIEW = '.beeson-session-compare:not([hidden])';
export const OPEN = `!!document.querySelector('${VIEW}')`;
export const GO = `document.querySelector('${PANE} button.go')`;
export const MESSAGE = `document.querySelector('${PANE} input.message')`;
export const FRAMES = `[...document.querySelectorAll('${VIEW} iframe')].map((f) => f.contentDocument)`;
export const OLD = `${FRAMES}[0]?.querySelector('section.present')`;
export const FRAMED = (n) => `(${FRAMES}[${n}]?.querySelectorAll('.beeson-changed-frame').length ?? 0)`;
export const LIST = `[...document.querySelectorAll('${PANE} .timeline > *')].map((el) => el.matches('h3') ? '# ' + el.textContent : el.matches('.empty') ? el.textContent : (el.matches('.fold') ? '> ' : el.matches('.version') ? '- ' : '') + el.querySelector('.what').textContent)`;
export const row = (id) => `document.querySelector('${PANE} [data-key="version:${id}"]')`;
export const named = (text) => [`${PANE} .point.marked .what`, text];
export const action = (label) => [`${VIEW} .actions button`, label];
export const timeIn = (page, t) => page.evaluate(`new Date(${t}).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })`);
export const versionsOf = (page) => page.evaluate(`${C}.transport.get('history', { token: ${C}.token }).then((a) => a.versions)`);
export const nameNow = (page, name) => callIn(page, `function (name) { return ${C}.transport.post('history/current/name', { token: ${C}.token, name }); }`, name);

const WITH_TEXT = '[...document.querySelectorAll(selector)].find((e) => e.textContent === text && e.getClientRects().length)';

const AIM = (element) => `function (selector, text) {
  const target = ${element};
  if (!target) return null;
  target.scrollIntoView({ block: 'nearest' });
  const aim = (window.__aim = new AbortController());
  const only = (ev) => {
    if (ev.type === 'pointerdown') aim.missed = !target.contains(ev.target);
    if (aim.missed) ev.stopImmediatePropagation(), ev.preventDefault();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) window.addEventListener(type, only, { capture: true, signal: aim.signal });
  const r = target.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}`;

export async function tapOn(page, target) {
  const [element, texts] = Array.isArray(target) ? [WITH_TEXT, target] : [target, []];
  do await click(page, await waitIn(page, AIM(element), texts));
  while (await page.evaluate('window.__aim?.abort(), window.__aim?.missed === true'));
}

export async function openPane(page) {
  await front(page);
  await press(page, HISTORY_KEY);
  await page.waitFor(`${SHOWN} && !${LIST}.includes('Loading versions…')`);
}

export async function openPoint(page, target) {
  await tapOn(page, target);
  await page.waitFor(`${FRAMES}.length === 2 && ${FRAMES}.every((d) => d?.querySelector('section.present'))`, 30_000);
}

export async function closePoint(page) {
  await press(page, 'Escape');
  await page.waitFor(`!${OPEN}`);
}

const AFTER = TALK.indexOf('First slide') + 'First slide'.length;

export function craft(versions) {
  const lines = [JSON.stringify({ kind: 'base', time: versions[0].time - MIN, text: TALK })];
  let added = 0;
  versions.forEach((v, i) => {
    const id = v.id ?? `v${i}`;
    if (v.start) lines.push(JSON.stringify({ kind: 'version', id, time: v.time, authors: [], slides: [], patches: [], marks: [], start: true }));
    else {
      added++;
      lines.push(JSON.stringify({ kind: 'version', id, time: v.time, authors: ['pa'], slides: [1], patches: [{ start: AFTER, end: AFTER, text: 'x' }], marks: [{ start: AFTER, end: AFTER + 1, author: 'pa' }] }));
    }
    if (v.name) lines.push(JSON.stringify({ kind: 'name', id, name: v.name }));
  });
  return { jsonl: `${lines.join('\n')}\n`, text: TALK.slice(0, AFTER) + 'x'.repeat(added) + TALK.slice(AFTER) };
}

export async function crafted(t, { jsonl, text }, env = {}) {
  const folder = talkFolder(t, text);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
  mkdirSync(join(folder.talk, '.session'));
  writeFileSync(join(folder.talk, '.session', 'history.jsonl'), jsonl);
  const file = join(folder.talk, 'index.html');
  const server = { ...folder, file, read: () => readFileSync(file, 'utf8') };
  server.edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, ...env } });
  t.after(async () => {
    await stopEdit(server.edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  return server;
}

export const recordToasts = (page) => page.evaluate(`(() => {
  window.__toasts = [];
  new MutationObserver((records) => {
    for (const r of records) {
      if (!r.target.matches?.('.beeson-session-toast')) continue;
      for (const n of r.addedNodes) if (n.localName === 'span') window.__toasts.push(n.textContent + '|' + r.target.getAttribute('role'));
    }
  }).observe(document.body, { childList: true, subtree: true });
  return true;
})()`);

export const SLOW_PAGE = `{
  const held = new Map();
  window.holdAnswer = (part) => {
    let release;
    const wait = new Promise((done) => (release = done));
    held.set(part, { wait, release });
    return true;
  };
  window.releaseAnswer = (part) => {
    held.get(part).release();
    return held.delete(part);
  };
  const fetched = window.fetch;
  window.fetch = async function (input, init) {
    const answer = await fetched.call(this, input, init);
    const url = input instanceof Request ? input.url : String(input);
    await Promise.all([...held].filter(([part]) => url.includes(part)).map(([, { wait }]) => wait));
    return answer;
  };
  window.requestIdleCallback = (fn) => setTimeout(fn, 300);
}`;

export const WATCH_PLACES = `(() => {
  const places = (window.__places = new Map());
  const look = () => {
    if (window.__places !== places) return;
    for (const row of document.querySelectorAll('${PANE} .timeline [data-key]')) {
      if (!row.getClientRects().length) continue;
      const tops = places.get(row.dataset.key) ?? [];
      const top = Math.round(row.getBoundingClientRect().top);
      if (tops.at(-1) !== top) places.set(row.dataset.key, [...tops, top]);
    }
    requestAnimationFrame(look);
  };
  look();
  return true;
})()`;

export const MOVED = `[...window.__places].filter(([, tops]) => tops.length > 1).map(([key, tops]) => key.split(':')[0] + ' from ' + tops.join(' to '))`;
