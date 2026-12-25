import { fixedChars, formatFixed, type FixedFormat } from './fixed.js';
import { icon, type IconName } from './icons.js';
import { plainLabel, writeLabel } from './math.js';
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

/**
 * A row of a {@link TychoTableElement}, with its values by the key of their column and the color of the bar at its left edge. In a table
 * with the attribute `hideable`, a row with `hidden` is displayed with a crossed-out eye and dimmed text. A row with `action: false` is displayed
 * without the action of the table. A row with `children` has a chevron in its first cell that unfolds its sub-rows below it and folds them.
 */
export interface TableRow {
  id: string;
  values: Readonly<Record<string, number | string>>;
  color?: string;
  hidden?: boolean;
  action?: boolean;
  children?: readonly TableSubRow[];
}

/**
 * A sub-row of a {@link TableRow}, displayed below its row while the row is unfolded, with its values by the key of their column. A text
 * value spans the shown columns to its right that the sub-row leaves without a value, and also the cell of the action when it reaches
 * the last column. Such a value is aligned to the left. The value of the first column is indented below the chevron of its row. A
 * sub-row cannot be selected.
 */
export interface TableSubRow {
  values: Readonly<Record<string, number | string>>;
}

/** The action of every row of a {@link TychoTableElement}, displayed as a button with an icon and a label at the right end of the row. */
export interface TableAction {
  icon: IconName;
  label: string;
}

/**
 * The detail of the events `tycho-select` and `tycho-action` of a {@link TychoTableElement}, with the row that was selected or acted on.
 * In `tycho-select`, `ids` is the selection, with the primary row last. In `tycho-action`, `ids` is the selection when the row is part of
 * it, and the row alone otherwise.
 */
export interface TableRowDetail {
  id: string;
  row: TableRow;
  ids: string[];
}

/** The detail of the event `tycho-visibility` of a {@link TychoTableElement}, with the rows whose eye was pressed and whether they are now `hidden`. */
export interface TableVisibilityDetail {
  ids: string[];
  hidden: boolean;
}

/** The detail of the event `tycho-columns` of a {@link TychoTableElement}, with the keys of the shown columns in their order. */
export interface TableColumnsDetail {
  shown: string[];
}

/**
 * The regions of a panel taken by its tool strip, by its legend, and by the status and the action of the page, measured in pixels from the top left
 * corner of the panel, for a docked {@link TychoTableElement}. `legend` is the room from the left edge of the panel to the right edge of the legend at
 * the bottom left, with the gap, and 0 while no legend is shown. `end` is the room from the bottom edge of the panel to the top edge of the status and
 * the action at the bottom right, with the gap, and 0 or missing while they are not shown in the panel.
 */
export interface TableClearance {
  top: number;
  left: number;
  legend: number;
  end?: number;
}

