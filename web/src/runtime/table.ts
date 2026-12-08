import { fixedChars, formatFixed, type FixedFormat } from './fixed.js';
import { icon, type IconName } from './icons.js';
import { partStyle } from './tokens.js';

/**
 * A column of a {@link TychoTableElement}. The label is written with its unit in square brackets, as in `T [TU]`. A number is written in
 * the format `format`, and a value that is text, e.g. `JPL`, is given a width of `chars` characters. A column is shown at first unless
 * `shown` is `false`. In the chooser of Columns, a new line of chips is started at each column whose `group` differs from the `group` of
 * the column before it, e.g. one line for the positions and one for the velocities.
 */
export interface TableColumn {
  key: string;
  label: string;
  format?: FixedFormat;
  chars?: number;
  shown?: boolean;
  group?: string;
}

/** A row of a {@link TychoTableElement}, with its values by the key of their column and the color of the bar at its left edge. */
export interface TableRow {
  id: string;
  values: Readonly<Record<string, number | string>>;
  color?: string;
}

/** The action of every row of a {@link TychoTableElement}, drawn as a button with an icon and a label at the right end of the row. */
export interface TableAction {
  icon: IconName;
  label: string;
}

/** The detail of the events `tycho-select` and `tycho-action` of a {@link TychoTableElement}, with the row that was selected or acted on. */
export interface TableRowDetail {
  id: string;
  row: TableRow;
}

/** The detail of the event `tycho-columns` of a {@link TychoTableElement}, with the keys of the shown columns in their order. */
export interface TableColumnsDetail {
  shown: string[];
}

/** The regions of a panel taken by its tool strip and by its legend, measured in pixels from the top left corner of the panel, for a docked {@link TychoTableElement}. `legend` is the room from the left edge of the panel to the right edge of the legend at the bottom left, with the gap, and 0 while no legend is shown. */
export interface TableClearance {
  top: number;
  left: number;
  legend: number;
}

