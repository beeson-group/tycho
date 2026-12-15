{
  const files = new Map([...document.querySelectorAll('script[type="application/octet-stream"][data-path]')].map((s) => [new URL(s.dataset.path, document.baseURI).href, s]));
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), document.baseURI).href;
    const file = files.get(url);
    if (file === undefined) throw new TypeError(`${url} is not saved in this page, and a saved page fetches nothing`);
    return new Response(tycho.decodeEmbedded(file.textContent));
  };
}
