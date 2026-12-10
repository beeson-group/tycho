import { always, extract } from '@antithesishq/bombadil';

export * from './fuzz-spec.mjs';

const page = extract((state) => ({
  error: state.document.querySelector('.error')?.textContent ?? null,
  example: new URLSearchParams(state.window.location.search).has('src'),
}));

const missingExampleInputs = () => page.current.example && page.current.error?.startsWith('cannot fetch the corpus scene: HTTP 404');

export const dev_page_shows_no_error = always(() => page.current.error === null || missingExampleInputs());
