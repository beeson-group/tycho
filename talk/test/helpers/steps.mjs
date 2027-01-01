import assert from 'node:assert/strict';
import { click, frames, modClick } from './editor.mjs';

export const js = (v) => JSON.stringify(v).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const SIDE = '.beeson-edit-side';
const MENUS = `[...document.querySelectorAll('.beeson-edit-menu')]`;
const LABEL = `i.querySelector('.label').textContent`;

export const ROW = (text) => `((rows, name) => rows.find((r) => name(r) === ${js(text)}) ?? rows.find((r) => name(r).startsWith(${js(text)}) || r.getAttribute('aria-label')?.startsWith(${js(text)})))([...document.querySelectorAll('${SIDE} .row')], (r) => r.title || r.querySelector('.text').textContent)`;

export const stepRows = (page) =>
  page.evaluate(`[...document.querySelectorAll('${SIDE} .row')].map((r) => ({
    step: r.closest('.step').querySelector('.handle').textContent,
    kind: r.getAttribute('aria-label')?.split(': ')[0],
    text: r.title || r.querySelector('.text').textContent,
    mark: r.querySelector('.more:not(.quiet)')?.title ?? null,
    selected: r.classList.contains('selected'),
  }))`);

export const rowAt = (page, text, { x = 0.3, y = 0.5 } = {}) =>
  page.evaluate(`(() => {
    const row = ${ROW(text)};
    row.scrollIntoView({ block: 'nearest' });
    const r = row.getBoundingClientRect();
    return { x: r.left + r.width * ${x}, y: r.top + r.height * ${y} };
  })()`);

export const clickRow = async (page, text, options = {}) => (options.modifiers === 'Mod' ? modClick : click)(page, await rowAt(page, text), options);

export const menuLabels = (page) => page.evaluate(`[...(${MENUS}.at(-1)?.querySelectorAll('.item') ?? [])].map((i) => (i.getAttribute('aria-checked') === 'true' ? '✓ ' : '') + ${LABEL})`);

export async function rowMenu(page, text) {
  await clickRow(page, text, { button: 'right' });
  await page.waitFor(`!!${MENUS}[0]`);
  return menuLabels(page);
}

export async function pickStep(page, text, ...labels) {
  await rowMenu(page, text);
  for (const [depth, label] of labels.entries()) {
    const item = `[...(${MENUS}[${depth}]?.querySelectorAll('.item') ?? [])].find((i) => ${LABEL} === ${js(label)})`;
    await page.waitFor(`!!${item}`);
    const at = await page.evaluate(`(() => { const i = ${item}; const r = i.getBoundingClientRect(); return i.getAttribute('aria-disabled') === 'true' ? null : { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    assert.ok(at, `${label} is enabled in the menu of ${text}`);
    await click(page, at);
  }
  await page.evaluate('window.BeesonEditor.status()');
  await frames(page);
}
