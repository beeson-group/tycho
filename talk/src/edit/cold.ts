import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { tokenize } from '../editor/tokens.ts';
import { fileInside, segmentsOf, type Overlays } from './http.ts';

const INLINE_FONT = /latin-modern-roman-(?:400-normal|400-italic|500-normal)\.woff2$/;
const FACE = /@font-face\s*\{[^}]*\}/gi;
const CSS_URL = /url\((["']?)(?![a-z]+:|\/|#)([^"')]+)\1\)/gi;
const STEP = 1e4;
const run = (late: string[]): string =>
  `<script>{const c=window.__slidesCold=()=>{const t=document.querySelector('script[data-cold]'),s=document.createElement('script');for(const a of t.attributes)if(a.name!=='type'&&a.name!=='data-cold')s.setAttribute(a.name,a.value);Object.defineProperty(s,'src',{value:new URL(t.dataset.cold,document.baseURI).href});s.text=t.text.replaceAll('<\\x01','<');t.replaceWith(s)},n=(a)=>{let p=0,d=0;return a.map((v)=>(p+=d+=v)/${STEP})};c.unpack=(o)=>{for(const f of o.families){const[x,y]=f.points.map(n);f.points=x.map((v,i)=>[v,y[i]]);if(f.t)f.t=n(f.t)}return o};c.late=${JSON.stringify(late)}.map((u)=>new URL(u,document.baseURI).href);c.done=new Promise((r)=>c.end=r)}</script>`;

function packed(text: string): string | null {
  const body = /^\s*Beeson\.trajectories\(([\s\S]*)\);?\s*$/.exec(text)?.[1];
  if (body === undefined) return null;
  const steps = (values: number[]): number[] => {
    let last = 0;
    let slope = 0;
    return values.map((v) => {
      const whole = Math.round(v * STEP);
      if (whole / STEP !== v) throw new Error('not on the grid');
      const step = whole - last - slope;
      slope = whole - last;
      last = whole;
      return step;
    });
  };
  try {
    const data = JSON.parse(body) as { families: { points: number[][]; t?: number[] }[] };
    for (const f of data.families) {
      if (!f.points.every((p) => p.length === 2)) return null;
      f.points = [steps(f.points.map((p) => p[0])), steps(f.points.map((p) => p[1]))];
      if (f.t) f.t = steps(f.t);
    }
    return `Beeson.trajectories(__slidesCold.unpack(${JSON.stringify(data)}))`;
  } catch {
    return null;
  }
}

type Piece = { text: string; urls: string[]; faces?: string };
const pieces = new Map<string, Promise<Piece | null>>();

export const warmTheme = (cookie: string | undefined): string | null => /(?:^|;\s*)slides_tv=([0-9a-f]+)/.exec(cookie ?? '')?.[1] ?? null;

export async function coldHtml(html: string, fp: string, root: string, overlays: Overlays | undefined): Promise<string> {
  const versioned = new RegExp(`^@${fp}/(?:theme|brand)/.+\\.(?:css|js)$`);
  const bytes = async (url: string): Promise<Buffer | null> => {
    const segments = segmentsOf(url.startsWith(`@${fp}/`) ? url.slice(fp.length + 2) : url);
    const file = segments && (await fileInside(root, segments, overlays));
    return file ? readFile(file).catch(() => null) : null;
  };
  const read = async (url: string): Promise<Piece | null> => {
    const text = (await bytes(url))?.toString('utf8');
    if (text === undefined || text.includes('\x01') || (url.endsWith('.css') && /<\/style/i.test(text))) return null;
    if (!url.endsWith('.css')) return { text: (packed(text) ?? text).replace(/<(?=!--|\/?script)/gi, '<\x01'), urls: [url] };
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
  const script = (url: string, text: string, attrs = ''): string => `<script type="text/plain" data-cold="${url}"${attrs}>${text}</script><script>__slidesCold()</script>`;
  const tokens = tokenize(html);
  const edits: { start: number; end: number; text: string }[] = [];
  const warm: string[] = [];
  const backdrops = new Set<string>();
  let sections = 0;
  let depth = 0;
  let beeson = false;
  let faces = '';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'end' && t.name === 'section') depth--;
    if (t.type !== 'start') continue;
    if (t.name === 'section' && !depth++) sections++;
    const value = (name: string) => t.attrs.find((a) => a.name === name)?.value ?? '';
    const data = value('data-trajectories');
    if (sections === 1 && depth && /\.js$/.test(data)) backdrops.add(/^(theme|brand)\//.test(data) ? `@${fp}/${data}` : data);
    if (t.name === 'link' && /\bstylesheet\b/i.test(value('rel')) && versioned.test(value('href'))) {
      const got = await piece(value('href'));
      if (!got) continue;
      faces += got.faces ?? '';
      edits.push({ start: t.start, end: t.end, text: `<style>${got.text}</style>` });
      warm.push(...got.urls);
    } else if (t.name === 'script' && versioned.test(value('src')) && tokens[i + 1]?.type === 'end') {
      const got = await piece(value('src'));
      if (!got) continue;
      const attrs = t.attrs.filter((a) => a.name !== 'src' && a.name !== 'defer').map((a) => ` ${a.name}${a.value === null ? '' : `="${a.value}"`}`).join('');
      warm.push(...got.urls);
      beeson ||= /\/theme\/beeson\.js$/.test(value('src'));
      edits.push({ start: t.start, end: tokens[i + 1].end, text: script(value('src'), got.text, attrs) });
    }
  }
  if (!edits.length) return html;
  const late: string[] = [];
  let data = `<style>${faces}</style>`;
  for (const url of beeson ? backdrops : new Set<string>()) {
    const file = await piece(url);
    if (!file) continue;
    data += script(url, file.text);
    late.push(url);
    if (versioned.test(url)) warm.push(url);
  }
  edits[0].text = run(late) + edits[0].text;
  edits[edits.length - 1].text += `${data}<script>__slidesCold.end();setTimeout(()=>Promise.all(${JSON.stringify(warm)}.concat(window.__slidesDefer?.rest??[]).map((u)=>fetch(u).then((r)=>r.ok?r.arrayBuffer():Promise.reject()))).then(()=>{document.cookie='slides_tv=${fp}; Path='+location.pathname.replace(/[^/]*$/,'')+'; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')},()=>{}),0)</script>`;
  let out = html;
  for (const e of edits.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}
