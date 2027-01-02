import { redrawQr } from './qr.ts';

const NAMES = ['logo', 'lockup'];

function urlOf(file: string): string | null {
  try {
    return file.trim() ? new URL(file, document.baseURI).href.replace(/["\\]/g, encodeURIComponent) : null;
  } catch {
    return null;
  }
}

export function mountLogos(): void {
  const reveal = document.querySelector<HTMLElement>('.reveal');
  if (!reveal) return;
  const shown = new Map<string, string | null>();
  const put = (name: string, image: string | null) => {
    if (image === null) reveal.style.removeProperty(`--${name}`);
    else reveal.style.setProperty(`--${name}`, image);
    if (name === 'logo') {
      reveal.classList.toggle('own-logo', document.body.hasAttribute('data-logo'));
      redrawQr(document);
    }
    document.dispatchEvent(new Event('beeson:logos'));
  };
  const sync = () => {
    for (const name of NAMES) {
      const file = document.body.classList.contains(`no-${name}`) ? '' : document.body.getAttribute(`data-${name}`);
      if (file === (shown.get(name) ?? null)) continue;
      shown.set(name, file);
      const url = file === null ? null : urlOf(file);
      put(name, file === null ? null : url ? `url("${url}")` : 'none');
      if (!url) continue;
      const image = new Image();
      image.addEventListener('error', () => shown.get(name) === file && put(name, 'none'));
      image.src = url;
    }
  };
  sync();
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class', ...NAMES.map((name) => `data-${name}`)] });
}
