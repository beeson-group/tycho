import { mountFigures } from './tikz.ts';
import { get } from './switcher.ts';
import { whenLoaded } from './viewers.ts';

async function formulasReady(ready?: () => Promise<unknown>): Promise<void> {
  if (ready) {
    await ready().catch(() => undefined);
    return;
  }
  const math = () => window.MathJax?.startup?.promise;
  for (let last; last !== math(); ) await (last = math())?.catch(() => undefined);
  await window.MathJax?.whenReady?.(() => undefined);
}

const picture = (src: string) => Object.assign(new Image(), { src }).decode();

const pictures = (style: CSSStyleDeclaration) => [...style.backgroundImage.matchAll(/url\("(.*?)"\)/g)].map(([, src]) => picture(src));

function firstFrame(video: HTMLVideoElement): Promise<unknown> {
  if (video.poster) return picture(video.poster);
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA || video.networkState !== HTMLMediaElement.NETWORK_LOADING) return Promise.resolve();
  return Promise.race(['loadeddata', 'suspend', 'error'].map((type) => new Promise((done) => video.addEventListener(type, done, { once: true, capture: true }))));
}

export async function slideFinished(slide: HTMLElement, backdrops: { ready: Promise<void> }[], mathReady?: () => Promise<unknown>): Promise<void> {
  const within = <T extends HTMLElement>(selector: string) =>
    [slide, ...document.querySelectorAll('.reveal .backgrounds .present')].flatMap((root) => [...root.querySelectorAll<T>(selector)]).filter((el) => el.getClientRects().length);
  await Promise.allSettled([
    formulasReady(mathReady),
    mountFigures(slide, get()),
    ...backdrops.map((b) => b.ready),
    ...within<HTMLImageElement>('img').map((img) => img.decode()),
    ...within<HTMLVideoElement>('video').map(firstFrame),
    ...within('tycho-viewer').map(whenLoaded),
    ...[getComputedStyle(slide, '::before'), getComputedStyle(slide, '::after'), ...within('[style*="url("]').map((el) => getComputedStyle(el))].flatMap(pictures),
  ]);
  slide.getBoundingClientRect();
  await document.fonts.ready;
}
