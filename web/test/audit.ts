export const AUDIT = `(() => {
  const ids = new WeakMap();
  let next = 0;
  const id = (e) => ids.get(e) ?? (ids.set(e, ++next), next);
  const elements = () => {
    const all = [...document.body.querySelectorAll('*')];
    const inside = (host) => {
      for (const e of host.shadowRoot.querySelectorAll('*')) {
        all.push(e);
        if (e.shadowRoot) inside(e);
      }
    };
    for (const v of document.querySelectorAll('tycho-viewer')) if (v.shadowRoot) inside(v);
    return all.filter((e) => !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(e.tagName));
  };
  const sig = (e) => {
    let text = '';
    for (const n of e.childNodes) if (n.nodeType === 3) text += n.nodeValue;
    return { own: text + '|' + e.hidden + '|' + e.getAttribute('style'), kids: [...e.children].map(id).join(',') };
  };
  const parent = (e) => e.parentElement ?? e.getRootNode().host ?? null;
  const name = (e) => {
    const parts = [];
    for (let x = e; x && parts.length < 4; x = parent(x)) {
      const label = x.getAttribute('aria-label');
      parts.unshift(x.tagName.toLowerCase() + (x.classList.length ? '.' + [...x.classList].join('.') : '') + (label ? '[' + label + ']' : ''));
    }
    const text = (e.textContent ?? '').trim().slice(0, 24);
    return parts.join(' > ') + (text ? ' "' + text + '"' : '');
  };
  let before = null;
  return {
    snap() {
      before = new Map();
      for (const e of elements()) {
        const r = e.getBoundingClientRect();
        before.set(id(e), { e, sig: sig(e), box: [r.left, r.top, r.width, r.height] });
      }
    },
    diff() {
      const changed = new Set();
      const moved = new Map();
      for (const e of elements()) {
        const b = before.get(id(e));
        const now = b === undefined ? null : sig(e);
        if (now === null || b.sig.own !== now.own) {
          changed.add(e);
          continue;
        }
        if (b.sig.kids !== now.kids) continue;
        const r = e.getBoundingClientRect();
        const d = [r.left - b.box[0], r.top - b.box[1], r.width - b.box[2], r.height - b.box[3]];
        if (d.some((x) => Math.abs(x) > 0.5)) moved.set(e, d);
      }
      const under = (e, set) => {
        for (let x = e; x; x = parent(x)) if (set.has(x)) return true;
        return false;
      };
      const out = [];
      for (const [e, d] of moved) {
        if (under(e, changed)) continue;
        const p = parent(e);
        if (p && moved.has(p) && !under(p, changed)) continue;
        out.push({ element: name(e), dx: +d[0].toFixed(1), dy: +d[1].toFixed(1), dw: +d[2].toFixed(1), dh: +d[3].toFixed(1) });
      }
      return out;
    },
  };
})()`;
