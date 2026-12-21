import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { tokenize } from '../editor/tokens.ts';
import { fileInside, type Overlays } from './http.ts';

const INLINE_FONT = /latin-modern-roman-(?:400-normal|400-italic|500-normal)\.woff2$/;
const CSS_URL = /url\((["']?)(?![a-z]+:|\/|#)([^"')]+)\1\)/gi;
const RUN = `<script>window.__slidesCold=()=>{const t=document.querySelector('script[data-cold]'),s=document.createElement('script');for(const a of t.attributes)if(a.name!=='type'&&a.name!=='data-cold')s.setAttribute(a.name,a.value);Object.defineProperty(s,'src',{value:new URL(t.dataset.cold,document.baseURI).href});s.text=t.text.replaceAll('<\\x01','<');t.replaceWith(s)}</script>`;

type Piece = { text: string; urls: string[] };
const pieces = new Map<string, Promise<Piece | null>>();

export const warmTheme = (cookie: string | undefined): string | null => /(?:^|;\s*)slides_tv=([0-9a-f]+)/.exec(cookie ?? '')?.[1] ?? null;

export async function coldHtml(html: string, fp: string, root: string, overlays: Overlays | undefined): Promise<string> {
  const versioned = new RegExp(`^@${fp}/(?:theme|brand)/.+\\.(?:css|js)$`);
  const bytes = async (url: string): Promise<Buffer | null> => {
    const file = await fileInside(root, (url.startsWith(`@${fp}/`) ? url.slice(fp.length + 2) : url).split('/'), overlays);
    return file ? readFile(file).catch(() => null) : null;
  };
  const read = async (url: string): Promise<Piece | null> => {
    const text = (await bytes(url))?.toString('utf8');
    if (text === undefined || text.includes('\x01')) return null;
    if (!url.endsWith('.css')) return { text: text.replace(/<(?=!--|\/?script)/gi, '<\x01'), urls: [url] };
    const at = (rel: string) => posix.join(posix.dirname(url), rel);
    const fonts = new Map<string, string>();
    for (const m of text.matchAll(CSS_URL)) {
      const font = INLINE_FONT.test(m[2]) ? await bytes(at(m[2])) : null;
      if (font) fonts.set(at(m[2]), `data:font/woff2;base64,${font.toString('base64')}`);
    }
    return { text: text.replace(CSS_URL, (_, quote: string, rel: string) => `url(${quote}${fonts.get(at(rel)) ?? at(rel)}${quote})`), urls: [url, ...fonts.keys()] };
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
  const backdrops: string[] = [];
  let sections = 0;
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'end' && t.name === 'section') depth--;
    if (t.type !== 'start') continue;
    if (t.name === 'section' && !depth++) sections++;
    const value = (name: string) => t.attrs.find((a) => a.name === name)?.value ?? '';
    const data = value('data-trajectories');
    if (sections === 1 && depth && /\.js$/.test(data)) backdrops.push(/^(theme|brand)\//.test(data) ? `@${fp}/${data}` : data);
    if (t.name === 'link' && /\bstylesheet\b/i.test(value('rel')) && versioned.test(value('href'))) {
      const got = await piece(value('href'));
      if (!got || /<\/style/i.test(got.text)) continue;
      edits.push({ start: t.start, end: t.end, text: `<style>${got.text}</style>` });
      warm.push(...got.urls);
    } else if (t.name === 'script' && versioned.test(value('src')) && tokens[i + 1]?.type === 'end') {
      const got = await piece(value('src'));
      if (!got) continue;
      const attrs = t.attrs.filter((a) => a.name !== 'src' && a.name !== 'defer').map((a) => ` ${a.name}${a.value === null ? '' : `="${a.value}"`}`).join('');
      let text = script(value('src'), got.text, attrs);
      warm.push(...got.urls);
      if (/\/theme\/beeson\.js$/.test(value('src'))) {
        for (const url of backdrops) {
          const file = await piece(url);
          if (!file) continue;
          text += script(url, file.text);
          if (versioned.test(url)) warm.push(url);
        }
      }
      edits.push({ start: t.start, end: tokens[i + 1].end, text });
    }
  }
  if (!edits.length) return html;
  edits[0].text = RUN + edits[0].text;
  edits[edits.length - 1].text += `<script>setTimeout(()=>Promise.all(${JSON.stringify(warm)}.map((u)=>fetch(u).then((r)=>r.ok?r.arrayBuffer():Promise.reject()))).then(()=>{document.cookie='slides_tv=${fp}; Path='+location.pathname.replace(/[^/]*$/,'')+'; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')},()=>{}),0)</script>`;
  let out = html;
  for (const e of edits.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}
