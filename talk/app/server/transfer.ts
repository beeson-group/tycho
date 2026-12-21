import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { deckFigures, figureHash, figureScript, insideReader, parseFigure } from '../../scripts/figures.mjs';
import { decodeAttr, tokenize } from '../../src/editor/tokens.ts';
import { NO_FOLLOW } from '../../src/edit/disk.ts';
import { segmentsOf } from '../../src/edit/http.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import { folderOf, ROLE_FOLDERS } from '../../src/layout.mjs';
import { assertSafeProjectPath, figureFile, ProjectPathError } from './files.ts';

export type TransferResult = {
  slideHtml: string;
  copiedMedia: { from: string; to: string }[];
  copiedFigures: { from: string; to: string }[];
  addedCitations: string[];
  addedMacros: string[];
  ownFiles: { classes: string[]; styles: string[]; scripts: string[] } | null;
};

type Role = keyof typeof ROLE_FOLDERS;

const ASSET_ATTRS: Record<string, Record<string, Role | null>> = {
  img: { src: 'image', 'data-pdf': 'pdf' },
  video: { src: 'video', poster: 'poster' },
  audio: { src: null },
  source: { src: 'video' },
  track: { src: null },
};

const placed = (rel: string, role: Role | null): string => {
  const folder = role ? ROLE_FOLDERS[role] : folderOf(basename(rel));
  if (!folder || rel.startsWith(`${folder}/`)) return rel;
  return `${folder}/${basename(rel)}`;
};

const TIKZ_FOLDERS = [ROLE_FOLDERS.tikz, 'figures'];

const SLIDE_MAX = 4 * 1024 * 1024;

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

async function readInside(root: string, rel: string): Promise<Buffer | null> {
  try {
    const { full } = assertSafeProjectPath(root, rel);
    if (!lstatSync(full).isFile()) return null;
    const handle = await open(full, constants.O_RDONLY | NO_FOLLOW);
    try {
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch (e) {
    if (e instanceof ProjectPathError) return null;
    throw e;
  }
}

type Undo = { created: string[]; replaced: [string, Buffer][]; wrote: Map<string, string> };

const undoLog = (): Undo => ({ created: [], replaced: [], wrote: new Map() });

async function writeInside(root: string, rel: string, bytes: Buffer | string, exclusive: boolean, undo: Undo): Promise<void> {
  const first = assertSafeProjectPath(root, rel, { allowCreate: true });
  await mkdir(dirname(first.full), { recursive: true });
  const { full } = assertSafeProjectPath(root, rel, { allowCreate: true });
  const before = exclusive ? null : await readInside(root, rel);
  if (before) undo.replaced.push([rel, before]);
  const handle = await open(full, constants.O_WRONLY | constants.O_CREAT | (exclusive ? constants.O_EXCL : constants.O_TRUNC) | NO_FOLLOW, 0o644);
  if (!before) undo.created.push(rel);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  undo.wrote.set(rel, sha256(bytes));
}

async function copyExact(bytes: Buffer, root: string, rel: string, undo: Undo): Promise<boolean> {
  const existing = await readInside(root, rel);
  if (existing) return sha256(existing) === sha256(bytes);
  if (assertSafeProjectPath(root, rel, { allowCreate: true }).exists) return false;
  await writeInside(root, rel, bytes, true, undo);
  return true;
}

async function revert(root: string, undo: Undo): Promise<void> {
  const ours = async (rel: string) => {
    const now = await readInside(root, rel).catch(() => null);
    return !!now && (!undo.wrote.has(rel) || sha256(now) === undo.wrote.get(rel));
  };
  for (const rel of undo.created.reverse()) {
    try {
      if (!(await ours(rel))) continue;
      await unlink(assertSafeProjectPath(root, rel).full);
    } catch {}
  }
  for (const [rel, bytes] of undo.replaced.reverse()) {
    try {
      if (!(await ours(rel))) continue;
      const { full } = assertSafeProjectPath(root, rel);
      const handle = await open(full, constants.O_WRONLY | constants.O_TRUNC | NO_FOLLOW);
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
    } catch {}
  }
}

const candidateOf = (rel: string, i: number) => {
  if (i === 0) return rel;
  const ext = extname(rel);
  return `${ext ? rel.slice(0, -ext.length) : rel}-${i + 1}${ext}`;
};

async function copyUnique(bytes: Buffer, targetRoot: string, relTarget: string, undo: Undo): Promise<string> {
  const hash = sha256(bytes);
  for (let i = 0; i < 1000; i++) {
    const candidate = candidateOf(relTarget, i);
    const existing = await readInside(targetRoot, candidate);
    if (existing) {
      if (sha256(existing) === hash) return candidate;
      continue;
    }
    if (assertSafeProjectPath(targetRoot, candidate, { allowCreate: true }).exists) continue;
    try {
      await writeInside(targetRoot, candidate, bytes, true, undo);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        i--;
        continue;
      }
      throw e;
    }
    return candidate;
  }
  throw new Error(`too many colliding files for ${relTarget}`);
}

const nextOf = (text: string, stop: RegExp) => {
  let from = -1;
  let to = -1;
  return (at: number): number => {
    if (at < from || at > to) {
      stop.lastIndex = from = at;
      to = stop.exec(text)?.index ?? text.length;
    }
    return to;
  };
};

function tablesOf(tex: string): { start: number; end: number; open: string; path: string }[] {
  const out: { start: number; end: number; open: string; path: string }[] = [];
  const bracket = nextOf(tex, /\]/g);
  const brace = nextOf(tex, /\}/g);
  const spaced = nextOf(tex, /\S/g);
  const after = new Map<number, number>();
  for (let at = tex.indexOf('table'); at >= 0; at = tex.indexOf('table', at)) {
    let i = at + 5;
    if (tex[i] === '[') i = bracket(i + 1) + 1;
    if (!after.has(i)) after.set(i, spaced(i));
    i = after.get(i)!;
    const close = tex[i] === '{' ? brace(i + 1) : tex.length;
    if (close <= i + 1 || close >= tex.length) {
      at++;
      continue;
    }
    out.push({ start: at, end: close + 1, open: tex.slice(at, i + 1), path: tex.slice(i + 1, close) });
    at = close + 1;
  }
  return out;
}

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

