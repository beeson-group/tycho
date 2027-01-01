import { ROLE_FOLDERS } from './layout.mjs';

export const PX_PER_PT = 3.6;
export const PT_PER_BP = 72.27 / 72;
export const WRAPPER = 'beeson-figure';
export const SOURCE = 'beeson-figure-source';
export const PREAMBLE = 'beeson-figure-preamble';
export const STYLE_FILE = 'beeson-tikz.sty';
export const LATEX_ARGS = ['-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', '-file-line-error', '-recorder'];
export const LONG_LINES = { max_print_line: '10000', error_line: '254', half_error_line: '238' };
export const AFTER_PACKAGES = '\\pagestyle{empty}';
export const DVISVGM_ARGS = ['--no-fonts', '--precision=2'];
export const FAILED = 'latex failed without an error in its log';
const SLACK = 0.5;
const TIKZ = ROLE_FOLDERS.tikz;

const latin1 = (bytes) => Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
const SHOWN_SPECIAL = /^\s*(?:color|background|papersize|html:|dvisvgm:(?!\s*img))/i;
const LINK_SPECIAL = /^\s*(?:!|header=|ps:+\s*SDict\b)/i;
const POSTSCRIPT_SPECIAL = /^\s*(?:"|pst?:|psfile=|pdffile=)/i;
const BOX_TRANSFORM = /^ps: gsave currentpoint currentpoint translate (?:(-?[\d.]+) neg rotate|(-?[\d.]+) (-?[\d.]+) scale) neg exch neg exch translate$/;
const BOX_SIZE = /^dvisvgm:bbox ([\d.]+)pt ([\d.]+)pt ([\d.]+)pt transform$/;
const DVI_SIZES = { 132: 8, 137: 8, 139: 44 };
for (const first of [128, 133, 143, 148, 153, 157, 162, 167, 235]) for (const size of [1, 2, 3, 4]) DVI_SIZES[first + size - 1] = size;
function* specialsOf(dvi) {
  for (let at = 15 + dvi[14]; at < dvi.length && dvi[at] !== 248; ) {
    const op = dvi[at++];
    if (op >= 239 && op <= 242) {
      const start = at + op - 238;
      at = start + dvi.subarray(at, start).reduce((length, byte) => length * 256 + byte, 0);
      yield { text: latin1(dvi.subarray(start, at)), start, end: at };
    } else if (op >= 243 && op <= 246) at += op - 228 + dvi[at + op - 230] + dvi[at + op - 229];
    else at += DVI_SIZES[op] ?? 0;
  }
}
export function blankSpecials(dvi) {
  let refused = null;
  for (const { text, start, end } of specialsOf(dvi)) {
    if (SHOWN_SPECIAL.test(text)) continue;
    if (!LINK_SPECIAL.test(text)) refused ??= text;
    dvi.fill(32, start, end);
  }
  return refused;
}
export function applyBoxTransforms(dvi) {
  const specials = [...specialsOf(dvi)];
  const write = ({ start, end }, text) => dvi.set(Array.from(text.padEnd(end - start), (char) => char.charCodeAt(0)), start);
  specials.forEach((special, i) => {
    const [size, restore] = specials.slice(i + 1, i + 3);
    const transform = BOX_TRANSFORM.exec(special.text);
    const box = BOX_SIZE.exec(size?.text);
    if (!transform || !box || restore?.text !== 'ps: grestore' || size.start - special.end !== 2 || restore.start - size.end !== 2) return;
    const [angle, scaleX, scaleY] = transform.slice(1).map(Number);
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const [width, height, depth] = box.slice(1).map(Number);
    const corners = [0, width].flatMap((x) => [-depth, height].map((y) => (transform[1] ? [x * cos - y * sin, x * sin + y * cos] : [x * scaleX, y * scaleY])));
    const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
    const pt = (value) => `${value.toFixed(5)}pt`;
    write(special, `dvisvgm:bbox ${pt(Math.min(...xs))} ${pt(Math.max(...ys))} ${pt(-Math.min(...ys))}`);
    write(size, `dvisvgm:bbox ${pt(Math.max(...xs))} 0pt`);
    write(restore, '');
  });
}
export const needsGhostscript = (dvi) => [...specialsOf(dvi)].some(({ text }) => POSTSCRIPT_SPECIAL.test(text) && !LINK_SPECIAL.test(text));
export const unsupportedIn = (log) => /^Package pgf Warning: (Your graphic driver .+? does not support .+?)\. This/m.exec(log)?.[1] ?? null;
export const refusedSpecial = (text) => `\\special{${text.trim().slice(0, 80)}} is not allowed while tikz/locked.txt is in the talk`;

export function cutPreamble(text) {
  const lines = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const comment = /(?:^|[^\\])(?:\\\\)*%/.exec(line);
    const end = comment ? comment.index + comment[0].length - 1 : line.length;
    const code = line.slice(0, end);
    const begin = code.indexOf('\\begin{document}');
    if (begin >= 0) {
      lines.push(code.slice(0, begin));
      break;
    }
    lines.push(code.replace(/\\documentclass\s*(?:\[[^[\]]*\]\s*)?\{[^{}]*\}/, '') + line.slice(end));
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

const pt = (value) => `${+value.toFixed(4)}pt`;

export function wrapperOf({ mode = 'light', preamble = false, width = null, height = null, scale = 1 } = {}) {
  const lines = [
    '\\documentclass[dvisvgm]{article}',
    '\\usepackage[T1]{fontenc}\\usepackage{lmodern}\\usepackage{tikz,pgfplots}\\pgfplotsset{compat=1.18}',
    `\\usepackage[${mode}]{beeson-tikz}`,
  ];
  lines.push('\\usepackage{amsopn,amsthm}');
  if (preamble) lines.push(`\\input{${PREAMBLE}}`);
  lines.push('\\usepackage{amsmath,amssymb,bm}');
  lines.push(
    AFTER_PACKAGES,
    '\\ifdefined\\figurewidth\\else\\newlength\\figurewidth\\fi\\ifdefined\\figureheight\\else\\newlength\\figureheight\\fi',
    `\\setlength\\figurewidth{${pt(width ?? 240)}}\\setlength\\figureheight{${pt(height ?? 207)}}`,
  );
  const size = [width !== null && 'width=\\figurewidth', height !== null && 'height=\\figureheight'].filter(Boolean);
  if (size.length) lines.push(`\\pgfplotsset{${size.join(', ')}}`);
  if (scale !== 1) lines.push(`\\tikzset{every picture/.append style={scale=${+scale.toFixed(5)}}}`);
  lines.push(`\\begin{document}\\color{ink}\\input{${SOURCE}}\\end{document}`);
  return `${lines.join('\n')}\n`;
}

export function finishSvg(svg, prefix, factor = 1) {
  let text = svg
    .slice(svg.search(/<svg\b/))
    .trim()
    .replace(/(\s)id=(['"])/g, `$1id=$2${prefix}`)
    .replace(/(\shref|\sxlink:href)=(['"])#/g, `$1=$2#${prefix}`)
    .replace(/url\(#/g, `url(#${prefix}`);
  const root = /<svg\b[^>]*>/.exec(text)[0];
  const size = (key) => Math.round(parseFloat(new RegExp(`\\s${key}=['"]([\\d.]+)`).exec(root)[1]) * PT_PER_BP * PX_PER_PT * factor * 100) / 100;
  const width = size('width');
  const height = size('height');
  text = text.replace(root, root.replace(/(\swidth=)(['"])[^'"]*\2/, `$1'${width}'`).replace(/(\sheight=)(['"])[^'"]*\2/, `$1'${height}'`));
  const parts = [...new Set([...text.matchAll(/\sdata-part=['"]([^'"]*)['"]/g)].map((match) => match[1]))];
  return { svg: text, width, height, parts };
}

const axes = (source) => source.replace(/(^|[^\\])%.*$/gm, '$1').match(/\\begin\{(axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis|ternaryaxis|smithchart)\}/g)?.length ?? 0;

export const UNREAD = /not found|can't find|could not (?:read|open|find)/i;
export function errorsOf(log, { name, localOf, texts, lock = null }) {
  const located = [...log.matchAll(/^(.*?\.\w+):(\d+): (.*)$/gm)].map(([, path, line, message]) => ({ path, line: Number(line), message })).slice(-20);
  let errors = located.filter((error) => !/^Emergency stop/.test(error.message));
  if (!errors.length) {
    const stop = located.find((error) => /^Emergency stop/.test(error.message));
    errors = [{ path: stop?.path ?? `${WRAPPER}.tex`, line: stop?.line ?? null, message: /^! (.*)$/m.exec(log)?.[1] ?? FAILED }];
  }
  const source = `${TIKZ}/${name}.tex`;
  return errors.map(({ path, line, message: said }) => {
    const message = said.trim().replace(/\.$/, '');
    const base = path.split(/[\\/]/).pop();
    let file;
    if (base === `${SOURCE}.tex`) file = source;
    else if (base === `${PREAMBLE}.tex`) file = 'preamble.tex';
    else if (base === `${WRAPPER}.tex`) {
      file = (texts[WRAPPER].split('\n')[line - 1] ?? '').includes(PREAMBLE) ? 'preamble.tex' : source;
      line = null;
    } else {
      file = localOf(path) ?? base;
    }
    const missing = /File `([^']+)' not found/.exec(message)?.[1].replace(/\.\w+$/, '');
    const text = { [source]: texts[SOURCE], 'preamble.tex': texts[PREAMBLE] }[file];
    if (line === null && missing && text) {
      const at = text.split('\n').findIndex((code) => code.replace(/(^|[^\\])%[\s\S]*$/, '$1').includes(missing));
      if (at >= 0) line = at + 1;
    }
    return { file, line, message: lock && UNREAD.test(message) ? `${message}. ${lock}` : message };
  });
}

export function sizeOfSvg(svg) {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  const size = (key) => parseFloat(new RegExp(`\\s${key}=['"]([\\d.]+)`).exec(root)?.[1]) * PT_PER_BP;
  return { width: size('width'), height: size('height') };
}

export async function fitFigure({ source, box = {}, pass }) {
  const target = { width: box.width != null ? box.width / PX_PER_PT : null, height: box.height != null ? box.height / PX_PER_PT : null };
  const boxed = target.width !== null || target.height !== null;
  let fit = {};
  let out;
  if (boxed && axes(source) === 1) {
    fit = { ...target };
    out = await pass('light', fit);
    if (out.errors) return out;
    if (['width', 'height'].some((key) => target[key] !== null && Math.abs(out[key] - target[key]) * PX_PER_PT > SLACK)) {
      for (const key of ['width', 'height']) if (target[key] !== null) fit[key] = Math.max(10, fit[key] - (out[key] - target[key]));
      out = await pass('light', fit);
    }
  } else {
    out = await pass('light', fit);
    if (boxed && !out.errors) {
      const first = out;
      const keys = ['width', 'height'].filter((key) => target[key] !== null && first[key] > 0);
      const gaps = (out) => keys.map((key) => (target[key] - out[key]) * PX_PER_PT);
      const missed = (out) => Math.min(...gaps(out).map(Math.abs)) > SLACK || Math.min(...gaps(out)) < -SLACK;
      const scale = keys.length ? Math.min(...keys.map((key) => target[key] / first[key])) : 1;
      if (Math.abs(scale - 1) > 1e-3) {
        fit = { scale };
        out = await pass('light', fit);
        if (!out.errors && missed(out)) {
          const scales = keys
            .map((key) => {
              const b = (out[key] - first[key]) / (scale - 1);
              return b > 0 ? 1 + (target[key] - first[key]) / b : scale * (target[key] / out[key]);
            });
          const corrected = Math.max(0.01, Math.min(...scales));
          if (Math.abs(corrected - scale) > 1e-4) {
            fit = { scale: corrected };
            out = await pass('light', fit);
          }
        }
      }
    }
  }
  if (out.errors) return out;
  const shrink = ['width', 'height'].filter((key) => target[key] !== null && (out[key] - target[key]) * PX_PER_PT > SLACK).map((key) => target[key] / out[key]);
  const factor = shrink.length ? Math.floor(Math.min(...shrink) * 1e4) / 1e4 : 1;
  const dark = await pass('dark', fit);
  if (dark.errors) return dark;
  return { light: out.svg, dark: dark.svg, factor, inputs: out.inputs };
}