const HEAD_PX = 30;
const THEAD_PX = 24;
const MOST_ROWS = 7;
const FEWEST_ROWS = 3;
const FEWEST_PX_BESIDE_LEGEND = 320;
const PAD_PX = 10;
const DOCK_RIGHT_PX = 6;
const ACTION_PX = 30;
const EYE_PX = 30;
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 8;
const OVERSCAN = 6;
const CHEVRON_PX = 18;
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const CSS = `
:host { --row: 22px; --gutter: 0px; position: relative; box-sizing: border-box; display: flex; flex-direction: column; min-width: min(var(--room, 100%), 220px);
  max-height: var(--tycho-table-height, 320px); border: 1px solid var(--line); border-radius: 6px; background: var(--bg); font-size: 12px;
  line-height: 1.4; -webkit-tap-highlight-color: transparent; }
@media (pointer: coarse) { :host { --row: 28px; } }
:host([hidden]) { display: none; }
:host([dock="right"]) { position: absolute; right: ${DOCK_RIGHT_PX}px; top: calc(var(--header-height, 30px) + 6px); z-index: 3; max-height: calc(100% - var(--header-height, 30px) - 12px); }
:host([dock="bottom"]) { position: absolute; right: 0; bottom: var(--end, 0px); z-index: 3; max-height: none; border-width: 1px 0 0 1px; border-radius: 6px 0 0 0; }
:host([dock="bottom"][above-end]) { border-width: 1px 0 1px 1px; border-radius: 6px 0 0 6px; }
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
.cols[aria-expanded="true"] { border-color: var(--highlight); color: var(--highlight); }
.menu { position: absolute; z-index: 4; right: 4px; top: ${HEAD_PX + 3}px; display: flex; flex-direction: column; gap: 4px; width: max-content;
  max-height: calc(100% - ${HEAD_PX + 7}px); overflow: auto; padding: 6px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--bg); box-shadow: 0 4px 12px light-dark(#0002, #0006); }
.menu[hidden] { display: none; }
.line { display: flex; flex-wrap: wrap; gap: 4px; max-width: 300px; }
.chip { height: 26px; padding: 0 10px; border: 1px solid var(--line); border-radius: 13px; background: none; color: var(--dim); white-space: nowrap; cursor: pointer; }
@media (pointer: coarse) { .chip { height: 32px; border-radius: 16px; } }
.chip[aria-pressed="true"] { border-color: var(--highlight); color: var(--highlight); }
.cols:focus-visible, .chip:focus-visible, .act:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
.sc { position: relative; flex: 1; min-height: 0; margin-left: var(--gutter); overflow: auto; overscroll-behavior: contain; outline: 0; border-radius: 0 0 5px 5px; }
:host([dock="bottom"]) .sc { border-radius: 0; }
.sc:focus-visible { box-shadow: inset 0 0 0 2px var(--highlight); }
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
tbody tr.pri > * { box-shadow: inset 0 1px var(--dim), inset 0 -1px var(--dim); }
tbody tr.pri > :first-child { box-shadow: inset 3px 0 var(--rc, transparent), inset 0 1px var(--dim), inset 0 -1px var(--dim); }
:host([multiple]) tbody { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
tr > .ey { padding: 0 0 0 3px; text-align: center; }
tr > .ey + * { position: sticky; left: ${EYE_PX}px; z-index: 1; padding-left: 2px; text-align: left; background: var(--bg); }
thead tr > .ey + * { z-index: 3; }
tbody tr.off > * { color: var(--dim); }
tr > .ac { position: sticky; right: 0; z-index: 1; padding: 0 3px; text-align: center; }
thead tr > .ac { z-index: 3; }
.act { display: inline-grid; place-items: center; width: 24px; height: 20px; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--dim);
  vertical-align: middle; cursor: pointer; }
@media (pointer: coarse) { .act { height: 24px; } }
.act:hover { color: var(--fg); background: var(--surface); }
tbody tr.sub > * { color: var(--fg); }
tbody tr.sub > th { padding-left: ${10 + CHEVRON_PX}px; color: var(--dim); }
tbody tr.sub > .ey + th { padding-left: ${2 + CHEVRON_PX}px; }
tbody tr.sub > .sp { text-align: left; padding-left: 8px; }
tbody tr.off.sub > * { color: var(--dim); }
.chev { display: inline-grid; place-items: center; width: ${CHEVRON_PX}px; height: 20px; margin-right: 0; padding: 0; border: 0; border-radius: 4px;
  background: none; color: var(--dim); vertical-align: middle; cursor: pointer; }
.chev svg.i { width: 14px; height: 14px; transition: transform 120ms; }
.chev[aria-expanded="true"] svg.i { transform: rotate(90deg); }
.chev:hover { color: var(--fg); background: var(--surface); }
.chev:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
.chev.none { visibility: hidden; }
thead .act { height: 20px; }
dialog { max-width: min(320px, calc(100vw - 32px)); padding: 14px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg);
  font-size: 13px; box-shadow: 0 4px 12px light-dark(#0002, #0006); }
dialog::backdrop { background: light-dark(#0003, #0006); }
dialog p { margin: 0 0 12px; }
dialog .row { display: flex; justify-content: flex-end; gap: 8px; }
dialog button { height: 28px; padding: 0 12px; border: 1px solid var(--line); border-radius: 4px; background: var(--surface); cursor: pointer; }
@media (pointer: coarse) { dialog button { height: 36px; } }
dialog button:hover { border-color: var(--dim); }
dialog button:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
dialog .go { border-color: var(--highlight); color: var(--highlight); }
tr.spacer > td { height: auto; padding: 0; border: 0; background: none; }
`;

function charsOf(column: TableColumn): number {
  const value = column.format !== undefined ? fixedChars(column.format) : (column.chars ?? 4);
  return Math.max(value, Math.ceil(0.92 * [...plainLabel(column.label)].length));
}

function written(column: TableColumn, value: number | string | undefined): string {
  if (typeof value === 'number' && column.format !== undefined) return formatFixed(value, column.format);
  return value === undefined ? '' : String(value);
}

function spanOf(columns: readonly TableColumn[], values: Readonly<Record<string, number | string>>, j: number): number {
  let span = 1;
  if (j === 0 || typeof values[columns[j]!.key] !== 'string') return span;
  while (j + span < columns.length && values[columns[j + span]!.key] === undefined) span++;
  return span;
}

let ruler: CanvasRenderingContext2D | null | undefined;

function rulerFor(font: string): CanvasRenderingContext2D | null {
  if (ruler === undefined) ruler = typeof document === 'undefined' ? null : (document.createElement('canvas').getContext?.('2d') ?? null);
  if (ruler === null || font === '') return null;
  ruler.font = font;
  return ruler;
}

function zeroPx(font: string): number {
  return rulerFor(font)?.measureText('0').width || 8;
}

function textChars(text: string, font: string): number {
  if (ruler === undefined) ruler = typeof document === 'undefined' ? null : (document.createElement('canvas').getContext?.('2d') ?? null);
  if (ruler === null || font === '') return [...text].length;
  ruler.font = font;
  const zero = ruler.measureText('0').width;
  return zero > 0 ? ruler.measureText(text).width / zero : [...text].length;
}

