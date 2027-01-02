import { readFile } from 'node:fs/promises';
import { deckFigures } from '../../scripts/figures.mjs';
import { decodeAttr, tokenize } from '../../src/editor/tokens.ts';
import { copyFigure, copyUnique, figureSource, namesIn, nextOf, placed, readInside, revert, undoLog, writeInside, type Box, type Copied, type FigureSource, type Reader, type Role, type Undo } from '../../src/edit/transfer.ts';
import { meterOf } from '../../src/edit/disk.ts';
import { segmentsOf } from '../../src/edit/http.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { ROLE_FOLDERS } from '../../src/layout.mjs';
import { assertSafeProjectPath, figureFile } from './files.ts';

export type TransferResult = {
  slideHtml: string;
  copiedMedia: Copied[];
  copiedFigures: Copied[];
  addedCitations: string[];
  addedMacros: string[];
  ownFiles: { classes: string[]; styles: string[]; scripts: string[] } | null;
};

const ASSET_ATTRS: Record<string, Record<string, Role | null>> = {
  img: { src: 'image', 'data-pdf': 'pdf' },
  video: { src: 'video', poster: 'poster' },
  audio: { src: null },
  source: { src: 'video' },
  track: { src: null },
};

type Checks = { source?: DeckCheck; target?: DeckCheck };

const SLIDE_MAX = 4 * 1024 * 1024;

