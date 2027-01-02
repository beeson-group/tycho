{
const files = window.beesonFiles;
const theme = files ? new URL('theme/', document.baseURI).href : document.currentScript.src;
const deck = new URL('.', document.baseURI).href;
const load = (url) => new Promise((done, fail) => {
  const script = document.createElement('script');
  script.src = files[url.startsWith(deck) ? decodeURIComponent(url.slice(deck.length)) : url] ?? url;
  script.onload = done;
  script.onerror = () => fail(new Error(`${url} is not in this single web page`));
  document.head.append(script);
});
let recovered = false;
const failed = async (err) => {
  if (recovered) return;
  recovered = true;
  const mj = window.MathJax;
  const all = mj?._?.components?.package?.Package?.packages;
  const wanted = mj?.config?.loader?.load ?? [];
  const settled = await Promise.allSettled(wanted.map((name) => all?.get(name)?.promise));
  const bad = new Set();
  const seen = new Set();
  settled.forEach((result, i) => {
    if (result.status !== 'rejected') return;
    const name = wanted[i];
    const pkg = all?.get(name);
    if (pkg && !pkg.isLoaded) pkg.hasFailed = true;
    bad.add(name);
    const reason = result.reason;
    const message = `MathJax(${reason?.package || name}): ${reason?.message ?? reason}`;
    if (!seen.has(message)) {
      seen.add(message);
      console.warn(message);
    }
  });
  if (!seen.size) console.warn(`MathJax(${err?.package || '?'}): ${err?.message ?? err}`);
  const packages = mj?.config?.tex?.packages;
  if (Array.isArray(packages)) mj.config.tex.packages = packages.filter((p) => !bad.has(`[tex]/${Array.isArray(p) ? p[0] : p}`));
  try {
    if (bad.size) mj?.loader?.defaultReady();
    else mj?.startup?.promiseResolve?.();
  } catch (e) {
    console.warn(e);
    mj?.startup?.promiseResolve?.();
  }
};
window.MathJax = {
  loader: {
    paths: { mathjax: new URL('vendor/mathjax', theme).href, fonts: new URL('vendor/mathjax', theme).href },
    ...(files ? { require: load } : {}),
    load: (window.beesonTex?.packages ?? []).map((name) => `[tex]/${name}`),
    failed,
  },
  tex: {
    inlineMath: [['\\(', '\\)']],
    displayMath: [['\\[', '\\]']],
    packages: { '[+]': window.beesonTex?.packages ?? [] },
    macros: { ensuremath: ['#1', 1], xspace: '', bm: ['\\boldsymbol{#1}', 1], ...(window.beesonTex?.macros ?? window.beesonMacros) },
    environments: { ...window.beesonTex?.environments },
  },
  output: {
    font: 'mathjax-tex',
    fontPath: new URL('vendor/mathjax/mathjax-tex-font', theme).href,
    linebreaks: { inline: false },
  },
  options: {
    ignoreHtmlClass: 'mathjax_ignore|label|aria-status',
    menuOptions: { settings: { enrich: false, speech: false, braille: false } },
  },
  svg: {
    fontCache: 'global',
  },
  startup: {
    typeset: /print-pdf/.test(location.search),
  },
};
}