/**
 * The class of the `<tycho-table>` element, the one Table of the pages and the tools of TyCHO. Its columns are set once with
 * {@link TychoTableElement.columns}, and its rows with {@link TychoTableElement.rows}. The first column stays in place while the others
 * scroll sideways. Every cell of a column has one width, since a number is written in the fixed format of its column. Only the rows in
 * sight are displayed, hence a table of a few thousand rows scrolls smoothly on a slow phone.
 *
 * The button Columns in the header of the table opens a chip for every column but the first, in lines given by the `group` of the
 * columns. The button, while its chips are open, and a chip of a shown column are displayed with their outline and their text in the color of
 * the foreground. A click on a chip shows or hides its column. The chips keep their places when one is clicked. A hidden column does not take any space: the table is as wide as
 * its shown columns, up to {@link TychoTableElement.maxWidth}.
 *
 * Each row is displayed with a bar at its left edge in its `color`. A row is selected by a click or a tap, and the selected row is displayed on a
 * gray background. While the table has the focus, a row is selected with the arrow keys, Page Up, Page Down, Home, and End. A row may be
 * given an action, e.g. a bin that deletes it. A `CustomEvent` with `bubbles` and `composed` is fired for each of these: `tycho-select`
 * and `tycho-action` with a {@link TableRowDetail}, and `tycho-columns` with a {@link TableColumnsDetail}. An event is not fired when a
 * row is selected through {@link TychoTableElement.selected} or {@link TychoTableElement.selection}.
 *
 * With the attribute `multiple`, several rows may be selected. A click with Command on macOS or Control elsewhere adds a row to the
 * selection or takes it out, and a click with Shift selects the rows from the row clicked last. On a touch screen, a press of half a
 * second adds a row or takes it out. While the table has the focus, Shift with an arrow key extends the selection, Command or Control
 * with A selects every row, and Escape keeps only the primary row. The primary row is the selected row that was clicked last, and it is
 * displayed with a thin line above and below it. The action of a selected row acts on every selected row.
 * When the action has the icon `bin`, a bin in the header opens a dialog that asks for a confirmation, and only on confirmation fires
 * `tycho-action` with the identifiers of every row that has the action. Cancel, Escape, and a click outside the dialog close it.
 *
 * With the attribute `hideable`, each row has an eye at its left end, displayed as the eye of an entry of `<tycho-legend>`. A click on the eye
 * hides or shows the row, or every selected row when the row is selected. The event `tycho-visibility` is then fired with a
 * {@link TableVisibilityDetail}, and the rows are kept as they were when the page calls `preventDefault` on it. The eye in the header hides every row while
 * one is shown, and shows every row otherwise, through the same event with the identifiers of every row. The page keeps the
 * `hidden` of its rows, since setting {@link TychoTableElement.rows} displays each row as its `hidden` says.
 *
 * A row with `children` has a chevron in its first cell. A click on the chevron unfolds the sub-rows of the row below it, or folds them,
 * and only the rows below it are moved. While the table has the focus, the arrow keys Right and Left unfold and fold the primary row.
 * Several rows may be unfolded at once, and {@link TychoTableElement.unfolded} contains them. A column is as wide as the widest of its header,
 * its fixed format, the text of its rows, and the text of their sub-rows, folded or not, hence no cell is cut off and unfolding a row
 * does not widen the table.
 *
 * A table is placed in a panel of a `<tycho-viewer>` with {@link TychoViewerElement.setTable}, and its attribute `dock` gives its place.
 * With `right`, the table is placed at the right edge of the panel, below its header, and it is narrowed to keep to the right of the tool strip. With `bottom`, the table is docked to the bottom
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
 *
 * @example
 * ```js
 * table.multiple = true;
 * table.hideable = true;
 * table.addEventListener('tycho-select', (e) => show(e.detail.ids));
 * table.addEventListener('tycho-action', (e) => e.detail.ids.forEach(remove));
 * table.addEventListener('tycho-visibility', (e) => {
 *   for (const id of e.detail.ids) byId(id).hidden = e.detail.hidden;
 *   table.rows = transfers.map((t) => ({ id: t.id, color: t.color, hidden: t.hidden, values: { name: t.name, tof: t.tof, dv: t.dv } }));
 * });
 * ```
 */
export class TychoTableElement extends Base {
  static readonly observedAttributes = ['max-width', 'dock', 'multiple', 'hideable'];