const HEAD_PX = 30;
const THEAD_PX = 24;
const MOST_ROWS = 7;
const FEWEST_ROWS = 3;
const FEWEST_PX_BESIDE_LEGEND = 320;
const PAD_PX = 10;
const ACTION_PX = 30;
const OVERSCAN = 6;
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const CSS = `
:host { --row: 22px; --gutter: 0px; position: relative; box-sizing: border-box; display: flex; flex-direction: column; min-width: min(100%, 220px);
  max-height: var(--tycho-table-height, 320px); border: 1px solid var(--line); border-radius: 6px; background: var(--bg); font-size: 12px;
  line-height: 1.4; -webkit-tap-highlight-color: transparent; }
@media (pointer: coarse) { :host { --row: 28px; } }
:host([hidden]) { display: none; }
:host([dock="right"]) { position: absolute; right: 6px; top: calc(var(--header-height, 30px) + 6px); z-index: 3; max-height: calc(100% - var(--header-height, 30px) - 12px); }
:host([dock="bottom"]) { position: absolute; right: 0; bottom: 0; z-index: 3; max-height: none; border-width: 1px 0 0 1px; border-radius: 6px 0 0 0; }
:host([gutter]) { border: 0; background: none; pointer-events: none; }
:host([gutter]) .hd, :host([gutter]) .sc, :host([gutter]) .menu { pointer-events: auto; background: var(--bg); }
:host([gutter]) .hd { border-top: 1px solid var(--line); border-left: 1px solid var(--line); border-top-left-radius: 6px; }
:host([gutter]) .sc { border-left: 1px solid var(--line); }
* { box-sizing: border-box; }
svg.i { width: 16px; height: 16px; flex: none; }
button { font: inherit; color: inherit; }
.hd { display: flex; align-items: center; gap: 6px; flex: none; height: ${HEAD_PX}px; margin-left: var(--gutter); padding: 0 3px 0 8px; border-bottom: 1px solid var(--line);
  color: var(--dim); white-space: nowrap; }
.cap { overflow: hidden; text-overflow: ellipsis; }
.cols { display: inline-flex; align-items: center; gap: 4px; flex: none; height: 24px; margin-left: auto; padding: 0 5px 0 8px; border: 1px solid var(--line);
  border-radius: 4px; background: var(--surface); cursor: pointer; }
.cols[hidden] { display: none; }
.cols:hover { border-color: var(--dim); }
.cols[aria-expanded="true"] { border-color: var(--interaction); color: var(--interaction); }
.menu { position: absolute; z-index: 4; right: 4px; top: ${HEAD_PX + 3}px; display: flex; flex-direction: column; gap: 4px; width: max-content;
  max-height: calc(100% - ${HEAD_PX + 7}px); overflow: auto; padding: 6px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--bg); box-shadow: 0 4px 12px light-dark(#0002, #0006); }
.menu[hidden] { display: none; }
.line { display: flex; flex-wrap: wrap; gap: 4px; max-width: 300px; }
.chip { height: 26px; padding: 0 10px; border: 1px solid var(--line); border-radius: 13px; background: none; color: var(--dim); white-space: nowrap; cursor: pointer; }
@media (pointer: coarse) { .chip { height: 32px; border-radius: 16px; } }
.chip[aria-pressed="true"] { border-color: var(--interaction); color: var(--interaction); }
.cols:focus-visible, .chip:focus-visible, .act:focus-visible { outline: 2px solid var(--interaction); outline-offset: -2px; }
.sc { position: relative; flex: 1; min-height: 0; margin-left: var(--gutter); overflow: auto; overscroll-behavior: contain; outline: 0; border-radius: 0 0 5px 5px; }
:host([dock="bottom"]) .sc { border-radius: 0; }
.sc:focus-visible { box-shadow: inset 0 0 0 2px var(--interaction); }
table { border-collapse: separate; border-spacing: 0; table-layout: fixed; }
th, td { height: var(--row); padding: 0 8px 0 2px; overflow: hidden; text-align: right; white-space: pre; font-weight: 400;
  font-variant-numeric: lining-nums tabular-nums; }
thead th { position: sticky; top: 0; z-index: 2; height: ${THEAD_PX}px; border-bottom: 1px solid var(--line); background: var(--bg); color: var(--dim); font-size: 11px;
  white-space: nowrap; text-overflow: ellipsis; }
tr > :first-child { position: sticky; left: 0; z-index: 1; padding-left: 10px; text-align: left; background: var(--bg); }
thead tr > :first-child { z-index: 3; }
td { background: var(--bg); }
tbody tr[data-id] { cursor: pointer; }
tbody tr[data-id] > :first-child { box-shadow: inset 3px 0 var(--rc, transparent); }
@media (hover: hover) { tbody tr[data-id]:hover > * { background: color-mix(in srgb, var(--fg) 7%, var(--bg)); } }
tbody tr.sel > *, tbody tr.sel:hover > * { background: color-mix(in srgb, var(--fg) 16%, var(--bg)); }
tr > .ac { position: sticky; right: 0; z-index: 1; padding: 0 3px; text-align: center; }
thead tr > .ac { z-index: 3; }
.act { display: inline-grid; place-items: center; width: 24px; height: 20px; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--dim);
  vertical-align: middle; cursor: pointer; }
@media (pointer: coarse) { .act { height: 24px; } }
.act:hover { color: var(--fg); background: var(--surface); }
tr.spacer > td { height: auto; padding: 0; border: 0; background: none; }
`;

function charsOf(column: TableColumn): number {
  const value = column.format !== undefined ? fixedChars(column.format) : (column.chars ?? 4);
  return Math.max(value, Math.ceil(0.92 * [...column.label].length));
}

function written(column: TableColumn, value: number | string | undefined): string {
  if (typeof value === 'number' && column.format !== undefined) return formatFixed(value, column.format);
  return value === undefined ? '' : String(value);
}

