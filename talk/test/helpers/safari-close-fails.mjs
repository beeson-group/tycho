const send = globalThis.fetch;
globalThis.fetch = (url, init) =>
  init?.method === 'DELETE' && /\/session\/[^/]+$/.test(String(url))
    ? send(url, init).then(() => {
        throw new Error('the session of Safari ended with an error');
      })
    : send(url, init);
