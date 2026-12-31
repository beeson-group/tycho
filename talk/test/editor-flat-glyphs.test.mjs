import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage } from './helpers/editor.mjs';

let browser;
before(async () => {
  browser = await launch({ timeout: 180000 });
});
after(async () => {
  await browser?.close();
});

const FORMULAS = [
  String.raw`\[ \ddot{\mathbf{r}} = -\frac{\mu}{\lVert\mathbf{r}\rVert^3}\,\mathbf{r} + \sqrt{\frac{a_1^2 + b_2}{\sum_{k=0}^{n} c_k}} \neq \int_0^{2\pi} e^{i\theta}\,\mathrm{d}\theta \]`,
  String.raw`\[ \left[\begin{array}{cc|c} x_{11} & \color{red}{y} & 1 \\ -\tfrac12 & \class{mark}{z^2} & 0 \\ 3 & 4 & 5 \end{array}\right] \Longrightarrow \underbrace{\overline{AB}}_{\text{a label}} \]`,
];
const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="60" viewBox="-10 -10 120 60">
  <defs>
    <path id="flat-a" d="M.5-6.25H4.75V-5C6.5-4.5 6.5-1 4.75 0H.5ZM1.75-5V-1.25H3.5V-5Z"/>
    <path id="flat-b" d="M0 0C2-6 4-6 6 0S10 6 12 0L12-2Q9 2 6-2T0-2Z"/>
    <use id="flat-c" xlink:href="#flat-a" transform="scale(1.4)"/>
  </defs>
  <g id="flat-page">
    <path d="M0 0H100V40H0Z" fill="none" stroke="#4f9df5" stroke-width="1"/>
    <g fill="#c94fe6"><use x="4.25" y="12" xlink:href="#flat-a"/><use x="12.5" y="12" xlink:href="#flat-b"/><use x="30" y="12" xlink:href="#flat-c"/></g>
    <rect x="2" y="20" width="30" height="16" fill="#f08050"/>
    <g fill="#f2f2ef" transform="translate(10 30)"><use xlink:href="#flat-b"/><use x="14" y="1.5" xlink:href="#flat-a" transform="rotate(20)"/></g>
  </g>
</svg>`;

const COMPARE = `(async () => {
  const slide = Reveal.getCurrentSlide();
  const copies = () => document.querySelectorAll('.beeson-edit-nav .row .pic')[Reveal.getIndices().h].shadowRoot?.querySelectorAll('.flat-test svg[viewBox]:not(svg svg)') ?? [];
  const from = [...slide.querySelectorAll('.flat-test svg[viewBox]:not(svg svg)')];
  const start = performance.now();
  while (copies().length !== from.length && performance.now() - start < 15000) await new Promise((done) => setTimeout(done, 50));
  const drawn = async (svg) => {
    const own = svg.cloneNode(true);
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    const ids = new Set([...svg.querySelectorAll('use')].map((use) => (use.getAttribute('href') ?? use.getAttribute('xlink:href')).slice(1)));
    for (const id of ids) if (!own.querySelector('[id="' + id + '"]')) defs.append(document.getElementById(id).cloneNode(true));
    own.prepend(defs);
    const { width, height } = svg.viewBox.baseVal;
    own.setAttribute('width', 900);
    own.setAttribute('height', Math.round(900 * height / width));
    const image = new Image();
    image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(own));
    await image.decode();
    const canvas = new OffscreenCanvas(900, Math.round(900 * height / width));
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    return pen.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const out = [];
  for (const [i, svg] of from.entries()) {
    const copy = copies()[i];
    const [a, b] = [await drawn(svg), await drawn(copy)];
    let inked = 0, off = 0;
    for (let p = 0; p < a.length; p += 4) {
      if (a[p + 3] > 128) inked += 1;
      if ([0, 1, 2, 3].some((c) => Math.abs(a[p + c] * (c < 3 ? a[p + 3] / 255 : 1) - b[p + c] * (c < 3 ? b[p + 3] / 255 : 1)) > 96)) off += 1;
    }
    out.push({ inked, off, uses: [svg.querySelectorAll('use').length, copy.querySelectorAll('use').length], elements: [svg.querySelectorAll('*').length, copy.querySelectorAll('*').length] });
  }
  return out;
})()`;

test('the glyphs of the formulas and of the TikZ pictures are merged in a thumbnail, and the thumbnail displays the same picture', { timeout: 120000 }, async (t) => {
  const page = await editorPage(browser, { deck: 'test-deck.html', query: 'edit&still', clear: true });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`(async () => {
    const box = document.createElement('div');
    box.className = 'flat-test';
    for (const tex of ${JSON.stringify(FORMULAS)}) box.append(Object.assign(document.createElement('div'), { className: 'math', textContent: tex }));
    box.append(Object.assign(document.createElement('div'), { className: 'tikz', innerHTML: ${JSON.stringify(PICTURE)} }));
    await MathJax.typesetPromise([box]);
    Reveal.getCurrentSlide().append(box);
    return true;
  })()`);
  const pictures = await page.evaluate(COMPARE);
  assert.equal(pictures.length, 3);
  for (const { inked, off, uses, elements } of pictures) {
    assert.ok(inked > 2000, `only ${inked} pixels are drawn`);
    assert.ok(off < inked * 0.002, `${off} of ${inked} pixels differ`);
    assert.ok(elements[1] < elements[0], `the thumbnail has ${elements[1]} elements, and the slide ${elements[0]}`);
    assert.ok(uses[1] <= 1, `${uses[1]} of the ${uses[0]} glyphs are not merged`);
  }
  assert.deepEqual(page.errors, []);
});