/**
 * The class of the `<tycho-table>` element, the one Table of the pages and the tools of TyCHO. Its columns are set once with
 * {@link TychoTableElement.columns}, and its rows with {@link TychoTableElement.rows}. The first column stays in place while the others
 * scroll sideways. Every cell of a column has one width, since a number is written in the fixed format of its column. Only the rows in
 * sight are drawn, hence a table of a few thousand rows scrolls smoothly on a slow phone.
 *
 * The button Columns in the header of the table opens a chip for every column but the first, in lines given by the `group` of the
 * columns. A chip of a shown column is drawn with its outline and its text in the color of interaction, and a click on a chip shows or
 * hides its column. The chips keep their places when one is clicked. A hidden column does not take any space: the table is as wide as
 * its shown columns, up to {@link TychoTableElement.maxWidth}.
 *
 * Each row is drawn with a bar at its left edge in its `color`. A row is selected by a click or a tap, and the selected row is drawn on a
 * gray background. While the table has the focus, a row is selected with the arrow keys, Page Up, Page Down, Home, and End. A row may be
 * given an action, e.g. a bin that deletes it. A `CustomEvent` with `bubbles` and `composed` is fired for each of these: `tycho-select`
 * and `tycho-action` with a {@link TableRowDetail}, and `tycho-columns` with a {@link TableColumnsDetail}. An event is not fired when a
 * row is selected through {@link TychoTableElement.selected}.
 *
 * A table is placed in a panel of a `<tycho-viewer>` with {@link TychoViewerElement.setTable}, and its attribute `dock` gives its place.
 * With `right`, the table is placed at the right edge of the panel, below its header. With `bottom`, the table is docked to the bottom
 * right corner of the panel, it grows to the left as columns are shown, and it is as wide as the panel when its shown columns fill it. It then has as many rows as fit below
 * the tool strip of the panel, the element with the attribute `data-tool-strip`, at most seven. Where fewer than three rows fit, e.g. on
 * a phone, the table passes under the tool strip, with a gutter as wide as the strip.
 *
 * @example
 * ```js
 * const table = document.createElement('tycho-table');
 * table.maxWidth = 330;
 * table.columns = [
 *   { key: 'name', label: 'transfer', chars: 11 },
 *   { key: 'tof', label: 'TOF [TU]', format: { decimals: 3, integers: 2 } },
 *   { key: 'dv', label: 'Δv [km/s]', format: { decimals: 3 } },
 * ];
 * table.action = { icon: 'bin', label: 'Delete' };
 * table.rows = transfers.map((t) => ({ id: t.id, color: t.color, values: { name: t.name, tof: t.tof, dv: t.dv } }));
 * table.addEventListener('tycho-select', (e) => select(e.detail.id));
 * table.addEventListener('tycho-action', (e) => remove(e.detail.id));
 * ```
 */
export class TychoTableElement extends Base {
  static readonly observedAttributes = ['max-width', 'dock'];

