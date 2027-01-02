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
window.MathJax = {
  loader: {
    paths: { mathjax: new URL('vendor/mathjax', theme).href, fonts: new URL('vendor/mathjax', theme).href },
    ...(files ? { require: load } : {}),
    load: (window.beesonTex?.packages ?? []).map((name) => `[tex]/${name}`),
    failed: async () => {
      const { config, loader, _ } = window.MathJax;
      const { packages } = _.components.package.Package;
      const names = config.loader.load;
      const results = await Promise.allSettled(names.map((name) => packages.get(name).promise));
      const missing = names.filter((name, i) => results[i].status === 'rejected');
      for (const name of missing) packages.get(name).hasFailed = true;
      for (const { reason } of results) if (reason) console.warn(reason.message);
      config.tex.packages = config.tex.packages.filter((name) => !missing.includes(`[tex]/${name}`));
      loader.defaultReady();
    },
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