  private _columns: TableColumn[] = [];
  private _rows: readonly TableRow[] = [];
  private _selected: string | null = null;
  private _selection: string[] = [];
  private chosen = new Set<string>();
  private anchor: string | null = null;
  private hiddenRows = new Set<string>();
  private press: { id: string; x: number; y: number } | null = null;
  private pressTimer = 0;
  private pressed: string | null = null;
  private scrolled: [number, number] = [0, 0];
  private _action: TableAction | null = null;
  private _caption = '';
  private _maxWidth = Infinity;
  private _clearance: Required<TableClearance> = { top: 0, left: 0, legend: 0, end: 0 };
  private hiddenKeys = new Set<string>();
  private index = new Map<string, number>();
  private open = new Set<string>();
  private lines: [number, number][] = [];
  private lineOf = new Map<string, number>();
  private extra: number[] = [];
  private chevron = false;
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
  private readonly ask: HTMLDialogElement;
  private readonly askText: HTMLParagraphElement;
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
    this.sc.addEventListener('scroll', () => {
      if (this.sc.clientHeight > 0) this.scrolled = [this.sc.scrollTop, this.sc.scrollLeft];
      this.cancelPress();
      this.renderRows(false);
    });
    this.sc.addEventListener('keydown', (e) => this.key(e));
    this.body.addEventListener('click', (e) => this.pick(e));
    this.body.addEventListener('pointerdown', (e) => this.pressDown(e));
    this.body.addEventListener('pointermove', (e) => {
      if (this.press !== null && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > LONG_PRESS_SLOP_PX) this.cancelPress();
    });
    for (const type of ['pointerup', 'pointercancel'] as const) this.body.addEventListener(type, () => this.cancelPress());
    this.body.addEventListener('contextmenu', (e) => {
      if (this.pressed !== null) e.preventDefault();
    });
    this.headRow.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>('.act');
      if (b?.closest('.ey') != null) this.flipAll();
      else if (b?.closest('.ac') != null) this.confirmAll();
    });
    this.ask = document.createElement('dialog');
    this.askText = document.createElement('p');
    const buttons = document.createElement('div');
    buttons.className = 'row';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.value = 'cancel';
    cancel.textContent = 'Cancel';
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'go';
    go.value = 'all';
    buttons.append(cancel, go);
    this.ask.append(this.askText, buttons);
    this.ask.addEventListener('click', (e) => {
      const target = e.target as Element;
      if (target === this.ask) {
        const r = this.ask.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
      } else if (target.closest('button') === null) return;
      const all = target.closest('button')?.value === 'all';
      this.ask.close();
      if (all) this.actOnAll();
    });
    this.root.append(partStyle(CSS), hd, this.menu, this.sc, this.ask);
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
    if (this.measure()) this.build();
    else this.layout();
  }

  disconnectedCallback(): void {
    this.resize?.disconnect();
    this.openMenu(false);
    if (this.ask.open) this.ask.close();
    this.cancelPress();
  }

  attributeChangedCallback(name: string, _old: string | null, text: string | null): void {
    if (name === 'max-width') this.maxWidth = text === null ? Infinity : Number(text);
    else if (name === 'multiple') {
      if (text === null && this._selection.length > 1) this.setSelection(this._selected === null ? [] : [this._selected]);
      if (text === null) this.table.removeAttribute('aria-multiselectable');
      else this.table.setAttribute('aria-multiselectable', 'true');
    } else if (name === 'hideable') this.build();
    else this.layout();
  }

  /** Whether several rows may be selected at once, false by default. The attribute is `multiple`. */
  get multiple(): boolean {
    return this.hasAttribute('multiple');
  }
  set multiple(on: boolean) {
    this.toggleAttribute('multiple', on);
  }

  /** Whether each row has an eye that hides and shows it, false by default. The attribute is `hideable`. */
  get hideable(): boolean {
    return this.hasAttribute('hideable');
  }
  set hideable(on: boolean) {
    this.toggleAttribute('hideable', on);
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
    this.hiddenRows = new Set(rows.filter((r) => r.hidden === true).map((r) => r.id));
    this.unfold();
    if (this.measure()) this.build();
    else this.renderRows(true);
  }

  /**
   * The identifiers of the unfolded rows, i.e. the rows whose sub-rows are shown below them. Setting it unfolds these rows and folds the
   * others, without an event. A row is unfolded and folded by its chevron, and, while the table has the focus, the primary row by the
   * arrow keys Right and Left.
   */
  get unfolded(): string[] {
    const nested = new Set(this._rows.filter((r) => (r.children?.length ?? 0) > 0).map((r) => r.id));
    return [...this.open].filter((id) => nested.has(id));
  }
  set unfolded(ids: readonly string[]) {
    this.open = new Set(ids);
    this.unfold();
    this.renderRows(true);
  }

  private unfold(): void {
    this.lines = [];
    this.lineOf = new Map();
    this._rows.forEach((row, k) => {
      this.lineOf.set(row.id, this.lines.length);
      this.lines.push([k, -1]);
      if (this.open.has(row.id)) row.children?.forEach((_, j) => this.lines.push([k, j]));
    });
  }

  private nested(): boolean {
    return this._rows.some((r) => (r.children?.length ?? 0) > 0);
  }

  private measure(): boolean {
    const columns = this.visible();
    const extra = columns.map(() => 0);
    const chars = columns.map(charsOf);
    const style = this.isConnected ? getComputedStyle(this.sc) : null;
    const font = style === null ? '' : `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    for (const row of this._rows) {
      columns.forEach((c, j) => {
        const value = row.values[c.key];
        if (typeof value === 'string') extra[j] = Math.max(extra[j]!, textChars(value, font) - chars[j]!);
      });
      for (const sub of row.children ?? []) {
        columns.forEach((c, j) => {
          const value = sub.values[c.key];
          if (value === undefined) return;
          const span = spanOf(columns, sub.values, j);
          let room = this.spills(columns, sub.values, j, span) ? ACTION_PX / zeroPx(font) : 0;
          for (let i = j; i < j + span; i++) room += chars[i]!;
          const last = j + span - 1;
          let more = textChars(written(c, value), font) - room;
          for (let i = j; i < last; i++) more -= extra[i]!;
          extra[last] = Math.max(extra[last]!, more);
        });
      }
    }
    extra.forEach((x, j) => (extra[j] = Math.ceil(x * 4) / 4));
    const nested = this.nested();
    const changed = nested !== this.chevron || extra.length !== this.extra.length || extra.some((x, j) => x !== this.extra[j]);
    this.extra = extra;
    this.chevron = nested;
    return changed;
  }

  /**
   * The identifier of the primary row, i.e. the selected row that was clicked last, or `null`. Setting it to another row makes this row
   * the only selected one and scrolls it into sight, without an event.
   */
  get selected(): string | null {
    return this._selected;
  }
  set selected(id: string | null) {
    if (id === this._selected) return;
    this.setSelection(id === null ? [] : [id]);
  }

  /**
   * The identifiers of the selected rows, with the primary row last. Setting it scrolls the primary row into sight, without an event. A
   * table without the attribute `multiple` keeps only the last of them.
   */
  get selection(): string[] {
    return [...this._selection];
  }
  set selection(ids: readonly string[]) {
    this.setSelection(ids);
  }

  private setSelection(ids: readonly string[]): void {
    const unique = [...new Set(ids)];
    const kept = this.multiple ? unique : unique.slice(-1);
    const before = this._selected;
    this._selection = kept;
    this.chosen = new Set(kept);
    this._selected = kept.at(-1) ?? null;
    if (this.anchor === null || !this.chosen.has(this.anchor)) this.anchor = this._selected;
    this.markSelected();
    if (this._selected !== before) this.reveal();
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

  /** The regions of the panel taken by the tool strip, the legend, and the status and the action of the page, for a docked table. It is set by {@link TychoViewerElement.setTable}. */
  get clearance(): TableClearance {
    return this._clearance;
  }
  set clearance(c: TableClearance) {
    const end = c.end ?? 0;
    if (c.top === this._clearance.top && c.left === this._clearance.left && c.legend === this._clearance.legend && end === this._clearance.end) return;
    this._clearance = { top: c.top, left: c.left, legend: c.legend, end };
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

  private barPx = 0;

  private build(): void {
    const columns = this.visible();
    const eye = this.hideable;
    this.measure();
    const chevron = this.chevron ? CHEVRON_PX : 0;
    const width = (c: TableColumn, k: number) => charsOf(c) + (this.extra[k] ?? 0);
    this.colgroup.replaceChildren(
      ...columns.map((c, k) => {
        const col = document.createElement('col');
        col.style.width = `calc(${width(c, k)}ch + ${PAD_PX + (k === 0 ? (eye ? 0 : 8) + chevron : 0)}px)`;
        return col;
      }),
    );
    const heads = columns.map((c) => {
      const th = document.createElement('th');
      th.scope = 'col';
      writeLabel(th, c.label);
      th.title = plainLabel(c.label);
      return th;
    });
    if (eye) {
      const col = document.createElement('col');
      col.style.width = `${EYE_PX}px`;
      this.colgroup.prepend(col);
      const th = document.createElement('th');
      th.className = 'ey';
      th.setAttribute('aria-label', 'Shown');
      th.appendChild(this.headButton());
      heads.unshift(th);
    }
    if (this._action !== null) {
      const col = document.createElement('col');
      col.style.width = `${ACTION_PX}px`;
      this.colgroup.appendChild(col);
      const th = document.createElement('th');
      th.className = 'ac';
      th.setAttribute('aria-label', this._action.label);
      if (this._action.icon === 'bin') {
        const b = this.headButton();
        b.title = `${this._action.label} all`;
        b.setAttribute('aria-label', b.title);
        b.setAttribute('aria-haspopup', 'dialog');
        b.appendChild(icon('bin'));
        th.appendChild(b);
      }
      heads.push(th);
    }
    this.headRow.replaceChildren(...heads);
    const chars = columns.reduce((sum, c, k) => sum + width(c, k), 0);
    const px = columns.length * PAD_PX + (eye ? EYE_PX : 8) + chevron + (this._action !== null ? ACTION_PX : 0);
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
      writeLabel(chip, c.label);
      chip.setAttribute('aria-pressed', String(!this.hiddenKeys.has(c.key)));
      lines.at(-1)!.appendChild(chip);
    });
    this.menu.replaceChildren(...lines);
    this.colsButton.hidden = this._columns.length < 2;
    this.layout();
    this.renderRows(true);
  }

  private layout(again = true): void {
    const bar = this.barPx;
    const wide = this.table.dataset.chars === undefined ? '100%' : `calc(${this.table.dataset.chars}ch + ${Number(this.table.dataset.px) + bar}px)`;
    const most = Number.isFinite(this._maxWidth) ? `${this._maxWidth}px` : '100%';
    const row = this.isConnected ? parseFloat(getComputedStyle(this).getPropertyValue('--row')) : NaN;
    if (row > 0) this.rowPx = row;
    let gutter = 0;
    const parent = this.parentElement;
    const room = this.getAttribute('dock') === 'right' ? `calc(100% - ${this._clearance.left + DOCK_RIGHT_PX}px)` : '100%';
    let width = `min(${most}, ${room}, ${wide})`;
    let height = '';
    if (this.getAttribute('dock') === 'bottom' && parent !== null && parent.clientHeight > 0) {
      const chrome = HEAD_PX + THEAD_PX + 2;
      const fit = Math.floor((parent.clientHeight - this._clearance.top - this._clearance.end - chrome) / this.rowPx);
      let rows = Math.min(fit, MOST_ROWS);
      if (fit < FEWEST_ROWS) {
        rows = Math.max(1, Math.min(MOST_ROWS, Math.floor((parent.clientHeight - this._clearance.end - HEAD_PX - chrome) / this.rowPx)));
        if (this.table.getBoundingClientRect().width + 2 > parent.clientWidth - this._clearance.left) {
          gutter = this._clearance.left;
          width = '100%';
        }
      }
      height = `${chrome + rows * this.rowPx}px`;
      const beside = parent.clientWidth - this._clearance.legend;
      if (gutter === 0 && this._clearance.legend > 0 && beside >= FEWEST_PX_BESIDE_LEGEND) width = `min(${most}, ${beside}px, ${wide})`;
    }
    this.style.setProperty('--room', room);
    this.style.setProperty('--gutter', `${gutter}px`);
    this.style.setProperty('--end', `${this._clearance.end}px`);
    this.toggleAttribute('above-end', this._clearance.end > 0);
    this.toggleAttribute('gutter', gutter > 0);
    if (this.style.width !== width) this.style.width = width;
    if (this.style.height !== height) this.style.height = height;
    const measured = this.isConnected ? this.sc.offsetWidth - this.sc.clientWidth - (parseFloat(getComputedStyle(this.sc).borderLeftWidth) || 0) : 0;
    if (again && measured !== bar) {
      this.barPx = measured;
      return this.layout(false);
    }
    this.keepScroll();
    this.renderRows(false);
  }

  private renderRows(force: boolean): void {
    const n = this.lines.length;
    const first = Math.max(0, Math.floor(this.sc.scrollTop / this.rowPx) - OVERSCAN);
    const last = Math.min(n, first + Math.ceil((this.sc.clientHeight || 320) / this.rowPx) + 2 * OVERSCAN);
    if (!force && first === this.drawn[0] && last === this.drawn[1]) return;
    this.drawn = [first, last];
    const columns = this.visible();
    const eye = this.hideable;
    const span = columns.length + (this._action !== null ? 1 : 0) + (eye ? 1 : 0);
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
      const [r, j] = this.lines[k]!;
      const row = this._rows[r]!;
      out.push(j < 0 ? this.rowLine(row, columns) : this.subLine(row, row.children![j]!, columns));
    }
    out.push(spacer(n - last));
    this.body.replaceChildren(...out);
    this.markHead();
  }

  private headButton(): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'act';
    return b;
  }

  private markHead(): void {
    const eye = this.headRow.querySelector<HTMLButtonElement>('.ey .act');
    if (eye !== null) {
      const shown = this._rows.some((r) => !this.hiddenRows.has(r.id));
      const label = shown ? 'Hide all' : 'Show all';
      if (eye.title !== label) {
        eye.title = label;
        eye.setAttribute('aria-label', label);
        eye.setAttribute('aria-pressed', String(shown));
        eye.replaceChildren(icon(shown ? 'eye' : 'eyeOff'));
      }
      eye.disabled = this._rows.length === 0;
    }
    const bin = this.headRow.querySelector<HTMLButtonElement>('.ac .act');
    if (bin !== null) bin.disabled = !this._rows.some((r) => r.action !== false);
  }

  private flipAll(): void {
    const ids = this._rows.map((r) => r.id);
    if (ids.length === 0) return;
    const hidden = ids.some((id) => !this.hiddenRows.has(id));
    const detail: TableVisibilityDetail = { ids, hidden };
    if (!this.dispatchEvent(new CustomEvent('tycho-visibility', { detail, bubbles: true, composed: true, cancelable: true }))) return;
    for (const r of ids) {
      if (hidden) this.hiddenRows.add(r);
      else this.hiddenRows.delete(r);
    }
    this.renderRows(true);
  }

  private confirmAll(): void {
    const n = this._rows.filter((r) => r.action !== false).length;
    if (this._action === null || n === 0) return;
    this.askText.textContent = `${this._action.label} all ${n} ${n === 1 ? 'row' : 'rows'}?`;
    this.ask.querySelector<HTMLButtonElement>('.go')!.textContent = `${this._action.label} all`;
    this.ask.showModal();
    this.ask.querySelector<HTMLButtonElement>('button')!.focus();
  }

  private actOnAll(): void {
    const rows = this._rows.filter((r) => r.action !== false);
    const row = rows.at(-1);
    if (row === undefined) return;
    const ids = rows.map((r) => r.id);
    this.dispatchEvent(new CustomEvent<TableRowDetail>('tycho-action', { detail: { id: row.id, row, ids }, bubbles: true, composed: true }));
  }

  private rowLine(row: TableRow, columns: readonly TableColumn[]): HTMLTableRowElement {
    const eye = this.hideable;
    const tr = document.createElement('tr');
    tr.dataset.id = row.id;
    if (row.color !== undefined) tr.style.setProperty('--rc', row.color);
    const on = this.chosen.has(row.id);
    tr.className = this.rowClass(row.id);
    tr.setAttribute('aria-selected', String(on));
    const name = columns.length > 0 ? written(columns[0]!, row.values[columns[0]!.key]).trim() : '';
    if (eye) {
      const off = this.hiddenRows.has(row.id);
      const td = document.createElement('td');
      td.className = 'ey';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'act';
      b.setAttribute('aria-pressed', String(!off));
      b.setAttribute('aria-label', `${off ? 'Show' : 'Hide'} ${name}`.trim());
      b.title = b.getAttribute('aria-label')!;
      b.appendChild(icon(off ? 'eyeOff' : 'eye'));
      td.appendChild(b);
      tr.appendChild(td);
    }
    const nested = (row.children?.length ?? 0) > 0;
    if (nested) tr.setAttribute('aria-expanded', String(this.open.has(row.id)));
    columns.forEach((c, j) => {
      const cell = document.createElement(j === 0 ? 'th' : 'td');
      if (j === 0) cell.setAttribute('scope', 'row');
      if (j === 0 && this.chevron) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = nested ? 'chev' : 'chev none';
        if (nested) {
          const open = this.open.has(row.id);
          b.setAttribute('aria-expanded', String(open));
          b.setAttribute('aria-label', `${open ? 'Fold' : 'Unfold'} ${name}`.trim());
          b.title = b.getAttribute('aria-label')!;
        } else b.tabIndex = -1;
        b.appendChild(icon('chevronRight'));
        cell.appendChild(b);
      }
      cell.append(written(c, row.values[c.key]));
      tr.appendChild(cell);
    });
    if (this._action !== null) {
      const td = document.createElement('td');
      td.className = 'ac';
      if (row.action !== false) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'act';
        b.title = this._action.label;
        b.setAttribute('aria-label', `${this._action.label} ${name}`.trim());
        b.appendChild(icon(this._action.icon));
        td.appendChild(b);
      }
      tr.appendChild(td);
    }
    return tr;
  }

  private spills(columns: readonly TableColumn[], values: Readonly<Record<string, number | string>>, j: number, span: number): boolean {
    return this._action !== null && j > 0 && j + span === columns.length && typeof values[columns[j]!.key] === 'string';
  }

  private subLine(row: TableRow, sub: TableSubRow, columns: readonly TableColumn[]): HTMLTableRowElement {
    const tr = document.createElement('tr');
    tr.className = this.hideable && this.hiddenRows.has(row.id) ? 'sub off' : 'sub';
    tr.dataset.of = row.id;
    if (this.hideable) {
      const td = document.createElement('td');
      td.className = 'ey';
      tr.appendChild(td);
    }
    let spilled = false;
    for (let j = 0; j < columns.length;) {
      const c = columns[j]!;
      const span = spanOf(columns, sub.values, j);
      const cell = document.createElement(j === 0 ? 'th' : 'td');
      if (j === 0) cell.setAttribute('scope', 'row');
      const spills = this.spills(columns, sub.values, j, span);
      spilled ||= spills;
      if (span > 1 || spills) {
        cell.colSpan = span + (spills ? 1 : 0);
        cell.className = 'sp';
      }
      cell.textContent = written(c, sub.values[c.key]);
      tr.appendChild(cell);
      j += span;
    }
    if (this._action !== null && !spilled) {
      const td = document.createElement('td');
      td.className = 'ac';
      tr.appendChild(td);
    }
    return tr;
  }

  private rowClass(id: string): string {
    const names: string[] = [];
    if (this.chosen.has(id)) names.push('sel');
    if (id === this._selected && this._selection.length > 1) names.push('pri');
    if (this.hideable && this.hiddenRows.has(id)) names.push('off');
    return names.join(' ');
  }

  private markSelected(): void {
    for (const tr of this.body.querySelectorAll<HTMLTableRowElement>('tr[data-id]')) {
      tr.className = this.rowClass(tr.dataset.id!);
      tr.setAttribute('aria-selected', String(this.chosen.has(tr.dataset.id!)));
    }
  }

  private keepScroll(): void {
    if (this.sc.clientHeight > 0 && (this.sc.scrollTop !== this.scrolled[0] || this.sc.scrollLeft !== this.scrolled[1])) {
      [this.sc.scrollTop, this.sc.scrollLeft] = this.scrolled;
    }
  }

  private reveal(): void {
    const k = this._selected === null ? undefined : this.lineOf.get(this._selected);
    const tall = this.sc.clientHeight - THEAD_PX;
    if (k === undefined || tall <= 0) return;
    this.keepScroll();
    const y = k * this.rowPx;
    const top = this.sc.scrollTop;
    if (y < top) this.sc.scrollTop = y;
    else if (y + this.rowPx > top + tall) this.sc.scrollTop = y + this.rowPx - tall;
    this.scrolled = [this.sc.scrollTop, this.sc.scrollLeft];
    this.renderRows(false);
  }

  private announce(ids: readonly string[]): void {
    this.setSelection(ids);
    const k = this._selected === null ? undefined : this.index.get(this._selected);
    if (k === undefined) return;
    const row = this._rows[k]!;
    this.dispatchEvent(new CustomEvent<TableRowDetail>('tycho-select', { detail: { id: row.id, row, ids: this.selection }, bubbles: true, composed: true }));
  }

  private choose(row: TableRow): void {
    this.anchor = row.id;
    this.announce([row.id]);
  }

  private toggle(id: string): void {
    this.anchor = id;
    if (!this.chosen.has(id)) return this.announce([...this._selection, id]);
    if (this._selection.length > 1) this.announce(this._selection.filter((s) => s !== id));
  }

  private range(to: number): void {
    const from = (this.anchor === null ? undefined : this.index.get(this.anchor)) ?? to;
    const step = to >= from ? 1 : -1;
    const ids: string[] = [];
    for (let k = from; k !== to + step; k += step) ids.push(this._rows[k]!.id);
    this.announce(ids);
  }

  private pick(e: MouseEvent): void {
    const tr = (e.target as Element).closest<HTMLTableRowElement>('tr[data-id]');
    const k = tr === null ? undefined : this.index.get(tr.dataset.id!);
    if (k === undefined) return;
    const row = this._rows[k]!;
    if (this.pressed !== null) {
      this.pressed = null;
      return;
    }
    if ((e.target as Element).closest('.chev') !== null) return this.fold(row, !this.open.has(row.id));
    if ((e.target as Element).closest('.ey') !== null) return this.flip(row.id);
    if ((e.target as Element).closest('.act') !== null) {
      const ids = this.chosen.has(row.id) ? this.selection : [row.id];
      this.dispatchEvent(new CustomEvent<TableRowDetail>('tycho-action', { detail: { id: row.id, row, ids }, bubbles: true, composed: true }));
      return;
    }
    if (this.multiple && e.shiftKey) this.range(k);
    else if (this.multiple && (e.metaKey || e.ctrlKey)) this.toggle(row.id);
    else this.choose(row);
    this.sc.focus({ preventScroll: true });
  }

  private fold(row: TableRow, open: boolean): void {
    if ((row.children?.length ?? 0) === 0 || this.open.has(row.id) === open) return;
    const focused = this.root.activeElement?.classList.contains('chev') === true;
    if (open) this.open.add(row.id);
    else this.open.delete(row.id);
    this.unfold();
    this.renderRows(true);
    if (focused) this.body.querySelector<HTMLElement>(`tr[data-id="${globalThis.CSS.escape(row.id)}"] .chev`)?.focus();
  }

  private flip(id: string): void {
    const ids = this.chosen.has(id) ? this.selection : [id];
    const hidden = !this.hiddenRows.has(id);
    const detail: TableVisibilityDetail = { ids, hidden };
    if (!this.dispatchEvent(new CustomEvent('tycho-visibility', { detail, bubbles: true, composed: true, cancelable: true }))) return;
    for (const r of ids) {
      if (hidden) this.hiddenRows.add(r);
      else this.hiddenRows.delete(r);
    }
    this.renderRows(true);
  }

  private pressDown(e: PointerEvent): void {
    this.cancelPress();
    this.pressed = null;
    const tr = (e.target as Element).closest<HTMLTableRowElement>('tr[data-id]');
    if (e.pointerType !== 'touch' || !this.multiple || tr === null || (e.target as Element).closest('.act, .chev') !== null) return;
    this.press = { id: tr.dataset.id!, x: e.clientX, y: e.clientY };
    this.pressTimer = window.setTimeout(() => {
      const id = this.press?.id;
      this.press = null;
      if (id === undefined || !this.index.has(id)) return;
      this.pressed = id;
      this.toggle(id);
    }, LONG_PRESS_MS);
  }

  private cancelPress(): void {
    window.clearTimeout(this.pressTimer);
    this.press = null;
  }

  private key(e: KeyboardEvent): void {
    if (e.target !== this.sc || this._rows.length === 0) return;
    if (this.multiple && e.key === 'Escape' && this._selection.length > 1) {
      e.preventDefault();
      e.stopPropagation();
      return this.announce([this._selected!]);
    }
    if (this.multiple && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const all = this._rows.map((r) => r.id).filter((id) => id !== this._selected);
      return this.announce(this._selected === null ? all : [...all, this._selected]);
    }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && this._selected !== null) {
      const row = this._rows[this.index.get(this._selected) ?? -1];
      const open = e.key === 'ArrowRight';
      if (row !== undefined && (row.children?.length ?? 0) > 0 && this.open.has(row.id) !== open) {
        e.preventDefault();
        return this.fold(row, open);
      }
      return;
    }
    const page = Math.max(1, Math.floor((this.sc.clientHeight - THEAD_PX) / this.rowPx) - 1);
    const by = ({ ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity } as Record<string, number>)[e.key];
    if (by === undefined) return;
    e.preventDefault();
    const at = this._selected === null ? undefined : this.index.get(this._selected);
    const k = at === undefined ? 0 : Math.min(Math.max(at + by, 0), this._rows.length - 1);
    if (this.multiple && e.shiftKey) this.range(k);
    else this.choose(this._rows[k]!);
  }
}
