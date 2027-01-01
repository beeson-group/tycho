const OVER = 2;
const FIRST = 'canvas { display: inline-block; } video::-webkit-media-controls { display: none !important; }';
const ENDED = '* { animation-delay: -999s !important; }';
const EMPTY = 'data:,';
const UNDRAWN = 'iframe, object, embed';
const FITS: Record<string, string> = { contain: 'contain', 'scale-down': 'contain', cover: 'cover', fill: '100% 100%' };

const dataOf = (blob: Blob): Promise<string> => new Promise((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(reader.result as string);
  reader.onerror = () => fail(reader.error);
  reader.readAsDataURL(blob);
});

const files = new Map<string, Promise<string>>();
function fileOf(url: string): Promise<string> {
  let file = files.get(url);
  if (!file) {
    file = fetch(url).then((answer) => {
      if (answer.ok) return answer.blob().then(dataOf);
      files.delete(url);
      return EMPTY;
    });
    file.catch(() => files.delete(url));
    files.set(url, file);
  }
  return file;
}

const URLS = /url\("((?!data:|#)[^"]+)"\)/g;
type Inlined = { text: string; images: string[] };
async function inlined(text: string): Promise<Inlined> {
  const urls = [...new Set([...text.matchAll(URLS)].map((m) => m[1]))];
  const data = new Map(await Promise.all(urls.map(async (u) => [u, await fileOf(new URL(u, document.baseURI).href)] as const)));
  return { text: text.replace(URLS, (_, u: string) => `url("${data.get(u)}")`), images: [...data.values()].filter((file) => file.startsWith('data:image/')) };
}

const PSEUDO = /::?[\w-]+(\([^()]*\))?/g;
function isUsed(page: Document, selector: string): boolean {
  try {
    return !!page.querySelector(selector.replace(PSEUDO, ''));
  } catch {
    return true;
  }
}

const escaped = (text: string): string => encodeURIComponent(text.replace(/&/g, '&amp;').replace(/</g, '&lt;'));

type Rules = { text: string; selector?: string; inlined?: Promise<Inlined> };
type Read = { asked: Map<string, boolean>; parts: Rules[] };
const read = new WeakMap<CSSStyleSheet, Read>();
function partsOf(sheet: CSSStyleSheet): Rules[] {
  const had = read.get(sheet);
  if (had && [...had.asked].every(([query, was]) => matchMedia(query).matches === was)) return had.parts;
  const asked = new Map<string, boolean>();
  const holds = (query: string): boolean => {
    const is = !query || matchMedia(query).matches;
    asked.set(query, is);
    return is;
  };
  const textsOf = (rules: CSSRuleList): { text: string; selector?: string }[] => [...rules].flatMap((rule) => {
    if (rule instanceof CSSMediaRule) return holds(rule.conditionText) ? textsOf(rule.cssRules) : [];
    const text = rule.cssText;
    return [text.search(URLS) < 0 ? { text } : { text, selector: rule instanceof CSSStyleRule ? rule.selectorText : '*' }];
  });
  const parts: Rules[] = [];
  let plain: string[] = [];
  const close = () => {
    parts.push({ text: escaped(plain.join('\n')) });
    plain = [];
  };
  for (const rule of holds(sheet.media.mediaText) ? textsOf(sheet.cssRules) : []) {
    if (!rule.selector) plain.push(rule.text);
    else {
      close();
      parts.push(rule);
    }
  }
  close();
  read.set(sheet, { asked, parts });
  return parts;
}

async function rulesOf(sheet: CSSStyleSheet, page: Document): Promise<Inlined> {
  const used = partsOf(sheet).filter(({ selector }) => !selector || isUsed(page, selector));
  const made = await Promise.all(used.map((part) => {
    if (!part.selector) return { text: part.text, images: [] };
    part.inlined ??= inlined(part.text).then(({ text, images }) => ({ text: escaped(text), images }));
    part.inlined.catch(() => delete part.inlined);
    return part.inlined;
  }));
  return { text: made.map(({ text }) => text).join('%0A'), images: made.flatMap(({ images }) => images) };
}

function penOf(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas.getContext('2d')!;
}