async function ownFilesNeeded(sourceRoot: string, targetHtml: string, slideHtml: string, themeCss?: string): Promise<TransferResult['ownFiles']> {
  const source = (await readInside(sourceRoot, 'index.html'))?.toString('utf8') ?? '';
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
    const hits = [...cssClasses((await readInside(sourceRoot, file))?.toString('utf8') ?? '')].filter((c) => used.has(c) && !theme.has(c));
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
): Promise<TransferResult> {
  if (slideHtml.length > SLIDE_MAX) throw new Error('the slide is too large to transfer, its limit is 4 MiB');
  const undo = undoLog();
  try {
    const result = await transfer(sourceRoot, targetRoot, slideHtml, undo, targetSession);
    const targetHtml = targetSession?.authority.text ?? (await readInside(targetRoot, 'index.html'))?.toString('utf8') ?? '';
    return { ...result, ownFiles: await ownFilesNeeded(sourceRoot, targetHtml, slideHtml, themeCss).catch(() => null) };
  } catch (e) {
    await revert(targetRoot, undo);
    if (targetSession && undo.created.some(figureFile)) targetSession.figures.changed();
    throw e;
  }
}

type Figure = Record<string, unknown> & { hash?: unknown; inputs?: unknown };

async function transfer(sourceRoot: string, targetRoot: string, slideHtml: string, undo: Undo, targetSession?: ProjectSession): Promise<Omit<TransferResult, 'ownFiles'>> {
  const tokens = tokenize(slideHtml);
  const edits: { start: number; end: number; text: string }[] = [];
  const copiedMedia: { from: string; to: string }[] = [];
  const copiedFigures: { from: string; to: string }[] = [];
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

  const sources = new Map<string, { folder: string; tex: string | null; figure: Figure | null }>();
  for (const figName of figureNames) {
    let found: { folder: string; texBytes: Buffer | null; jsBytes: Buffer | null } | null = null;
    for (const folder of TIKZ_FOLDERS) {
      const texBytes = await readInside(sourceRoot, `${folder}/${figName}.tex`);
      const jsBytes = await readInside(sourceRoot, `${folder}/${figName}.js`);
      if (texBytes || jsBytes) {
        found = { folder, texBytes, jsBytes };
        break;
      }
    }
    if (!found) {
      const taken = [`${ROLE_FOLDERS.tikz}/${figName}.tex`, `${ROLE_FOLDERS.tikz}/${figName}.js`];
      if (taken.some((rel) => assertSafeProjectPath(targetRoot, rel, { allowCreate: true }).exists)) {
        throw new Error(`the source project has no figure ${figName}, while the target project has another one under that name`);
      }
      continue;
    }
    const { folder, texBytes, jsBytes } = found;
    const figure = jsBytes ? (parseFigure(jsBytes.toString('utf8'), figName) as Figure | null) : null;
    if (jsBytes && !figure) throw new Error(`${folder}/${figName}.js of the source project is not a figure written by npm run tex, compile it again before the transfer`);
    sources.set(figName, { folder, tex: texBytes?.toString('utf8') ?? null, figure });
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

  const reader = insideReader(sourceRoot);
  const boxes = new Map(deckFigures(slideHtml).map(({ name, box }: { name: string | null; box: { width: number | null; height: number | null } }) => [name, box]));
  const renamedFigures = new Map<string, string>();
  for (const [figName, source] of sources) {
    let tex = source.tex;
    let figure = source.figure;
    const inputRenames = new Map<string, string>();
    const tabled = new Set<string>();
    if (tex !== null) {
      const csvRenames = new Map<string, string>();
      for (const table of tablesOf(tex)) {
        const csvRel = table.path.trim();
        const csvSegs = segmentsOf(csvRel);
        if (!csvSegs || csvRenames.has(csvRel)) continue;
        tabled.add(csvSegs.join('/'));
        const csvBytes = await readInside(sourceRoot, csvSegs.join('/'));
        if (!csvBytes) continue;
        const copiedCsv = await copyUnique(csvBytes, targetRoot, placed(csvSegs.join('/'), 'table'), undo);
        copiedMedia.push({ from: csvSegs.join('/'), to: copiedCsv });
        if (copiedCsv !== csvRel) csvRenames.set(csvRel, copiedCsv);
        if (copiedCsv !== csvSegs.join('/')) inputRenames.set(csvSegs.join('/'), copiedCsv);
      }
      if (csvRenames.size) {
        const parts: string[] = [];
        let kept = 0;
        for (const { start, end, open, path } of tablesOf(tex)) {
          parts.push(tex.slice(kept, start), csvRenames.has(path.trim()) ? `${open}${csvRenames.get(path.trim())}}` : tex.slice(start, end));
          kept = end;
        }
        parts.push(tex.slice(kept));
        tex = parts.join('');
      }
    }
    for (const input of Array.isArray(figure?.inputs) ? (figure.inputs as string[]) : []) {
      if (segmentsOf(input)?.join('/') !== input || tabled.has(input)) continue;
      const bytes = await readInside(sourceRoot, input);
      if (!bytes) continue;
      if (!(await copyExact(bytes, targetRoot, input, undo))) throw new Error(`${source.folder}/${figName}.tex reads ${input}, which the target project has with other contents, rename one of them before the transfer`);
      copiedMedia.push({ from: input, to: input });
    }
    if (figure && source.tex !== null && tex !== source.tex) {
      const box = boxes.get(figName) ?? { width: null, height: null };
      const inputs = Array.isArray(figure.inputs) ? (figure.inputs as string[]) : [];
      const renamedInputs = inputs.map((input) => inputRenames.get(input) ?? input);
      const current = figure.hash === figureHash({ dir: sourceRoot, source: source.tex, box, inputs, reader });
      const texts = Object.fromEntries(inputs.filter((input) => inputRenames.has(input)).map((input) => [inputRenames.get(input)!, reader(join(sourceRoot, input), 'latin1')]));
      figure = {
        ...figure,
        ...(Array.isArray(figure.inputs) ? { inputs: renamedInputs } : {}),
        ...(current ? { hash: figureHash({ dir: sourceRoot, source: tex, box, inputs: renamedInputs, texts, reader }) } : {}),
      };
    }
    let targetName: string | null = null;
    for (let i = 0; i < 1000 && targetName === null; i++) {
      const candidate = candidateOf(figName, i);
      const wanted: [string, string | null][] = [
        [`${ROLE_FOLDERS.tikz}/${candidate}.tex`, tex],
        [`${ROLE_FOLDERS.tikz}/${candidate}.js`, figure ? figureScript(candidate, figure) : null],
      ];
      let free = true;
      for (const [rel, text] of wanted) {
        const existing = await readInside(targetRoot, rel);
        if (existing ? text === null || sha256(existing) !== sha256(text) : assertSafeProjectPath(targetRoot, rel, { allowCreate: true }).exists) free = false;
      }
      if (!free) continue;
      const mine = undoLog();
      try {
        for (const [rel, text] of wanted) {
          if (text === null || (await readInside(targetRoot, rel))) continue;
          await writeInside(targetRoot, rel, text, true, mine);
        }
      } catch (e) {
        await revert(targetRoot, mine);
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        i--;
        continue;
      }
      undo.created.push(...mine.created);
      for (const [rel, hash] of mine.wrote) undo.wrote.set(rel, hash);
      for (const rel of mine.created) copiedFigures.push({ from: `${source.folder}/${figName}${extname(rel)}`, to: rel });
      targetName = candidate;
    }
    if (targetName === null) throw new Error(`too many colliding figures for ${figName}`);
    if (targetName !== figName) renamedFigures.set(figName, targetName);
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
    const srcBib = await readInside(sourceRoot, 'references.bib');
    if (srcBib) {
      const srcEntries = extractBibEntries(srcBib.toString('utf8'));
      const dstRaw = (await readInside(targetRoot, 'references.bib'))?.toString('utf8') ?? '';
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
  const srcPreamble = await readInside(sourceRoot, 'preamble.tex');
  if (srcPreamble) {
    const srcDefs = extractMacroDefinitions(srcPreamble.toString('utf8'));
    if (srcDefs.size) {
      const dstRaw = (await readInside(targetRoot, 'preamble.tex'))?.toString('utf8') ?? '';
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
