const PASSED = /^(autoSlide|backgroundTransition|controls|history|pdfPageHeightOffset|postMessageEvents|progress|scrollActivationWidth|transition)=[\w.-]+$/;

export function withoutOptions<T>(start: () => T): T {
  const shown = location.href;
  const plain = new URL(shown);
  const search = plain.search.replace(/[a-z0-9]+=[\w.%-]*/gi, (option) => (PASSED.test(option) ? option : `${option.split('=')[0]}&`));
  if (search === plain.search) return start();
  plain.search = search;
  history.replaceState(history.state, '', plain.href);
  try {
    return start();
  } finally {
    history.replaceState(history.state, '', shown);
  }
}