type Box = { width: number; height: number };
function boxesOf(wrap: HTMLElement, root: ShadowRoot): Map<Element, Box> {
  const shown = [...wrap.querySelectorAll<HTMLElement>('img, video')];
  if (!shown.length) return new Map();
  const host = document.createElement('div');
  host.style.cssText = 'position: fixed; visibility: hidden';
  const inside = host.attachShadow({ mode: 'open' });
  inside.adoptedStyleSheets = root.adoptedStyleSheets;
  document.body.append(host);
  inside.append(wrap);
  const boxes = new Map(shown.map((el) => [el, { width: el.offsetWidth, height: el.offsetHeight }]));
  root.append(wrap);
  host.remove();
  return boxes;
}

type Loaded = { data: string; width: number; height: number; density: number };
async function loaded(url: string, box: Box, scale: number): Promise<Loaded> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} is missing`);
  const blob = await answer.blob();
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const most = Math.max(1, scale * Math.max(box.width, (box.height * width) / height));
  if (width <= most || blob.type === 'image/svg+xml') return { data: await dataOf(blob), width, height, density: 1 };
  const small = await createImageBitmap(blob, { resizeWidth: Math.round(most), resizeHeight: Math.max(1, Math.round((most * height) / width)), resizeQuality: 'high' });
  const pen = penOf(small.width, small.height);
  pen.drawImage(small, 0, 0);
  small.close();
  return { data: await dataOf(await blobOf(pen.canvas, blob.type === 'image/jpeg' ? blob.type : 'image/png')), width, height, density: pen.canvas.width / width };
}

const blobOf = (canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> =>
  new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('the image is not written'))), type, 0.95));

const inPixels = (length: string): number => (length.endsWith('px') ? parseFloat(length) : 0);

function bitmap(page: Document, data: string, style: string): HTMLImageElement {
  const image = page.createElement('img');
  image.setAttribute('decoding', 'sync');
  image.src = data;
  image.style.cssText = `all: unset; display: block; ${style}`;
  return image;
}

async function selfContained(page: Document, wrap: HTMLElement, boxes: Map<Element, Box>, scale: number): Promise<{ copy: HTMLElement; images: Set<string> }> {
  const copy = page.importNode(wrap, true);
  const images = new Set<string>();
  const other = wrap.dataset.theme === 'light' ? '.for-dark' : '.for-light';
  const own = (el: Element) => !el.closest(other);
  copy.querySelectorAll('script, template, aside.notes').forEach((el) => (el.textContent = ''));
  copy.querySelectorAll('source').forEach((el) => el.remove());
  const videos = [...wrap.querySelectorAll('video')];
  const jobs: Promise<unknown>[] = [...copy.querySelectorAll('img')].map(async (img, i) => {
    const from = wrap.querySelectorAll('img')[i];
    for (const name of ['srcset', 'sizes', 'loading']) img.removeAttribute(name);
    img.setAttribute('decoding', 'sync');
    const src = from.currentSrc || from.src;
    if (!src || !own(img)) img.removeAttribute('src');
    else if (!src.startsWith('data:')) {
      const { data, density } = await loaded(src, boxes.get(from)!, scale);
      img.removeAttribute('src');
      img.setAttribute('srcset', `${data} ${density}x`);
    }
  });
  copy.querySelectorAll('video').forEach((video, i) => {
    const poster = videos[i].poster;
    for (const name of ['src', 'poster']) video.removeAttribute(name);
    if (!poster || !own(video)) return;
    const { objectFit, objectPosition } = getComputedStyle(videos[i]);
    jobs.push(loaded(poster, boxes.get(videos[i])!, scale).then(({ data, width, height }) => {
      video.style.background = `url("${data}") ${objectPosition} / ${FITS[objectFit] ?? `${width}px ${height}px`} no-repeat`;
      video.style.aspectRatio = `${width} / ${height}`;
      images.add(data);
    }));
  });
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement | SVGElement>('[style*="url("]')]) {
    if (own(el)) jobs.push(inlined(el.style.cssText).then((style) => {
      el.setAttribute('style', style.text);
      for (const data of style.images) images.add(data);
    }));
  }
  for (const el of copy.querySelectorAll('image')) {
    const href = el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '';
    if (href && !href.startsWith('data:') && own(el)) jobs.push(fileOf(new URL(href, document.baseURI).href).then((data) => el.setAttribute('href', data)));
  }
  await Promise.all(jobs);
  return { copy, images };
}

async function released(url: string, use: (image: HTMLImageElement) => void): Promise<void> {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  document.body.append(frame);
  try {
    const image = frame.contentDocument!.createElement('img');
    image.src = url;
    await image.decode();
    use(image);
  } finally {
    frame.remove();
  }
}

export async function picturesOf(wrap: HTMLElement, widths: number[]): Promise<HTMLImageElement[] | null> {
  const root = wrap.getRootNode() as ShadowRoot;
  if (location.protocol === 'file:' || root.querySelector('link') || wrap.querySelector(UNDRAWN)) return null;
  const slides = wrap.querySelector<HTMLElement>('.slides')!;
  const deck = { width: parseFloat(slides.style.width), height: parseFloat(slides.style.height) };
  const ratio = devicePixelRatio || 1;
  const page = document.implementation.createHTMLDocument();
  const { copy, images } = await selfContained(page, wrap, boxesOf(wrap, root), (OVER * ratio * Math.max(...widths)) / deck.width);
  const drawn = [...wrap.querySelectorAll('canvas')];
  const canvases = [...copy.querySelectorAll('canvas')];
  const stage = copy.querySelector<HTMLElement>('.slides')!;
  if (wrap.dataset.theme) page.documentElement.dataset.theme = wrap.dataset.theme;
  page.body.append(copy);
  const sheets = await Promise.all(root.adoptedStyleSheets.map((sheet) => rulesOf(sheet, page)));
  const rules = sheets.map(({ text }) => text).join('%0A');
  const first = new Set([...sheets.flatMap((sheet) => sheet.images), ...images]);
  page.body.prepend(...[...first].map((data) => bitmap(page, data, 'position: absolute; width: 1px; height: 1px')));
  const pictures: HTMLImageElement[] = [];
  for (const width of widths) {
    await whenAtRest();
    const scale = width / deck.width;
    const height = deck.height * scale;
    drawn.forEach((from, i) => {
      if (!from.width || !from.height) return;
      const w = (inPixels(from.style.width) || from.offsetWidth || from.width) * scale * ratio;
      const h = (inPixels(from.style.height) || from.offsetHeight || from.height) * scale * ratio;
      const smaller = w < from.width && h < from.height;
      const pen = smaller ? penOf(w, h) : null;
      if (pen) pen.imageSmoothingQuality = 'low';
      pen?.drawImage(from, 0, 0, pen.canvas.width, pen.canvas.height);
      canvases[i].replaceChildren(bitmap(page, (pen?.canvas ?? from).toDataURL(), `width: 100%; height: 100%; image-rendering: ${smaller ? 'pixelated' : 'auto'}`));
    });
    stage.style.transform = `scale(${scale})`;
    const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(innerWidth, Math.ceil(width))}" height="${Math.max(innerHeight, Math.ceil(height))}"><style>${FIRST}`;
    const tail = `${ENDED}</style><foreignObject width="${width}" height="${height}">${new XMLSerializer().serializeToString(page.documentElement)}</foreignObject></svg>`;
    const pen = penOf(width * ratio, height * ratio);
    await released(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(head)}${rules}${encodeURIComponent(tail)}`, (image) => {
      pen.drawImage(image, 0, 0, width, height, 0, 0, pen.canvas.width, pen.canvas.height);
    });
    const url = URL.createObjectURL(await blobOf(pen.canvas));
    const picture = new Image();
    picture.className = 'beeson-picture';
    picture.alt = '';
    picture.decoding = 'sync';
    picture.src = url;
    await picture.decode().finally(() => URL.revokeObjectURL(url));
    pictures.push(picture);
  }
  return pictures;
}

const REST = 600;
const PLAYING = 'html.beeson-previewing, .beeson-edit-show, .beeson-edit-presenter[open]';
let acted = -REST;
let held = false;

export function watchActions(): void {
  const act = (ev: Event) => {
    if (ev instanceof PointerEvent) held = ev.buttons > 0 && ev.type !== 'pointercancel';
    if (ev.type !== 'pointermove' || held) acted = performance.now();
  };
  for (const type of ['scroll', 'wheel', 'keydown', 'input', 'dragover', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    addEventListener(type, act, { capture: true, passive: true });
  }
}

const moving = (): boolean => document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));

export function whenAtRest(): Promise<void> {
  return new Promise((done) => {
    const idle = () => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(look);
      else setTimeout(look, 16);
    };
    const look = () => {
      const left = acted + REST - performance.now();
      if (left <= 0 && !held && !document.querySelector(PLAYING) && !moving()) done();
      else setTimeout(idle, Math.max(left, REST / 4));
    };
    idle();
  });
}