  private _columns: TableColumn[] = [];
  private _rows: readonly TableRow[] = [];
  private _selected: string | null = null;
  private _action: TableAction | null = null;
  private _caption = '';
  private _maxWidth = Infinity;
  private _clearance: TableClearance = { top: 0, left: 0, legend: 0 };
  private hiddenKeys = new Set<string>();
  private index = new Map<string, number>();
  private drawn: [number, number] = [-1, -1];
  private rowPx = 22;
  private readonly root: ShadowRoot;
  private readonly cap: HTMLSpanElement;
  private readonly colsButton: HTMLButtonElement;
  private readonly menu: HTMLDivElement;
  private readonly sc: HTMLDivElement;
  private readonly table: HTMLTableElement;
  private readonly colgroup: HTMLTableColElement;
  private readonly headRow: HTMLTableRowElement;
  private readonly body: HTMLTableSectionElement;
  private readonly resize: ResizeObserver | null;
  private readonly outside = (e: Event) => {
    if (!e.composedPath().includes(this)) this.openMenu(false);
  };

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    const hd = document.createElement('div');
    hd.className = 'hd';
    this.cap = document.createElement('span');
    this.cap.className = 'cap';
    this.colsButton = document.createElement('button');
    this.colsButton.type = 'button';
    this.colsButton.className = 'cols';
    this.colsButton.setAttribute('aria-expanded', 'false');
    this.colsButton.setAttribute('aria-haspopup', 'true');
    this.colsButton.append('Columns', icon('chevronDown'));
    this.colsButton.addEventListener('click', () => this.openMenu(this.menu.hidden === true));
    hd.append(this.cap, this.colsButton);
    this.menu = document.createElement('div');
    this.menu.className = 'menu';
    this.menu.setAttribute('role', 'group');
    this.menu.setAttribute('aria-label', 'Columns');
    this.menu.hidden = true;
    this.menu.addEventListener('click', (e) => {
      const chip = (e.target as Element).closest<HTMLButtonElement>('.chip');
      if (chip !== null) this.toggleColumn(chip.dataset.key!);
    });
    this.sc = document.createElement('div');
    this.sc.className = 'sc';
    this.sc.tabIndex = 0;
    this.sc.setAttribute('role', 'region');
    this.sc.setAttribute('aria-label', 'Table, the arrow keys select a row');
    this.table = document.createElement('table');
    this.table.setAttribute('role', 'grid');
    this.colgroup = document.createElement('colgroup');
    const thead = document.createElement('thead');
    this.headRow = document.createElement('tr');
    thead.appendChild(this.headRow);
    this.body = document.createElement('tbody');
    this.table.append(this.colgroup, thead, this.body);
    this.sc.appendChild(this.table);
    this.sc.addEventListener('scroll', () => this.renderRows(false));
    this.sc.addEventListener('keydown', (e) => this.key(e));
    this.body.addEventListener('click', (e) => this.pick(e));
    this.root.append(partStyle(CSS), hd, this.menu, this.sc);
    this.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.menu.hidden) return;
      this.openMenu(false);
      this.colsButton.focus();
    });
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => requestAnimationFrame(() => this.layout()));
  }

  connectedCallback(): void {
    this.resize?.observe(this.sc);
    if (this.parentElement !== null) this.resize?.observe(this.parentElement);
    this.layout();
  }

  disconnectedCallback(): void {
    this.resize?.disconnect();
    this.openMenu(false);
  }

  attributeChangedCallback(name: string, _old: string | null, text: string | null): void {
    if (name === 'max-width') this.maxWidth = text === null ? Infinity : Number(text);
    else this.layout();
  }

  /** The columns, in the order of the page. Setting them builds the table anew, with every column shown but those with `shown: false`. */
  get columns(): readonly TableColumn[] {
    return this._columns;
  }
  set columns(columns: readonly TableColumn[]) {
    this._columns = columns.map((c) => ({ ...c }));
    this.hiddenKeys = new Set(this._columns.filter((c, k) => k > 0 && c.shown === false).map((c) => c.key));
    this.build();
  }

  /** The keys of the shown columns, in their order. The first column is always shown. */
  get shown(): string[] {
    return this._columns.filter((c) => !this.hiddenKeys.has(c.key)).map((c) => c.key);
  }

  /** The rows, in the order in which they are listed. */
  get rows(): readonly TableRow[] {
    return this._rows;
  }
  set rows(rows: readonly TableRow[]) {
    this._rows = rows;
    this.index = new Map(rows.map((r, k) => [r.id, k]));
    this.renderRows(true);
  }

  /** The identifier of the selected row, or `null`. Setting it scrolls the row into sight, without an event. */
  get selected(): string | null {
    return this._selected;
  }
  set selected(id: string | null) {
    if (id === this._selected) return;
    this._selected = id;
    this.markSelected();
    this.reveal();
  }

  /** The action of every row, or `null` for none. */
  get action(): TableAction | null {
    return this._action;
  }
  set action(action: TableAction | null) {
    this._action = action;
    this.build();
  }

  /** The text at the left of the header of the table, e.g. `120 members`. */
  get caption(): string {
    return this._caption;
  }
  set caption(text: string) {
    this._caption = text;
    if (this.cap.textContent !== text) this.cap.textContent = text;
  }

  /** The largest width of the table in pixels, set once for a page, e.g. 330 for a table beside a plot. The attribute is `max-width`. */
  get maxWidth(): number {
    return this._maxWidth;
  }
  set maxWidth(px: number) {
    this._maxWidth = px > 0 ? px : Infinity;
    this.layout();
  }

  /** The region of the panel taken by the tool strip, for a table docked to the bottom. It is set by {@link TychoViewerElement.setTable}. */
  get clearance(): TableClearance {
    return this._clearance;
  }
  set clearance(c: TableClearance) {
    if (c.top === this._clearance.top && c.left === this._clearance.left && c.legend === this._clearance.legend) return;
    this._clearance = { top: c.top, left: c.left, legend: c.legend };
    this.layout();
  }

  private openMenu(open: boolean): void {
    if (this.menu.hidden === !open) return;
    this.menu.hidden = !open;
    this.colsButton.setAttribute('aria-expanded', String(open));
    if (open) document.addEventListener('pointerdown', this.outside, true);
    else document.removeEventListener('pointerdown', this.outside, true);
  }

  private toggleColumn(key: string): void {
    if (this.hiddenKeys.has(key)) this.hiddenKeys.delete(key);
    else this.hiddenKeys.add(key);
    const left = this.sc.scrollLeft;
    const focused = (this.root.activeElement as HTMLElement | null)?.dataset.key === key;
    this.build();
    this.sc.scrollLeft = left;
    if (focused) this.menu.querySelector<HTMLElement>(`.chip[data-key="${key}"]`)?.focus();
    this.dispatchEvent(new CustomEvent<TableColumnsDetail>('tycho-columns', { detail: { shown: this.shown }, bubbles: true, composed: true }));
  }

  private visible(): TableColumn[] {
    return this._columns.filter((c) => !this.hiddenKeys.has(c.key));
  }

  private build(): void {
    const columns = this.visible();
    this.colgroup.replaceChildren(
      ...columns.map((c, k) => {
        const col = document.createElement('col');
        col.style.width = `calc(${charsOf(c)}ch + ${PAD_PX + (k === 0 ? 8 : 0)}px)`;
        return col;
      }),
    );
    const heads = columns.map((c) => {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = c.label;
      th.title = c.label;
      return th;
    });
    if (this._action !== null) {
      const col = document.createElement('col');
      col.style.width = `${ACTION_PX}px`;
      this.colgroup.appendChild(col);
      const th = document.createElement('th');
      th.className = 'ac';
      th.setAttribute('aria-label', this._action.label);
      heads.push(th);
    }
    this.headRow.replaceChildren(...heads);
    const chars = columns.reduce((sum, c) => sum + charsOf(c), 0);
    const px = columns.length * PAD_PX + 8 + (this._action !== null ? ACTION_PX : 0);
    this.table.style.width = `calc(${chars}ch + ${px}px)`;
    this.table.dataset.px = String(px + 2);
    this.table.dataset.chars = String(chars);
    const lines: HTMLDivElement[] = [];
    this._columns.slice(1).forEach((c, k) => {
      if (k === 0 || c.group !== this._columns[k]!.group) {
        lines.push(document.createElement('div'));
        lines.at(-1)!.className = 'line';
      }
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.key = c.key;
      chip.textContent = c.label;
      chip.setAttribute('aria-pressed', String(!this.hiddenKeys.has(c.key)));
      lines.at(-1)!.appendChild(chip);
    });
    this.menu.replaceChildren(...lines);
    this.colsButton.hidden = this._columns.length < 2;
    this.layout();
    this.renderRows(true);
  }

  private layout(): void {
    const wide = this.table.dataset.chars === undefined ? '100%' : `calc(${this.table.dataset.chars}ch + ${this.table.dataset.px}px)`;
    const most = Number.isFinite(this._maxWidth) ? `${this._maxWidth}px` : '100%';
    const row = this.isConnected ? parseFloat(getComputedStyle(this).getPropertyValue('--row')) : NaN;
    if (row > 0) this.rowPx = row;
    let gutter = 0;
    let width = `min(${most}, 100%, ${wide})`;
    let height = '';
    const parent = this.parentElement;
    if (this.getAttribute('dock') === 'bottom' && parent !== null && parent.clientHeight > 0) {
      const chrome = HEAD_PX + THEAD_PX + 2;
      const fit = Math.floor((parent.clientHeight - this._clearance.top - chrome) / this.rowPx);
      let rows = Math.min(fit, MOST_ROWS);
      if (fit < FEWEST_ROWS) {
        rows = Math.max(1, Math.min(MOST_ROWS, Math.floor((parent.clientHeight - HEAD_PX - chrome) / this.rowPx)));
        if (this.table.getBoundingClientRect().width + 2 > parent.clientWidth - this._clearance.left) {
          gutter = this._clearance.left;
          width = '100%';
        }
      }
      height = `${chrome + rows * this.rowPx}px`;
      const beside = parent.clientWidth - this._clearance.legend;
      if (gutter === 0 && this._clearance.legend > 0 && beside >= FEWEST_PX_BESIDE_LEGEND) width = `min(${most}, ${beside}px, ${wide})`;
    }
    this.style.setProperty('--gutter', `${gutter}px`);
    this.toggleAttribute('gutter', gutter > 0);
    if (this.style.width !== width) this.style.width = width;
    if (this.style.height !== height) this.style.height = height;
    this.renderRows(false);
  }

  private renderRows(force: boolean): void {
    const n = this._rows.length;
    const first = Math.max(0, Math.floor(this.sc.scrollTop / this.rowPx) - OVERSCAN);
    const last = Math.min(n, first + Math.ceil((this.sc.clientHeight || 320) / this.rowPx) + 2 * OVERSCAN);
    if (!force && first === this.drawn[0] && last === this.drawn[1]) return;
    this.drawn = [first, last];
    const columns = this.visible();
    const span = columns.length + (this._action !== null ? 1 : 0);
    const spacer = (rows: number) => {
      const tr = document.createElement('tr');
      tr.className = 'spacer';
      tr.setAttribute('aria-hidden', 'true');
      const td = document.createElement('td');
      td.colSpan = Math.max(1, span);
      td.style.height = `${rows * this.rowPx}px`;
      tr.appendChild(td);
      return tr;
    };
    const out: HTMLTableRowElement[] = [spacer(first)];
    for (let k = first; k < last; k++) {
      const row = this._rows[k]!;
      const tr = document.createElement('tr');
      tr.dataset.id = row.id;
      if (row.color !== undefined) tr.style.setProperty('--rc', row.color);
      const on = row.id === this._selected;
      if (on) tr.className = 'sel';
      tr.setAttribute('aria-selected', String(on));
      columns.forEach((c, j) => {
        const cell = document.createElement(j === 0 ? 'th' : 'td');
        if (j === 0) cell.setAttribute('scope', 'row');
        cell.textContent = written(c, row.values[c.key]);
        tr.appendChild(cell);
      });
      if (this._action !== null) {
        const td = document.createElement('td');
        td.className = 'ac';
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'act';
        b.title = this._action.label;
        b.setAttribute('aria-label', `${this._action.label} ${columns.length > 0 ? written(columns[0]!, row.values[columns[0]!.key]).trim() : ''}`.trim());
        b.appendChild(icon(this._action.icon));
        td.appendChild(b);
        tr.appendChild(td);
      }
      out.push(tr);
    }
    out.push(spacer(n - last));
    this.body.replaceChildren(...out);
  }

  private markSelected(): void {
    for (const tr of this.body.querySelectorAll<HTMLTableRowElement>('tr[data-id]')) {
      const on = tr.dataset.id === this._selected;
      tr.classList.toggle('sel', on);
      tr.setAttribute('aria-selected', String(on));
    }
  }

  private reveal(): void {
    const k = this._selected === null ? undefined : this.index.get(this._selected);
    const tall = this.sc.clientHeight - THEAD_PX;
    if (k === undefined || tall <= 0) return;
    const y = k * this.rowPx;
    const top = this.sc.scrollTop;
    if (y < top) this.sc.scrollTop = y;
    else if (y + this.rowPx > top + tall) this.sc.scrollTop = y + this.rowPx - tall;
    this.renderRows(false);
  }

  private choose(row: TableRow): void {
    this.selected = row.id;
    this.dispatchEvent(new CustomEvent<TableRowDetail>('tycho-select', { detail: { id: row.id, row }, bubbles: true, composed: true }));
  }

  private pick(e: MouseEvent): void {
    const tr = (e.target as Element).closest<HTMLTableRowElement>('tr[data-id]');
    const k = tr === null ? undefined : this.index.get(tr.dataset.id!);
    if (k === undefined) return;
    const row = this._rows[k]!;
    if ((e.target as Element).closest('.act') !== null) {
      this.dispatchEvent(new CustomEvent<TableRowDetail>('tycho-action', { detail: { id: row.id, row }, bubbles: true, composed: true }));
      return;
    }
    this.choose(row);
    this.sc.focus({ preventScroll: true });
  }

  private key(e: KeyboardEvent): void {
    const page = Math.max(1, Math.floor((this.sc.clientHeight - THEAD_PX) / this.rowPx) - 1);
    const by = ({ ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity } as Record<string, number>)[e.key];
    if (by === undefined || this._rows.length === 0 || e.target !== this.sc) return;
    e.preventDefault();
    const at = this._selected === null ? undefined : this.index.get(this._selected);
    const k = at === undefined ? 0 : Math.min(Math.max(at + by, 0), this._rows.length - 1);
    this.choose(this._rows[k]!);
  }
}
