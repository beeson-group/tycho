import { frames, press } from './editor.mjs';

const SELECTED = `window.BeesonEditor.selection().map((e) => e.matches('.backdrop') ? 'Backdrop' : e.matches('.qr') ? 'QR Code' : (e.querySelector('figcaption') ?? e).textContent.replace(/\\s+/g, ' ').trim())`;
const AGAIN = `(() => { const [el] = window.BeesonEditor.selection(); const again = window.__walked.has(el); window.__walked.add(el); return again; })()`;

export const selectedLayers = (page) => page.evaluate(SELECTED);

export async function layers(page) {
  const kept = await page.evaluate(`(window.__kept = window.BeesonEditor.selection()[0], window.__walked = new Set(), !!window.__kept)`);
  for (let i = 0; i < 4 && (await page.evaluate('window.BeesonEditor.selection().length')); i++) await press(page, 'Escape');
  const names = [];
  for (;;) {
    await press(page, 'Shift+Tab');
    if (await page.evaluate(AGAIN)) break;
    names.push(...(await selectedLayers(page)));
  }
  for (let i = 0; kept && i < names.length && !(await page.evaluate('window.BeesonEditor.selection()[0] === window.__kept')); i++) await press(page, 'Shift+Tab');
  if (!kept) await press(page, 'Escape');
  await frames(page);
  return names;
}

export async function pickLayer(page, name) {
  const count = (await layers(page)).length;
  for (let i = 0; i < count; i++) {
    const [now] = await selectedLayers(page);
    if (now?.startsWith(name)) break;
    await press(page, 'Tab');
  }
  await frames(page);
  const now = await selectedLayers(page);
  if (now.length !== 1 || !now[0].startsWith(name)) throw new Error(`Tab does not select ${name}, but ${now}`);
}
