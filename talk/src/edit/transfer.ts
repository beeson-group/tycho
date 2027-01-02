import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import { deckFigures, figureScript, isCurrent, parseFigure, rehashed } from '../../scripts/figures.mjs';
import { folderOf, isWritten, ROLE_FOLDERS } from '../layout.mjs';
import type { DeckCheck } from '../session/authority.ts';
import { NO_FOLLOW, readChecked } from './disk.ts';
import { assertSafeProjectPath, ProjectPathError } from './files.ts';
import { segmentsOf } from './http.ts';

export type Role = keyof typeof ROLE_FOLDERS;
export type Copied = { from: string; to: string };
export type Reader = (rel: string) => Promise<Buffer | null>;
export type Box = { width: number | null; height: number | null };
type Figure = Record<string, unknown> & { inputs?: unknown };
export type FigureSource = { folder: string; tex: string | null; figure: Figure | null };

export const placed = (rel: string, role: Role | null): string => {
  const folder = role ? ROLE_FOLDERS[role] : folderOf(basename(rel));
  if (!folder || rel.startsWith(`${folder}/`)) return rel;
  return `${folder}/${basename(rel)}`;
};

const TIKZ_FOLDERS = [ROLE_FOLDERS.tikz, 'figures'];

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export async function readInside(root: string, rel: string, check?: DeckCheck): Promise<Buffer | null> {
  try {
    const { full } = assertSafeProjectPath(root, rel);
    if (!lstatSync(full).isFile()) return null;
    if (check) return readChecked(full, check, constants.O_RDONLY | NO_FOLLOW);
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

export type Undo = { created: string[]; replaced: [string, Buffer][]; wrote: Map<string, string>; room?: (bytes: number) => Promise<void> };

export const undoLog = (): Undo => ({ created: [], replaced: [], wrote: new Map() });

export async function writeInside(root: string, rel: string, bytes: Buffer | string, exclusive: boolean, undo: Undo): Promise<void> {
  const first = assertSafeProjectPath(root, rel, { allowCreate: true });
  await mkdir(dirname(first.full), { recursive: true });
  const { full } = assertSafeProjectPath(root, rel, { allowCreate: true });
  const before = exclusive ? null : await readInside(root, rel);
  await undo.room?.(Buffer.byteLength(bytes) - (before?.length ?? 0));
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

export async function revert(root: string, undo: Undo): Promise<void> {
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

export async function copyUnique(bytes: Buffer, targetRoot: string, relTarget: string, undo: Undo): Promise<string> {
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

export const nextOf = (text: string, stop: RegExp) => {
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

const SERVED = /\.(?:[cm]?js|x?html?|xml|svg|wasm|css)$/i;
const RUNS = /<\s*(?:script|foreignobject|iframe|object|embed|animate\w*|set)\b|[\s"'/]on\w+\s*=|&(?!(?:amp|lt|gt|quot|apos);)/i;

const SCRIPTED = /(?:java|vb)script:/i;
const runs = (svg: string): boolean => RUNS.test(svg) || SCRIPTED.test(svg.replace(/\s+/g, ''));

const inputsOf = (figure: Figure | null): string[] => (Array.isArray(figure?.inputs) ? figure.inputs.filter((input): input is string => typeof input === 'string' && segmentsOf(input)?.join('/') === input) : []);
const carried = (input: string): boolean => !isWritten(input) && !SERVED.test(input);
const modes = (figure: Figure, change: (svg: string, mode: string) => string): Figure => ({ ...figure, ...Object.fromEntries(['dark', 'light'].flatMap((mode) => (typeof figure[mode] === 'string' ? [[mode, change(figure[mode], mode)]] : []))) });

export const namesIn = (html: string): Set<string> => new Set(deckFigures(html).flatMap(({ name }: { name: string | null }) => name ?? []));

export async function figureSource(read: Reader, name: string): Promise<FigureSource | null> {
  for (const folder of TIKZ_FOLDERS) {
    const tex = await read(`${folder}/${name}.tex`);
    const js = await read(`${folder}/${name}.js`);
    if (!tex && !js) continue;
    const figure = js ? (parseFigure(js.toString('utf8'), name) as Figure | null) : null;
    if (js && !figure) throw new Error(`${folder}/${name}.js of the source project is not a figure written by npm run tex, compile it again before the transfer`);
    const safe = !!figure && !['dark', 'light'].some((mode) => runs(String(figure[mode])));
    return { folder, tex: tex?.toString('utf8') ?? null, figure: safe ? figure : null };
  }
  return null;
}

function figureInputs({ tex, figure }: FigureSource): string[] {
  const tables = tablesOf(tex ?? '').flatMap(({ path }) => segmentsOf(path.trim())?.join('/') ?? []);
  return [...new Set([...tables, ...inputsOf(figure)])].filter(carried);
}

export async function figureFiles(read: Reader, name: string): Promise<string[]> {
  const asked = new Set<string>();
  const source = await figureSource((rel) => (asked.add(rel), read(rel)), name);
  return [...asked, ...(source ? [...figureInputs(source), 'preamble.tex'] : [])];
}

export async function copyFigure(read: Reader, targetRoot: string, name: string, source: FigureSource, box: Box, named: Set<string>, undo: Undo): Promise<{ name: string; media: Copied[]; figures: Copied[] }> {
  const media: Copied[] = [];
  let { tex, figure } = source;
  const inputRenames = new Map<string, string>();
  const tabled = new Set<string>();
  if (tex !== null) {
    const csvRenames = new Map<string, string>();
    for (const table of tablesOf(tex)) {
      const csvRel = table.path.trim();
      const csvSegs = segmentsOf(csvRel);
      if (!csvSegs || csvRenames.has(csvRel)) continue;
      const from = csvSegs.join('/');
      tabled.add(from);
      const csvBytes = carried(from) ? await read(from) : null;
      if (!csvBytes) continue;
      const to = await copyUnique(csvBytes, targetRoot, placed(from, 'table'), undo);
      media.push({ from, to });
      if (to !== csvRel) csvRenames.set(csvRel, to);
      if (to !== from) inputRenames.set(from, to);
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
  const inputs = inputsOf(figure);
  for (const input of inputs) {
    if (tabled.has(input)) continue;
    const bytes = carried(input) ? await read(input) : null;
    if (!bytes) continue;
    if (!(await copyExact(bytes, targetRoot, input, undo))) throw new Error(`${source.folder}/${name}.tex reads ${input}, which the target project has with other contents, rename one of them before the transfer`);
    media.push({ from: input, to: input });
  }
  if (figure && source.tex !== null && tex !== source.tex) {
    const texts: Record<string, string | null> = { preamble: (await read('preamble.tex'))?.toString('utf8') ?? null };
    for (const input of inputs) texts[input] = (await read(input))?.toString('latin1') ?? null;
    const of = { dir: '', box, reader: () => null };
    const renamed = inputs.map((input) => inputRenames.get(input) ?? input);
    const moved = { preamble: texts.preamble, ...Object.fromEntries(inputs.map((input, i) => [renamed[i], texts[input]])) };
    if (isCurrent(figure, { ...of, source: source.tex, inputs, texts })) figure = rehashed(figure, { ...of, source: tex, inputs: renamed, texts: moved }) as Figure;
    if (Array.isArray(figure.inputs)) figure = { ...figure, inputs: renamed };
  }
  for (let i = 0; i < 1000; i++) {
    const candidate = candidateOf(name, i);
    const wanted: [string, string | null][] = [
      [`${ROLE_FOLDERS.tikz}/${candidate}.tex`, tex],
      [`${ROLE_FOLDERS.tikz}/${candidate}.js`, figure ? figureScript(candidate, modes(figure, (svg, mode) => svg.split(`tikz-${name}-${mode}-`).join(`tikz-${candidate}-${mode}-`))) : null],
    ];
    let free = true;
    let there = false;
    for (const [rel, text] of wanted) {
      const existing = await readInside(targetRoot, rel);
      if (existing) there = true;
      if (existing ? text === null || sha256(existing) !== sha256(text) : assertSafeProjectPath(targetRoot, rel, { allowCreate: true }).exists) free = false;
    }
    if (!free || (!there && named.has(candidate))) continue;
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
    return { name: candidate, media, figures: mine.created.map((rel) => ({ from: `${source.folder}/${name}${extname(rel)}`, to: rel })) };
  }
  throw new Error(`too many colliding figures for ${name}`);
}
