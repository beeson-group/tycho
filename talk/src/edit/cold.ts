import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { fileInside, segmentsOf, type Overlays } from './http.ts';

const INLINE_FONT = /latin-modern-roman-(?:400-normal|400-italic|500-normal)\.woff2$/;
const FACE = /@font-face\s*\{[^}]*\}/gi;
const CSS_URL = /url\((["']?)(?![a-z]+:|\/|#)([^"')]+)\1\)/gi;
const inlined = (urls: string[]): string => JSON.stringify(urls).replace(/</g, '\\u003c');
export const coldRun = (late: string[]): string =>
  `<script>{const c=window.__slidesCold=()=>{const t=document.querySelector('script[data-cold]'),s=document.createElement('script');for(const a of t.attributes)if(a.name!=='type'&&a.name!=='data-cold')s.setAttribute(a.name,a.value);Object.defineProperty(s,'src',{value:new URL(t.dataset.cold,document.baseURI).href});s.text=t.text.replaceAll('<\\x01','<');t.replaceWith(s)};c.late=${inlined(late)}.map((u)=>new URL(u,document.baseURI).href);c.done=new Promise((r)=>c.end=r)}</script>`;
export const coldScript = (url: string, text: string, attrs = ''): string => `<script type="text/plain" data-cold="${url}"${attrs}>${text}</script><script>__slidesCold()</script>`;
export const coldTail = (fp: string, warm: string[]): string =>
  `<script>__slidesCold.end();setTimeout(()=>Promise.all(${inlined(warm)}.concat(window.__slidesDefer?.rest??[]).map((u)=>fetch(u).then((r)=>r.ok?r.arrayBuffer():Promise.reject()))).then(()=>{document.cookie='slides_tv=${fp}; Path='+location.pathname.replace(/[^/]*$/,'')+'; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')},()=>{}),0)</script>`;

type Piece = { text: string; urls: string[]; faces?: string };
const pieces = new Map<string, Promise<Piece | null>>();

export const warmTheme = (cookie: string | undefined): string | null => /(?:^|;\s*)slides_tv=([0-9a-f]+)/.exec(cookie ?? '')?.[1] ?? null;

export function coldLoader(fp: string, root: string, overlays: Overlays | undefined): {
  versioned: RegExp;
  piece: (url: string) => Promise<Piece | null>;
} {
  const versioned = new RegExp(`^@${fp}/(?:theme|brand)/.+\\.(?:css|js)$`);
  const bytes = async (url: string): Promise<Buffer | null> => {
    const segments = segmentsOf(url.startsWith(`@${fp}/`) ? url.slice(fp.length + 2) : url);
    const file = segments && (await fileInside(root, segments, overlays));
    return file ? readFile(file).catch(() => null) : null;
  };
  const read = async (url: string): Promise<Piece | null> => {
    const text = (await bytes(url))?.toString('utf8');
    if (text === undefined || text.includes('\x01') || (url.endsWith('.css') && /<\/style/i.test(text))) return null;
    if (!url.endsWith('.css')) return { text: text.replace(/<(?=!--|\/?script)/gi, '<\x01'), urls: [url] };
    const at = (rel: string) => posix.join(posix.dirname(url), rel);
    const fonts = new Map<string, string>();
    for (const m of text.matchAll(CSS_URL)) {
      const font = INLINE_FONT.test(m[2]) ? await bytes(at(m[2])) : null;
      if (font) fonts.set(at(m[2]), `data:font/woff2;base64,${font.toString('base64')}`);
    }
    const css = (part: string) => part.replace(CSS_URL, (_, quote: string, rel: string) => `url(${quote}${fonts.get(at(rel)) ?? at(rel)}${quote})`);
    let faces = '';
    const rest = text.replace(FACE, (face) => ((faces += css(face)), ''));
    return { text: css(rest), faces, urls: [url, ...fonts.keys()] };
  };
  const piece = (url: string): Promise<Piece | null> => {
    if (!versioned.test(url)) return read(url);
    let known = pieces.get(url);
    if (!known) pieces.set(url, (known = read(url)));
    return known;
  };
  return { versioned, piece };
}
