import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { decodeAttr, tokenize } from '../../src/editor/tokens.ts';
import { fileInside, segmentsOf } from '../../src/edit/http.ts';
import type { ProjectSession } from '../../src/edit/project.ts';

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

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function copyUniqueFile(sourceFile: string, targetRoot: string, relTarget: string): Promise<string> {
  const bytes = readFileSync(sourceFile);
  const hash = sha256(bytes);
  const ext = extname(relTarget);
  const stem = ext ? relTarget.slice(0, -ext.length) : relTarget;
  const realTarget = await realpath(targetRoot);
  for (let i = 0; i < 1000; i++) {
    const candidate = i === 0 ? relTarget : `${stem}-${i + 1}${ext}`;
    const full = join(realTarget, ...candidate.split('/'));
    if (!full.startsWith(realTarget + sep)) throw new Error('target path escapes folder');
    if (existsSync(full)) {
      if (sha256(readFileSync(full)) === hash) return candidate;
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes);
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
        if (segments) {
          const sourceFile = await fileInside(sourceRoot, segments);
          if (sourceFile) {
            const relNorm = segments.join('/');
            const copied = await copyUniqueFile(sourceFile, targetRoot, relNorm);
            copiedMedia.push({ from: relNorm, to: copied });
            if (copied !== relNorm) {
              const suffix = decoded.slice(cleanRel.length);
              edits.push({ start: a.start, end: a.end, text: `${a.name}="${copied}${suffix}"` });
            }
          }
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
    const texFile = await fileInside(sourceRoot, ['figures', `${figName}.tex`]);
    const jsFile = await fileInside(sourceRoot, ['figures', `${figName}.js`]);
    let targetName = figName;
    if (texFile) {
      const copiedTex = await copyUniqueFile(texFile, targetRoot, `figures/${figName}.tex`);
      targetName = copiedTex.replace(/^figures\//, '').replace(/\.tex$/, '');
      copiedFigures.push({ from: `figures/${figName}.tex`, to: copiedTex });
      const texBody = readFileSync(texFile, 'utf8');
      for (const m of texBody.matchAll(/table(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
        const csvRel = m[1].trim();
        const csvSegs = segmentsOf(csvRel);
        if (!csvSegs) continue;
        const csvSrc = await fileInside(sourceRoot, csvSegs);
        if (csvSrc) {
          const copiedCsv = await copyUniqueFile(csvSrc, targetRoot, csvSegs.join('/'));
          copiedMedia.push({ from: csvSegs.join('/'), to: copiedCsv });
        }
      }
    }
    if (jsFile) {
      const copiedJs = await copyUniqueFile(jsFile, targetRoot, `figures/${targetName}.js`);
      copiedFigures.push({ from: `figures/${figName}.js`, to: copiedJs });
    }
    if (targetName !== figName) renamedFigures.set(figName, targetName);
  }

  if (renamedFigures.size) {
    for (const t of tokens) {
      if (t.type !== 'start') continue;
      for (const a of t.attrs) {
        if (a.name === 'data-figure' && a.value !== null) {
          const decoded = decodeAttr(a.value).trim();
          const renamed = renamedFigures.get(decoded);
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
    const srcBibPath = join(sourceRoot, 'references.bib');
    const dstBibPath = join(targetRoot, 'references.bib');
    if (existsSync(srcBibPath)) {
      const srcEntries = extractBibEntries(readFileSync(srcBibPath, 'utf8'));
      const dstRaw = existsSync(dstBibPath) ? readFileSync(dstBibPath, 'utf8') : '';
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
        writeFileSync(dstBibPath, `${dstRaw.trimEnd()}${sepStr}${additions.join('\n\n')}\n`, 'utf8');
      }
    }
  }

  const addedMacros: string[] = [];
  const srcPreamblePath = join(sourceRoot, 'preamble.tex');
  const dstPreamblePath = join(targetRoot, 'preamble.tex');
  if (existsSync(srcPreamblePath)) {
    const srcDefs = extractMacroDefinitions(readFileSync(srcPreamblePath, 'utf8'));
    if (srcDefs.size) {
      const dstRaw = existsSync(dstPreamblePath) ? readFileSync(dstPreamblePath, 'utf8') : '';
      const dstDefs = extractMacroDefinitions(dstRaw);
      const used = findUsedMacros(outHtml);
      const additions: string[] = [];
      for (const macro of used) {
        if (srcDefs.has(macro) && !dstDefs.has(macro)) {
          additions.push(srcDefs.get(macro)!);
          addedMacros.push(macro);
        }
      }
      if (additions.length) {
        const sepStr = dstRaw.trim().length ? '\n' : '';
        writeFileSync(dstPreamblePath, `${dstRaw.trimEnd()}${sepStr}${additions.join('\n')}\n`, 'utf8');
      }
    }
  }

  if (targetSession) {
    if (addedCitations.length || addedMacros.length) targetSession.tex.sourceWritten();
    if (copiedFigures.length) targetSession.figures.changed();
  }

  return { slideHtml: outHtml, copiedMedia, copiedFigures, addedCitations, addedMacros };
}
