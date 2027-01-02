import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLE_FOLDERS } from '../../src/layout.mjs';
import { paperText, parsePaper, slideSizeOf, type Paper } from '../../src/paper.ts';

export const POSTERS = ['better', 'manifolds'] as const;
export type PosterTemplate = (typeof POSTERS)[number];
export type NewPoster = { template: PosterTemplate; paper: Paper };
type Size = { width: number; height: number };
type Scene = { x: number; y: number; unit: number };

const DEFAULT_PAPER = '48in 36in';
const UNIT_OF_FILE = 5000;
const MASS_RATIO = 0.01215;
const QR = 200;
const LOGO = { width: 400, height: 84 };
const MOTION = String.raw`\[\begin{aligned}\ddot x-2\dot y&=-\partial_x\tilde U\\ \ddot y+2\dot x&=-\partial_y\tilde U\end{aligned}\]`;
const AUTHORS = ['Jannik Gräbner, Jack Sydney Schwartz, Claudio Vestini', 'J. Gräbner, J. S. Schwartz, C. Vestini'];

export const isPosterTemplate = (value: unknown): value is PosterTemplate => POSTERS.includes(value as PosterTemplate);
export const posterPaper = (value: unknown): Paper | null => parsePaper(value === undefined ? DEFAULT_PAPER : String(value));

const at = (x: number, y: number, width?: number, height?: number): string =>
  `style="translate: ${Math.round(x)}px ${Math.round(y)}px${width ? `; width: ${Math.round(width)}px` : ''}${height ? `; height: ${Math.round(height)}px` : ''}"`;

const ASPECT = { potential: 3383 / 871, computation: 1352 / 1230, 'manifolds-3d': 1532 / 2073 };

const picture = (file: string, x: number, y: number, width: number, height: number, attrs = ''): string => `<img src="${ROLE_FOLDERS.image}/${file}" alt=""${attrs} ${at(x, y, width, height)}>`;

const inBothModes = (name: string, x: number, y: number, width: number, height: number, attrs = ''): string =>
  ['light', 'dark'].map((mode) => picture(name.replaceAll('*', mode), x, y, width, height, ` class="for-${mode}"${attrs}`)).join('\n  ');

const rule = (x: number, y: number, width: number): string => `<svg class="line" width="${Math.round(width)}" height="1" ${at(x, y)}><line x1="0" y1="0" x2="${Math.round(width)}" y2="0"></line></svg>`;

const labels = ({ x, y, unit }: Scene): string[] => {
  const label = (text: string, px: number, py: number, left: number, tone = '') => `<p${tone} ${at(x + unit * px - left, y - unit * py - 25)}>${text}</p>`;
  return [
    label('Earth', -MASS_RATIO, -0.07, 47),
    label('Moon', 1.085, 0, 0),
    label(String.raw`\(W^u\)`, 0.5, 0.372, 30, ' class="tone-accent"'),
    label(String.raw`\(W^s\)`, 0.5, -0.372, 30, ' class="tone-violet"'),
  ];
};

const foot = ({ width, height }: Size, margin: number): string[] => {
  const upright = height > width;
  const qr = upright ? QR * 0.85 : QR;
  return [
    `<div class="qr with-logo" data-qr="https://tycho.talk" ${at(margin, height - margin - qr, qr)}></div>`,
    `<p ${at(margin + qr + 30, height - margin - qr / 2 - 50)}>${AUTHORS[upright ? 1 : 0]}<br>Princeton University</p>`,
  ];
};

const motion = ({ x, y, unit }: Scene): string => `<div class="math" ${at(x + unit * 0.14, y - 64)}>${MOTION}</div>`;

