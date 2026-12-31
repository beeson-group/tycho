import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import type { Badge } from './people.ts';

const SIZE = 88;
const CELLS = 12;
const GROUND = 240;
const NEAR = 8;

const CSS = `
.beeson-person, .beeson-edit-titlebar .right button.beeson-person { box-sizing: border-box; display: inline-flex; flex: none; align-items: center; justify-content: center; width: 22px; min-width: 0; height: 22px; padding: 0; border-radius: 50%; background: var(--person-picture, var(--tone)); color: var(--person-letters, var(--ink)); box-shadow: 0 0 0 var(--person-ring, 0px) var(--tone); }
`;

const asked = new Map<string, string>();
const rules = new Map<string, string>();

function isUploaded(image: HTMLImageElement): boolean {
  const canvas = make('canvas');
  canvas.width = CELLS;
  canvas.height = CELLS + 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  if (!pen) return false;
  pen.fillStyle = `rgb(${GROUND}, ${GROUND}, ${GROUND})`;
  pen.fillRect(0, CELLS, CELLS, 1);
  pen.imageSmoothingEnabled = false;
  pen.drawImage(image, 0, 0, CELLS, CELLS);
  const { data } = pen.getImageData(0, 0, CELLS, CELLS + 1);
  const cells = Array.from({ length: CELLS * (CELLS + 1) }, (_, i) => data.subarray(4 * i, 4 * i + 4));
  const same = (a: ArrayLike<number>, b: ArrayLike<number>) => [0, 1, 2, 3].every((i) => Math.abs(a[i] - b[i]) <= NEAR);
  const isGround = (cell: ArrayLike<number>) => same(cell, [GROUND, GROUND, GROUND, 255]);
  const readable = cells.splice(CELLS * CELLS).every(isGround);
  const squares = cells.filter((cell) => !isGround(cell));
  const inMargin = cells.some((cell, i) => !isGround(cell) && [0, CELLS - 1].some((edge) => i % CELLS === edge || Math.floor(i / CELLS) === edge));
  return readable && (inMargin || !squares.every((cell) => same(cell, squares[0])));
}

async function pictureOf(avatarUrl: string): Promise<string | null> {
  try {
    const url = new URL(avatarUrl);
    url.searchParams.set('s', String(SIZE));
    const answer = await fetch(url);
    if (!answer.ok) return null;
    const image = new Image();
    image.src = URL.createObjectURL(await answer.blob());
    await image.decode();
    return isUploaded(image) ? image.src : null;
  } catch {
    return null;
  }
}

async function load(client: Client, person: string): Promise<void> {
  const url = client.known.find((p) => p.person === person)?.avatarUrl;
  if (!url || asked.get(person) === url) return;
  asked.set(person, url);
  const picture = await pictureOf(url);
  if (asked.get(person) !== url) return;
  rules.set(person, picture ? `.beeson-person[data-person="${person}"] { --person-picture: #fff url("${picture}") center / cover; --person-letters: transparent; --person-ring: var(--person-frame); }` : '');
  style('pictures', '');
  document.getElementById('beeson-session-pictures')!.textContent = [...rules.values()].join('\n');
}

export function dress(client: Client, el: HTMLElement, person: string, look: Badge): void {
  style('people-marks', CSS);
  el.classList.add('beeson-person');
  el.dataset.person = person;
  el.style.setProperty('--tone', look.tone);
  el.style.setProperty('--ink', look.ink);
  if (el.textContent !== look.initials) el.textContent = look.initials;
  void load(client, person);
}
