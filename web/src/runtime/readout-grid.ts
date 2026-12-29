import { fixedChars, formatFixed, type FixedFormat } from './fixed.js';
import { plainLabel, writeLabel } from './math.js';
import { partStyle } from './tokens.js';

const CELL = 190;
const GAP = 24;

export const GRID_CSS = `
.rgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, ${CELL}px), 200px)); gap: 2px ${GAP}px; margin: 0; }
.rgrid.stack { grid-template-columns: minmax(0, 1fr); gap: 0; }
@container (max-width: 380px) { .rgrid.stack > div { flex-direction: column; align-items: flex-start; gap: 0; } .rgrid.stack .text dd { max-width: 100%; } }
.rgrid[hidden] { display: none; }
.rgrid > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; min-height: 24px; }
.rgrid.stack > div { min-height: 20px; }
.rgrid dt { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--dim); font-size: 12px; white-space: nowrap; }
.rgrid dt > span { overflow: hidden; text-overflow: ellipsis; }
.rgrid dt span[data-alt] { display: inline-flex; flex-direction: column; }
.rgrid dt span[data-alt]::after { content: attr(data-alt); height: 0; overflow: hidden; visibility: hidden; white-space: pre; }
.rgrid dt > tycho-info { margin: -4px 0; }
.rgrid dd { display: flex; flex: none; margin: 0; white-space: nowrap; }
.rgrid b { display: block; height: 1.25em; overflow: visible; font-size: 13px; font-weight: 500; line-height: 1.25; text-align: right; white-space: pre;
  font-variant-numeric: lining-nums tabular-nums; }
.rgrid b.error { color: var(--error); }
.rgrid:not(.stack, [hidden]):has(> .long) { display: flex; flex-wrap: wrap; }
.rgrid:not(.stack) > div:not(.long) { flex: 0 1 200px; }
.rgrid:not(.stack) > .long dt { display: none; }
.rgrid .long dt { flex: none; }
.rgrid .long dd { display: grid; flex: initial; }
.rgrid .long b { grid-area: 1 / 1; height: auto; text-align: left; white-space: pre-wrap; }
@container (max-width: 360px) { .rgrid .long b { max-width: 270px; } }
.rgrid .long [aria-hidden] { visibility: hidden; }
.rgrid .text dd { max-width: calc(100% - 12px); }
.rgrid .text b { overflow: hidden; text-overflow: ellipsis; }
`;

export interface GridCell {
  root: HTMLDivElement;
  label: HTMLElement;
  value: HTMLElement;
}

export function gridList(stack: boolean): HTMLElement {
  const list = document.createElement('dl');
  list.className = stack ? 'rgrid stack' : 'rgrid';
  return list;
}

export function gridCell(label: string, unit: string, units: readonly string[] = []): GridCell {
  const root = document.createElement('div');
  const dt = document.createElement('dt');
  const name = document.createElement('span');
  const others = units.filter((u) => u !== unit);
  if (others.length === 0) writeLabel(name, unit === '' ? label : `${label} [${unit}]`);
  else {
    const [quantity, switched] = [document.createElement('span'), document.createElement('span')];
    writeLabel(quantity, `${label} `);
    switched.textContent = `[${unit}]`;
    switched.dataset.alt = others.map((u) => `[${u}]`).join('\n');
    name.append(quantity, switched);
  }
  dt.appendChild(name);
  const dd = document.createElement('dd');
  const value = document.createElement('b');
  dd.appendChild(value);
  root.append(dt, dd);
  return { root, label: dt, value };
}

export function reserveChars(value: HTMLElement, chars: number): void {
  value.style.width = `${chars}ch`;
}

export function reserveText(value: HTMLElement, longest: string | null): void {
  if (longest === null) return;
  const place = document.createElement('b');
  place.setAttribute('aria-hidden', 'true');
  writeLabel(place, longest);
  value.after(place);
  value.closest('div')!.classList.add('long');
}

/**
 * An item of a {@link TychoReadoutsElement}, i.e. one cell of the grid with a label and a value.
 *
 * The label is written with its `unit` in square brackets, as in `Period [TU]`, and followed by an info icon when the item has `info`. A number is written in the format `format`, and the cell
 * of the value is given the width of {@link fixedChars} of the format. A value that is text, e.g. `none`, is given a width of `chars`
 * characters, which is the length of the longest text of the item. A text wider than its cell is cut off with an ellipsis. The whole
 * text is shown in the tooltip of the value.
 */
