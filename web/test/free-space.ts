export const FREE_SPACE_GRID_PX = 4;
export const FREE_SPACE_BAND_PX = 48;
export const FREE_SPACE_ROW_PX = 96;

export const FREE_SPACE = `(() => {
  const STEP = ${FREE_SPACE_GRID_PX}, BAND = ${FREE_SPACE_BAND_PX}, ROW = ${FREE_SPACE_ROW_PX};
  const FILLED = new Set(['canvas', 'svg', 'img', 'video', 'picture', 'input', 'select', 'button', 'textarea', 'progress', 'meter', 'iframe']);
  const CONTROL = new Set(['input', 'select', 'button', 'textarea', 'summary']);
  const ROLES = new Set(['slider', 'button', 'checkbox', 'switch', 'tab', 'radio', 'menuitem', 'option', 'combobox', 'spinbutton', 'link']);
  const up = (el) => el.parentElement ?? el.getRootNode()?.host ?? null;
  const ancestors = function* (el) { for (let e = el; e; e = up(e)) yield e; };
  const deepest = (x, y) => {
    let el = document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const beneath = (x, y) => {
    const stack = [...document.elementsFromPoint(x, y)];
    for (let n = 0; n < stack.length; n++) if (stack[n].shadowRoot) stack.push(...stack[n].shadowRoot.elementsFromPoint(x, y).filter((e) => !stack.includes(e)));
    return stack.some((e) => FILLED.has(e.localName));
  };
  const onGlyphs = (el, x, y) => {
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return true;
    }
    return false;
  };
  const describe = (el) => {
    if (!el) return 'nothing';
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
    return el.localName + id + cls;
  };
  const cols = Math.floor((innerWidth - 1) / STEP) + 1, rows = Math.floor((innerHeight - 1) / STEP) + 1;
  const empty = new Uint8Array(cols * rows), control = new Uint8Array(cols * rows), hit = new Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = Math.min(i * STEP + STEP / 2, innerWidth - 1), y = Math.min(j * STEP + STEP / 2, innerHeight - 1);
    const el = deepest(x, y), k = j * cols + i;
    hit[k] = el;
    const chain = el ? [...ancestors(el)] : [];
    if (chain.some((e) => CONTROL.has(e.localName) || ROLES.has(e.getAttribute?.('role')) || e.querySelector?.(':scope > [role=slider]'))) control[k] = 1;
    if (chain.some((e) => (e.getAttribute?.('data-gap') ?? '').trim())) continue;
    if (!el || el === document.documentElement || el === document.body) { empty[k] = 1; continue; }
    if (chain.some((e) => FILLED.has(e.localName)) || control[k] || onGlyphs(el, x, y) || beneath(x, y)) continue;
    empty[k] = 1;
  }
  const found = [];
  const seen = new Uint8Array(cols * rows);
  for (let start = 0; start < empty.length; start++) {
    if (!empty[start] || seen[start]) continue;
    const cells = [start];
    seen[start] = 1;
    for (let n = 0; n < cells.length; n++) {
      const k = cells[n], i = k % cols, j = (k - i) / cols;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, b = j + dj, m = b * cols + a;
        if (a < 0 || b < 0 || a >= cols || b >= rows || seen[m] || !empty[m]) continue;
        seen[m] = 1;
        cells.push(m);
      }
    }
    const byContainer = new Map();
    for (const k of cells) {
      const el = hit[k] ?? document.documentElement;
      if (!byContainer.has(el)) byContainer.set(el, []);
      byContainer.get(el).push(k);
    }
    for (const [el, ks] of byContainer) {
      const box = el.getBoundingClientRect();
      const i0 = Math.max(0, Math.ceil((Math.max(box.left, 0) - STEP / 2) / STEP)), i1 = Math.min(cols - 1, Math.floor((Math.min(box.right, innerWidth) - 1 - STEP / 2) / STEP));
      if (box.width < BAND) continue;
      const mine = new Set(ks);
      let run = 0, top = -1;
      for (let j = 0; j <= rows; j++) {
        let spans = j < rows && i1 >= i0;
        for (let i = i0; spans && i <= i1; i++) spans = mine.has(j * cols + i);
        if (spans) { if (run === 0) top = j; run++; continue; }
        if (run * STEP >= BAND) found.push({ kind: 'band', in: describe(el), x: i0 * STEP, y: top * STEP, width: (i1 - i0 + 1) * STEP, height: run * STEP });
        run = 0;
      }
    }
  }
  for (let j = 0; j < rows; j++) {
    let i = 0;
    while (i < cols) {
      if (!empty[j * cols + i]) { i++; continue; }
      const a = i;
      while (i < cols && empty[j * cols + i]) i++;
      const width = (i - a) * STEP;
      if (width < ROW) continue;
      const left = a > 0 && control[j * cols + a - 1], right = i < cols && control[j * cols + i];
      if (!left || !right) continue;
      const l = hit[j * cols + a - 1], r = hit[j * cols + i];
      const shared = [...ancestors(l)].find((e) => [...ancestors(r)].includes(e));
      const lb = l.getBoundingClientRect(), rb = r.getBoundingClientRect();
      const j0 = Math.max(0, Math.ceil((Math.max(lb.top, rb.top) - STEP / 2) / STEP)), j1 = Math.min(rows - 1, Math.floor((Math.min(lb.bottom, rb.bottom) - 1 - STEP / 2) / STEP));
      let open = j1 >= j0;
      for (let jj = j0; open && jj <= j1; jj++) for (let ii = a; open && ii < i; ii++) open = empty[jj * cols + ii] === 1;
      if (!open || j !== j0) continue;
      found.push({ kind: 'row', in: describe(shared) + ' between ' + describe(l) + ' and ' + describe(r) + ' over ' + describe(hit[j * cols + a]), x: a * STEP, y: j0 * STEP, width, height: (j1 - j0 + 1) * STEP });
    }
  }
  return found.map((f) => f.kind + ' ' + f.width + ' by ' + f.height + ' px at ' + f.x + ', ' + f.y + ' in ' + f.in);
})()`;