const LAYOUTS: Record<PosterTemplate, (size: Size) => { scene: Scene; margin: number; body: string[] }> = {
  better: ({ width, height }) => {
    const upright = height > width;
    const unit = upright ? (width - 230) / 1.805 : 900 * Math.min(1, height / 1440);
    const margin = upright ? 60 : 70;
    const scene = { x: margin + 0.72 * unit, y: height * (upright ? 0.56 : 0.54), unit };
    return { scene, margin, body: [`<h1 ${at(margin, 60, width - 2 * margin)}>Invariant manifolds shadow the cislunar domain</h1>`, ...labels(scene), motion(scene)] };
  },
  manifolds: ({ width, height }) => {
    const upright = height > width;
    const margin = upright ? 50 : 70;
    const k = upright ? width / 1358 : height / 1440;
    const scene = upright ? { x: 490 * k, y: 850, unit: 690 * k } : { x: 420, y: 825 * k, unit: 665 * Math.min(k, 1) };
    const gap = 24;
    const column = upright ? (width - 2 * margin - 2 * gap) / 3 : 520;
    const places = upright ? [0, 1, 2].map((i) => ({ x: margin + i * (column + gap), y: 1335 })) : [70, 395, 850].map((y) => ({ x: width - column - margin, y: y * k }));
    const figure = (i: number, title: string, body: (x: number, y: number) => string[]) => {
      const { x, y } = places[i];
      return [rule(x, y, column), `<h3 ${at(x, y + 16, column)}>${title}</h3>`, ...body(x, y + 78)];
    };
    const tall = (wide: number, high: number) => (upright ? high : wide * k);
    const inside = (aspect: number, x: number, y: number, high: number): [number, number, number, number] => {
      const wide = Math.min(high * aspect, column);
      return [x + (column - wide) / 2, y + (high - wide / aspect) / 2, wide, wide / aspect];
    };
    const formula = (text: string, x: number, y: number) => `<div class="math center" ${at(x, y, column)}>\\[${text}\\]</div>`;
    return {
      scene,
      margin,
      body: [
        `<h1 ${at(margin, 60, upright ? width - 2 * margin : width - column - 3 * margin)}>Invariant Manifolds<br>in the Cislunar<br>Domain</h1>`,
        ...labels(scene),
        `<p ${at(scene.x + scene.unit * (upright ? 0.9 : 0.86), scene.y + scene.unit * 0.46 - 25)}>\\(-2\\tilde U\\lt C\\)</p>`,
        motion(scene),
        ...figure(0, 'Effective potential', (x, y) => [
          picture('potential.webp', ...inside(ASPECT.potential, x, y, tall(134, 100))),
          formula(String.raw`U_g${upright ? String.raw`\hspace{1.3em}` : String.raw`\hspace{2.2em}`}+\enspace U_c${upright ? String.raw`\hspace{1.1em}` : String.raw`\hspace{2em}`}=\enspace\tilde U`, x, y + tall(134, 100) + 8),
        ]),
        ...figure(1, 'Manifold computation', (x, y) => [
          inBothModes('computation-*.webp', ...inside(ASPECT.computation, x, y, tall(255, 215))),
          formula(String.raw`M\boldsymbol e^{s}=\lambda^{-1}\boldsymbol e^{s},\enspace M\boldsymbol e^{u}=\lambda\,\boldsymbol e^{u}`, x, y + tall(255, 215) + 12),
        ]),
        ...figure(2, String.raw`Manifolds in \((x,y,\dot y)\)`, (x, y) => [picture('manifolds-3d.webp', ...inside(ASPECT['manifolds-3d'], x, y, tall(370, 330)))]),
      ],
    };
  },
};

type Slide = { html: string; scene: Scene; size: Size };

export function posterSlide({ template, paper }: NewPoster, logo: string | null | undefined): Slide {
  const size = slideSizeOf(paper);
  const { scene, margin, body } = LAYOUTS[template](size);
  const place = at(size.width - margin - LOGO.width, size.height - margin - LOGO.height + 12, LOGO.width, LOGO.height).replace(/"$/, '; object-fit: contain; object-position: right bottom"');
  const logos = logo === null ? [] : logo === undefined ? ['light', 'dark'].map((mode) => `<img src="brand/lockup-${mode}.png" alt="" class="for-${mode}" ${place}>`) : [`<img src="${logo}" alt="" ${place}>`];
  const html = `<section>\n  ${[inBothModes('manifolds-*.svg', 0, 0, size.width, size.height, ' data-locked'), ...body, ...foot(size, margin), ...logos].join('\n  ')}\n</section>`;
  return { html, scene, size };
}

export const bodyTag = (paper: Paper): string => `<body data-paper="${paperText(paper)}">`;

export function placeFigures(repoRoot: string, targetDir: string, { html, scene, size: { width, height } }: Slide): void {
  mkdirSync(join(targetDir, ROLE_FOLDERS.image), { recursive: true });
  const k = UNIT_OF_FILE / scene.unit;
  const box = [-scene.x * k, -scene.y * k, width * k, height * k].map(Math.round).join(' ');
  for (const [, file] of html.matchAll(new RegExp(`src="(${ROLE_FOLDERS.image}/[^"/]+)"`, 'g'))) {
    const bytes = readFileSync(join(repoRoot, file));
    const placed = file.endsWith('.svg') ? bytes.toString('utf8').replace(/viewBox="[^"]*"/, `width="${width}" height="${height}" viewBox="${box}"`) : bytes;
    writeFileSync(join(targetDir, file), placed);
  }
}