function extractBibEntries(bib: string): Map<string, string> {
  const entries = new Map<string, string>();
  const closes = new Int32Array(bib.length).fill(-1);
  const opens: number[] = [];
  for (let i = bib.indexOf('{'); i >= 0 && i < bib.length; i++) {
    if (bib[i] === '{') opens.push(i);
    else if (bib[i] === '}' && opens.length) closes[opens.pop()!] = i;
  }
  const head = /@[a-zA-Z]+\s*\{\s*/y;
  const keyEnd = nextOf(bib, /[,\s]/g);
  const spaced = nextOf(bib, /\S/g);
  const comma = new Map<number, number>();
  for (let at = bib.indexOf('@'); at >= 0; at = bib.indexOf('@', at)) {
    head.lastIndex = at;
    if (!head.exec(bib)) {
      at++;
      continue;
    }
    const end = keyEnd(head.lastIndex);
    if (!comma.has(end)) comma.set(end, spaced(end));
    const after = comma.get(end)!;
    if (end === head.lastIndex || bib[after] !== ',') {
      at++;
      continue;
    }
    const close = closes[bib.indexOf('{', at)];
    if (close < 0) {
      at = after + 1;
      continue;
    }
    entries.set(bib.slice(head.lastIndex, end), bib.slice(at, close + 1).trim());
    at = close + 1;
  }
  return entries;
}

function extractMacroDefinitions(preamble: string): Map<string, string> {
  const defs = new Map<string, string>();
  for (const line of preamble.split(/\r?\n/)) {
    const trimmed = line.trim();
    const cmd = /^\\(?:re)?newcommand\*?\s*\{?(\\[A-Za-z@]+)\}?/.exec(trimmed) ?? /^\\DeclareMathOperator\*?\s*\{(\\[A-Za-z@]+)\}/.exec(trimmed) ?? /^\\def\s*(\\[A-Za-z@]+)/.exec(trimmed);
    if (cmd) defs.set(cmd[1], trimmed);
  }
  return defs;
}

function findUsedMacros(slideHtml: string): Set<string> {
  const used = new Set<string>();
  for (const m of slideHtml.matchAll(/(\\[A-Za-z@]+)/g)) used.add(m[1]);
  return used;
}

function ownFilesOf(html: string): { styles: string[]; scripts: string[] } {
  const styles: string[] = [];
  const scripts: string[] = [];
  for (const t of tokenize(html)) {
    if (t.type !== 'start' || (t.name !== 'link' && t.name !== 'script')) continue;
    const attr = (name: string) => {
      const v = t.attrs.find((a) => a.name === name)?.value;
      return v == null ? '' : decodeAttr(v).trim();
    };
    if (t.name === 'link' && !/(^|\s)stylesheet(\s|$)/i.test(attr('rel'))) continue;
    const path = attr(t.name === 'link' ? 'href' : 'src').split(/[?#]/)[0].replace(/^\.\//, '');
    if (!path || /^([a-z][a-z0-9+.-]*:|\/|\.\.\/)/i.test(path) || /^(theme|brand)\/|^tex\.js$/.test(path)) continue;
    (t.name === 'link' ? styles : scripts).push(path);
  }
  return { styles, scripts };
}

function cssClasses(css: string): Set<string> {
  const out = new Set<string>();
  const parts: string[] = [];
  let at = 0;
  for (let open = css.indexOf('/*'); open >= 0; open = css.indexOf('/*', at)) {
    const close = css.indexOf('*/', open + 2);
    if (close < 0) break;
    parts.push(css.slice(at, open));
    at = close + 2;
  }
  parts.push(css.slice(at));
  const text = parts.join('');
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '{' && c !== '}' && c !== ';') continue;
    const selector = text.slice(start, i);
    start = i + 1;
    if (c !== '{' || !selector || selector.trim().startsWith('@')) continue;
    for (const [, name] of selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(name);
  }
  return out;
}

async function ownFilesNeeded(sourceRoot: string, targetHtml: string, slideHtml: string, themeCss?: string, check?: DeckCheck): Promise<TransferResult['ownFiles']> {
  const source = (await readInside(sourceRoot, 'index.html', check))?.toString('utf8') ?? '';
  const own = ownFilesOf(source);
  if (!own.styles.length) return null;
  const used = new Set<string>();
  for (const t of tokenize(slideHtml)) {
    const v = t.type === 'start' ? t.attrs.find((a) => a.name === 'class')?.value : null;
    if (v) for (const c of decodeAttr(v).split(/\s+/)) if (c) used.add(c);
  }
  const theme = themeCss ? cssClasses(await readFile(themeCss, 'utf8').catch(() => '')) : new Set<string>();
  const classes = new Set<string>();
  const styles: string[] = [];
  for (const file of own.styles) {
    const hits = [...cssClasses((await readInside(sourceRoot, file, check))?.toString('utf8') ?? '')].filter((c) => used.has(c) && !theme.has(c));
    if (!hits.length) continue;
    styles.push(file);
    for (const c of hits) classes.add(c);
  }
  if (!styles.length) return null;
  const here = ownFilesOf(targetHtml);
  const missing = { classes: [...classes], styles: styles.filter((f) => !here.styles.includes(f)), scripts: own.scripts.filter((f) => !here.scripts.includes(f)) };
  return missing.styles.length || missing.scripts.length ? missing : null;
}

export async function transferSlideAssets(
  sourceRoot: string,
  targetRoot: string,
  slideHtml: string,
  targetSession?: ProjectSession,
  themeCss?: string,
  room?: Undo['room'],
  checks: Checks = {},
): Promise<TransferResult> {
  if (slideHtml.length > SLIDE_MAX) throw new Error('the slide is too large to transfer, its limit is 4 MiB');
  const undo = { ...undoLog(), room };
  try {
    const result = await transfer(sourceRoot, targetRoot, slideHtml, undo, checks, targetSession);
    const targetHtml = targetSession?.authority.text ?? (await readInside(targetRoot, 'index.html', checks.target))?.toString('utf8') ?? '';
    return { ...result, ownFiles: await ownFilesNeeded(sourceRoot, targetHtml, slideHtml, themeCss, checks.source).catch(() => null) };
  } catch (e) {
    await revert(targetRoot, undo);
    if (targetSession && undo.created.some(figureFile)) targetSession.figures.changed();
    throw e;
  }
}

async function transfer(sourceRoot: string, targetRoot: string, slideHtml: string, undo: Undo, checks: Checks, targetSession?: ProjectSession): Promise<Omit<TransferResult, 'ownFiles'>> {
  const tokens = tokenize(slideHtml);
  const edits: { start: number; end: number; text: string }[] = [];
  const copiedMedia: Copied[] = [];
  const copiedFigures: Copied[] = [];
  const citeKeys = new Set<string>();
  const figureNames = new Set<string>();
  const media: { attr: { name: string; start: number; end: number }; decoded: string; role: Role | null }[] = [];

  for (const t of tokens) {
    if (t.type !== 'start') continue;
    const attrs = ASSET_ATTRS[t.name] ?? {};
    for (const a of t.attrs) {
      if (a.value === null) continue;
      const decoded = decodeAttr(a.value).trim();
      const carried = Object.hasOwn(attrs, a.name) || a.name === 'data-trajectories';
      const role = a.name === 'data-trajectories' ? 'backdrop' : (attrs[a.name] ?? null);
      if (carried && decoded && !/^(?:https?:|data:|blob:|theme\/|brand\/)/i.test(decoded)) media.push({ attr: a, decoded, role });
      if (t.name === 'cite' && a.name === 'data-key' && decoded) {
        for (const k of decoded.split(',').map((s) => s.trim()).filter(Boolean)) citeKeys.add(k);
      }
      if (a.name === 'data-figure' && /^[\w-]+$/.test(decoded)) {
        const cls = t.attrs.find((x) => x.name === 'class')?.value ?? '';
        if (/(^|\s)tikz(\s|$)/.test(cls)) figureNames.add(decoded);
      }
    }
  }

  const meter = meterOf(checks.source);
  const read: Reader = async (rel) => {
    const bytes = await readInside(sourceRoot, rel);
    meter(bytes?.length ?? 0);
    return bytes;
  };
  const sources = new Map<string, FigureSource>();
  for (const figName of figureNames) {
    const found = await figureSource(read, figName);
    if (found) sources.set(figName, found);
    else if ([`${ROLE_FOLDERS.tikz}/${figName}.tex`, `${ROLE_FOLDERS.tikz}/${figName}.js`].some((rel) => assertSafeProjectPath(targetRoot, rel, { allowCreate: true }).exists)) {
      throw new Error(`the source project has no figure ${figName}, while the target project has another one under that name`);
    }
  }

  for (const { attr, decoded, role } of media) {
    const cleanRel = decoded.replace(/[?#].*$/, '');
    const segments = segmentsOf(cleanRel);
    const bytes = segments ? await readInside(sourceRoot, segments.join('/')) : null;
    if (!segments || !bytes) continue;
    const relNorm = segments.join('/');
    const copied = await copyUnique(bytes, targetRoot, placed(relNorm, role), undo);
    copiedMedia.push({ from: relNorm, to: copied });
    if (copied !== relNorm) edits.push({ start: attr.start, end: attr.end, text: `${attr.name}="${copied}${decoded.slice(cleanRel.length)}"` });
  }

  const boxes = new Map(deckFigures(slideHtml).map(({ name, box }: { name: string | null; box: Box }) => [name, box]));
  const renamedFigures = new Map<string, string>();
  const named = targetSession ? namesIn(targetSession.authority.text) : new Set<string>();
  for (const [figName, source] of sources) {
    const copied = await copyFigure(read, targetRoot, figName, source, boxes.get(figName) ?? { width: null, height: null }, named, undo);
    copiedMedia.push(...copied.media);
    copiedFigures.push(...copied.figures);
    if (copied.name !== figName) renamedFigures.set(figName, copied.name);
  }

  if (renamedFigures.size) {
    for (const t of tokens) {
      if (t.type !== 'start') continue;
      for (const a of t.attrs) {
        if (a.name === 'data-figure' && a.value !== null) {
          const renamed = renamedFigures.get(decodeAttr(a.value).trim());
          if (renamed) edits.push({ start: a.start, end: a.end, text: `data-figure="${renamed}"` });
        }
      }
    }
  }

  let outHtml = slideHtml;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    outHtml = outHtml.slice(0, e.start) + e.text + outHtml.slice(e.end);
  }

  const addedCitations: string[] = [];
  if (citeKeys.size) {
    const srcBib = await readInside(sourceRoot, 'references.bib', checks.source);
    if (srcBib) {
      const srcEntries = extractBibEntries(srcBib.toString('utf8'));
      const dstRaw = (await readInside(targetRoot, 'references.bib', checks.target))?.toString('utf8') ?? '';
      const dstEntries = extractBibEntries(dstRaw);
      const additions: string[] = [];
      for (const key of citeKeys) {
        if (!dstEntries.has(key) && srcEntries.has(key)) {
          additions.push(srcEntries.get(key)!);
          addedCitations.push(key);
        }
      }
      if (additions.length) {
        const sepStr = dstRaw.trim().length ? '\n\n' : '';
        await writeInside(targetRoot, 'references.bib', `${dstRaw.trimEnd()}${sepStr}${additions.join('\n\n')}\n`, false, undo);
      }
    }
  }

  const addedMacros: string[] = [];
  const srcPreamble = await readInside(sourceRoot, 'preamble.tex', checks.source);
  if (srcPreamble) {
    const srcDefs = extractMacroDefinitions(srcPreamble.toString('utf8'));
    if (srcDefs.size) {
      const dstRaw = (await readInside(targetRoot, 'preamble.tex', checks.target))?.toString('utf8') ?? '';
      const dstDefs = extractMacroDefinitions(dstRaw);
      const additions: string[] = [];
      for (const macro of findUsedMacros(outHtml)) {
        if (srcDefs.has(macro) && !dstDefs.has(macro)) {
          additions.push(srcDefs.get(macro)!);
          addedMacros.push(macro);
        }
      }
      if (additions.length) {
        const sepStr = dstRaw.trim().length ? '\n' : '';
        await writeInside(targetRoot, 'preamble.tex', `${dstRaw.trimEnd()}${sepStr}${additions.join('\n')}\n`, false, undo);
      }
    }
  }

  if (targetSession) {
    if (addedCitations.length || addedMacros.length) targetSession.tex.sourceWritten();
    if (copiedFigures.length || copiedMedia.some((c) => figureFile(c.to))) targetSession.figures.changed();
  }

  return { slideHtml: outHtml, copiedMedia, copiedFigures, addedCitations, addedMacros };
}