export interface ReadoutItem {
  /** The name by which the value of the item is set with {@link TychoReadoutsElement.set}. */
  key: string;
  label: string;
  unit?: string;
  /** The units that `unit` may be switched between, e.g. `['TU', 'days']`, so that the label keeps the width of the longest one. */
  units?: readonly string[];
  format?: FixedFormat;
  chars?: number;
  /** The explanation of the label, shown in the tooltip of an info icon beside the label. */
  info?: string;
}

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

/**
 * The class of the `<tycho-readouts>` element, a grid of readouts with a label and a value in each cell. A page gives the items once,
 * with {@link TychoReadoutsElement.items}, and then sets only their values, with {@link TychoReadoutsElement.set}. The cells keep their
 * places and their widths when the values change, and a value is never wrapped onto a second line. The cells are placed in columns of
 * about 200 px, as many as fit in the width of the element, in one column with the attribute `stack`, or in at most the count of columns
 * given by the attribute `columns`, which share the width of the element. These columns are at least 190 px wide, and fewer columns are
 * used in an element too narrow for them.
 *
 * @example
 * ```js
 * const readouts = document.createElement('tycho-readouts');
 * readouts.items = [
 *   { key: 'jacobi', label: 'Jacobi constant', format: { decimals: 5 } },
 *   { key: 'period', label: 'Period', unit: 'TU', format: { decimals: 4, integers: 2 } },
 *   { key: 'closure', label: 'Closure', format: { digits: 2 } },
 *   { key: 'impact', label: 'Impact', chars: 4 },
 * ];
 * card.append(readouts);
 * readouts.set('jacobi', 3.14205);
 * readouts.set('impact', 'none');
 * ```
 */
export class TychoReadoutsElement extends Base {
  private list: HTMLElement | null = null;
  private cells = new Map<string, { item: ReadoutItem; cell: GridCell }>();
  private shown: readonly ReadoutItem[] = [];

  /** The items of the grid, in the order of its cells. Setting them builds the cells anew, each with an empty value that keeps its width. */
  get items(): readonly ReadoutItem[] {
    return this.shown;
  }

  set items(items: readonly ReadoutItem[]) {
    this.shown = [...items];
    const list = this.ensureList();
    this.cells.clear();
    list.replaceChildren();
    for (const item of this.shown) {
      const cell = gridCell(item.label, item.unit ?? '', item.units);
      reserveChars(cell.value, item.format !== undefined ? fixedChars(item.format) : (item.chars ?? 1));
      writeLabel(cell.value, item.format !== undefined ? formatFixed(NaN, item.format) : '');
      cell.root.dataset.key = item.key;
      cell.root.classList.toggle('text', item.format === undefined);
      if (item.info !== undefined) {
        const info = document.createElement('tycho-info');
        info.setAttribute('text', item.info);
        info.setAttribute('label', `About ${plainLabel(item.label)}`);
        cell.label.appendChild(info);
      }
      this.cells.set(item.key, { item, cell });
      list.appendChild(cell.root);
    }
  }

  /**
   * Sets the value of the item `key`. A number is written in the format of the item, and text is written as a label, with symbols between dollar signs. With
   * `error`, the value is shown in the color of errors, e.g. for a propagation that failed.
   */
  set(key: string, value: number | string, error = false): void {
    const entry = this.cells.get(key);
    if (entry === undefined) throw new Error(`tycho-readouts does not have an item ${JSON.stringify(key)}`);
    const number = typeof value === 'number' && entry.item.format !== undefined ? formatFixed(value, entry.item.format) : null;
    const text = number ?? String(value);
    const title = number === null ? plainLabel(text) : '';
    writeLabel(entry.cell.value, text);
    if (entry.cell.value.title !== title) entry.cell.value.title = title;
    entry.cell.root.classList.toggle('text', number === null);
    entry.cell.value.classList.toggle('error', error);
  }

  connectedCallback(): void {
    this.ensureList();
  }

  static get observedAttributes(): string[] {
    return ['stack', 'columns'];
  }

  attributeChangedCallback(): void {
    if (this.list !== null) this.applyLayout(this.list);
  }

  private applyLayout(list: HTMLElement): void {
    list.classList.toggle('stack', this.hasAttribute('stack'));
    const columns = Number(this.getAttribute('columns'));
    const share = `(100% - ${(columns - 1) * GAP}px) / ${columns}`;
    list.style.gridTemplateColumns = Number.isInteger(columns) && columns > 0 ? `repeat(auto-fill, minmax(min(100%, max(${CELL}px, ${share})), 1fr))` : '';
  }

  private ensureList(): HTMLElement {
    if (this.list !== null) return this.list;
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    this.list = gridList(this.hasAttribute('stack'));
    this.applyLayout(this.list);
    root.append(partStyle(`:host { display: block; font-size: 13px; line-height: 1.4; }\n${GRID_CSS}`), this.list);
    return this.list;
  }
}
