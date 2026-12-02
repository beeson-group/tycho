import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { figureScript, parseFigure } from '../../scripts/figures.mjs';
import { decodeAttr, tokenize } from '../../src/editor/tokens.ts';
import { segmentsOf } from '../../src/edit/http.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import { assertSafeProjectPath, ProjectPathError } from './files.ts';

export type TransferResult = {
  slideHtml: string;
  copiedMedia: { from: string; to: string }[];
  copiedFigures: { from: string; to: string }[];
  addedCitations: string[];
  addedMacros: string[];
};

const ASSET_ATTRS: Record<string, string[]> = {
  img: ['src'],
  video: ['src', 'poster'],
  audio: ['src'],
  source: ['src'],
  track: ['src'],
};

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const TABLE = /(table(?:\[[^\]]*\])?\s*\{)([^}]+)(\})/g;

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

async function readInside(root: string, rel: string): Promise<Buffer | null> {
  try {
    const { full } = assertSafeProjectPath(root, rel);
    if (!lstatSync(full).isFile()) return null;
    const handle = await open(full, constants.O_RDONLY | NOFOLLOW);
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

async function writeInside(root: string, rel: string, bytes: Buffer | string, exclusive: boolean): Promise<void> {
  const first = assertSafeProjectPath(root, rel, { allowCreate: true });
  await mkdir(dirname(first.full), { recursive: true });
  const { full } = assertSafeProjectPath(root, rel, { allowCreate: true });
  const handle = await open(full, constants.O_WRONLY | constants.O_CREAT | (exclusive ? constants.O_EXCL : constants.O_TRUNC) | NOFOLLOW, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

const candidateOf = (rel: string, i: number) => {
  if (i === 0) return rel;
  const ext = extname(rel);
  return `${ext ? rel.slice(0, -ext.length) : rel}-${i + 1}${ext}`;
};

async function copyUnique(bytes: Buffer, targetRoot: string, relTarget: string): Promise<string> {
  const hash = sha256(bytes);
  for (let i = 0; i < 1000; i++) {
    const candidate = candidateOf(relTarget, i);
    const existing = await readInside(targetRoot, candidate);
    if (existing) {
      if (sha256(existing) === hash) return candidate;
      continue;
    }
    if (assertSafeProjectPath(targetRoot, candidate, { allowCreate: true }).exists) continue;
    await writeInside(targetRoot, candidate, bytes, true);
    return candidate;
  }
  throw new Error(`too many colliding files for ${relTarget}`);
}

function extractBibEntries(bib: string): Map<string, string> {
  const entries = new Map<string, string>();
  const re = /@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(bib)) !== null) {
    const start = match.index;
    const key = match[1].trim();
    let depth = 0;
    let i = bib.indexOf('{', start);
    for (; i < bib.length; i++) {
      if (bib[i] === '{') depth++;
      else if (bib[i] === '}' && --depth === 0) break;
    }
    if (depth === 0) {
      entries.set(key, bib.slice(start, i + 1).trim());
      re.lastIndex = i + 1;
    }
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

export async function transferSlideAssets(
  sourceRoot: string,
  targetRoot: string,
  slideHtml: string,
  targetSession?: ProjectSession,
): Promise<TransferResult> {
  const tokens = tokenize(slideHtml);
  const edits: { start: number; end: number; text: string }[] = [];
  const copiedMedia: { from: string; to: string }[] = [];
  const copiedFigures: { from: string; to: string }[] = [];
  const citeKeys = new Set<string>();
  const figureNames = new Set<string>();

  for (const t of tokens) {
    if (t.type !== 'start') continue;
    const attrs = ASSET_ATTRS[t.name] ?? [];
    for (const a of t.attrs) {
      if (a.value === null) continue;
      const decoded = decodeAttr(a.value).trim();
      if ((attrs.includes(a.name) || a.name === 'data-trajectories') && decoded && !/^(?:https?:|data:|blob:|theme\/|brand\/)/i.test(decoded)) {
        const cleanRel = decoded.replace(/[?#].*$/, '');
        const segments = segmentsOf(cleanRel);
        const bytes = segments ? await readInside(sourceRoot, segments.join('/')) : null;
        if (segments && bytes) {
          const relNorm = segments.join('/');
          const copied = await copyUnique(bytes, targetRoot, relNorm);
          copiedMedia.push({ from: relNorm, to: copied });
          if (copied !== relNorm) edits.push({ start: a.start, end: a.end, text: `${a.name}="${copied}${decoded.slice(cleanRel.length)}"` });
        }
      }
      if (t.name === 'cite' && a.name === 'data-key' && decoded) {
        for (const k of decoded.split(',').map((s) => s.trim()).filter(Boolean)) citeKeys.add(k);
      }
      if (a.name === 'data-figure' && /^[\w-]+$/.test(decoded)) {
        const cls = t.attrs.find((x) => x.name === 'class')?.value ?? '';
        if (/(^|\s)tikz(\s|$)/.test(cls)) figureNames.add(decoded);
      }
    }
  }

  const renamedFigures = new Map<string, string>();
  for (const figName of figureNames) {
    const texBytes = await readInside(sourceRoot, `figures/${figName}.tex`);
    const jsBytes = await readInside(sourceRoot, `figures/${figName}.js`);
    if (!texBytes && !jsBytes) continue;
    let tex = texBytes?.toString('utf8') ?? null;
    if (tex !== null) {
      const csvRenames = new Map<string, string>();
      for (const m of tex.matchAll(TABLE)) {
        const csvRel = m[2].trim();
        const csvSegs = segmentsOf(csvRel);
        if (!csvSegs || csvRenames.has(csvRel)) continue;
        const csvBytes = await readInside(sourceRoot, csvSegs.join('/'));
        if (!csvBytes) continue;
        const copiedCsv = await copyUnique(csvBytes, targetRoot, csvSegs.join('/'));
        copiedMedia.push({ from: csvSegs.join('/'), to: copiedCsv });
        if (copiedCsv !== csvRel) csvRenames.set(csvRel, copiedCsv);
      }
      if (csvRenames.size) tex = tex.replace(TABLE, (all, open: string, path: string, close: string) => (csvRenames.has(path.trim()) ? `${open}${csvRenames.get(path.trim())}${close}` : all));
    }
    const figure = jsBytes ? parseFigure(jsBytes.toString('utf8'), figName) : null;
    let targetName: string | null = null;
    for (let i = 0; i < 1000 && targetName === null; i++) {
      const candidate = candidateOf(figName, i);
      const wanted: [string, string | null][] = [
        [`figures/${candidate}.tex`, tex],
        [`figures/${candidate}.js`, figure ? figureScript(candidate, figure) : null],
      ];
      let free = true;
      for (const [rel, text] of wanted) {
        const existing = await readInside(targetRoot, rel);
        if (existing ? text === null || sha256(existing) !== sha256(text) : assertSafeProjectPath(targetRoot, rel, { allowCreate: true }).exists) free = false;
      }
      if (!free) continue;
      targetName = candidate;
      for (const [rel, text] of wanted) {
        if (text === null || (await readInside(targetRoot, rel))) continue;
        await writeInside(targetRoot, rel, text, true);
        copiedFigures.push({ from: `figures/${figName}${extname(rel)}`, to: rel });
      }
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
        await writeInside(targetRoot, 'references.bib', `${dstRaw.trimEnd()}${sepStr}${additions.join('\n\n')}\n`, false);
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
        await writeInside(targetRoot, 'preamble.tex', `${dstRaw.trimEnd()}${sepStr}${additions.join('\n')}\n`, false);
      }
    }
  }

  if (targetSession) {
    if (addedCitations.length || addedMacros.length) targetSession.tex.sourceWritten();
    if (copiedFigures.length || copiedMedia.some((c) => c.to.startsWith('figures/'))) targetSession.figures.changed();
  }

  return { slideHtml: outHtml, copiedMedia, copiedFigures, addedCitations, addedMacros };
}
