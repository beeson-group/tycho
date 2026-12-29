import type { ColormapName } from '../scene.js';
import { colorCode, cssColorHex } from './colors.js';
import { colormapCss, type ColormapId } from './colormaps.js';
import { icon } from './icons.js';
import { plainLabel, writeLabel } from './math.js';
import { drawMarker, plainText, type TextRun } from './paint.js';
import { partStyle } from './tokens.js';

/** The shape of the marker of a legend entry, as in the `shape` of a marker of a scene. */
export type LegendMarkerShape = 'disc' | 'ring' | 'square' | 'diamond' | 'triangle' | 'star' | 'cross' | 'plus';

/**
 * An entry of a legend, with its `id`, its `label`, e.g. "Catalog family, L1 Lyapunov", and one sample of what the panel displays. A `detail`, e.g. "CR3BP",
 * is written in the dimmed color on a second line below the label. The `id` is sent back in the event `tycho-legend-toggle`. The sample is a `line`, a `marker`, a `marker` on a `line`, a set of `points` in the given colors, `colors` displayed as
 * short lines side by side in the width and the opacity of `line`, or a `colormap` bar of the range `[from, to]` of a colormap, which is `[0, 1]` by
 * default. A marker is `size` CSS pixels wide, 8 by default, and a filled shape is outlined in `edge` when it is given, `edgeWidth` CSS pixels wide. A color
 * is a named color of a scene, e.g. `stable`, or any CSS color, and the foreground of the legend by default. A `hidden` entry is shown with a crossed-out
 * eye in place of its sample. The place of an `absent` entry is kept empty, so that no other entry is moved. An entry with `fixed` is not a hide/show button. An entry with a `group`, e.g. "Objects", is shown below a heading with this
 * name, which is written once before the first entry of a run of entries of the same group. A `removable` entry has a remove button, a cross, after its label. A line with `band` is displayed as
 * a round-capped band 8 CSS pixels wide, e.g. for a translucent sketch band, and a line with `heads` gets that many filled arrowheads, 1 or 2, pointing
 * along it at its middle, e.g. to tell orbits apart by their arrowheads. With an `alternate`, the text that the label has at other times, the label is as
 * wide as the wider of the two, so that no entry is moved when the label changes to it.
 */
export interface LegendEntry {
  id: string;
  label: string | readonly TextRun[];
  alternate?: string;
  detail?: string;
  line?: { color?: string; width?: number; dash?: readonly [number, number]; opacity?: number; band?: boolean; heads?: number };
  marker?: { shape?: LegendMarkerShape; color?: string; size?: number; edge?: string; edgeWidth?: number; opacity?: number };
  points?: readonly string[];
  colors?: readonly string[];
  colormap?: { name: ColormapName | readonly string[]; range?: readonly [number, number] };
  hidden?: boolean;
  absent?: boolean;
  fixed?: boolean;
  group?: string;
  removable?: boolean;
}

/** The detail of the event `tycho-legend-remove`, with the `panel` of the legend and the `id` of the entry whose remove button was pressed. */
export interface LegendRemoveDetail {
  panel: string;
  id: string;
}

/** The detail of the event `tycho-legend-toggle`, with the `panel` of the legend, the `id` of the entry, and whether the entry is now `hidden`. */
export interface LegendToggleDetail {
  panel: string;
  id: string;
  hidden: boolean;
}

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;
const HANDLE_PX = 22;
const TITLE_PX = 24;
const PAD_PX = 6;
const H = 10;
const MARKER_PX = 8;
const BAND_PX = 8;
const HEAD_PX = 7;
const HEAD_GAP_PX = 5;

const CSS = `
:host { display: block; width: max-content; max-width: 100%; font-size: 12px; line-height: 1; }
:host([hidden]) { display: none; }
.lg { display: flex; flex-direction: column; box-sizing: border-box; min-height: ${TITLE_PX + 8}px; max-height: var(--legend-room, none); padding: 2px 4px 4px; border: 1px solid var(--line);
  border-radius: 6px; background: var(--bg); }
.lg.closed { padding: 0 2px; }
button { display: flex; align-items: center; box-sizing: border-box; min-height: 24px; padding: 0; border: 0; border-radius: 4px; background: none; color: inherit;
  font: inherit; text-align: left; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
button:focus-visible { outline-offset: -1px; }
.head { flex: none; align-self: flex-start; gap: 4px; height: ${TITLE_PX}px; padding: 0 4px 0 2px; color: var(--dim); white-space: nowrap; }
.head svg { width: 14px; height: 14px; }
.lg.closed .head svg { transform: rotate(180deg); }
.absent { visibility: hidden; }
.list { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.lg.closed .list { display: none; }
.groups { display: grid; grid-auto-rows: minmax(24px, auto); }
.groups:empty { display: none; }
.rows { display: grid; grid-auto-flow: column; grid-template-rows: repeat(var(--rows, 1), minmax(24px, auto)); column-gap: var(--column-gap, 0); }
.row { display: flex; align-items: center; width: 100%; min-height: 24px; }
@media (hover: hover) { button.row:hover, .head:hover { background: color-mix(in srgb, var(--fg) 8%, transparent); } }
.smp { display: grid; place-items: center; flex: none; min-width: var(--handle, ${HANDLE_PX}px); min-height: 24px; margin-left: 2px; }
.smp canvas { display: block; }
.smp svg { width: 14px; height: 14px; }
.probe { display: none; }
.lb { padding: 0 6px 0 var(--pad, ${PAD_PX}px); white-space: nowrap; }
.alt { display: block; height: 0; overflow: hidden; visibility: hidden; }
.off .smp, .off .lb { color: var(--dim); }
.grp { display: flex; align-items: center; box-sizing: border-box; min-height: 24px; margin-top: 2px; padding: 0 4px 0 2px; border-top: 1px solid var(--line);
  color: var(--dim); white-space: nowrap; }
.item { display: flex; align-items: center; min-width: 0; min-height: 24px; }
.item > .row { flex: 1; min-width: 0; }
.item .lb { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.two { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 4px 0; }
.dt { color: var(--dim); }
.rm { display: grid; place-items: center; flex: none; width: 24px; height: 24px; color: var(--dim); }
.rm svg { width: 12px; height: 12px; }
@media (hover: hover) { .rm:hover { color: var(--fg); background: color-mix(in srgb, var(--fg) 8%, transparent); } }
`;

type Resolve = (color: string | undefined) => string;
type Ramp = (map: ColormapId) => (t: number) => string;

function drawSample(c: HTMLCanvasElement, e: LegendEntry, color: Resolve, ramp: Ramp, w: number): void {
  const m = e.marker;
  const edgeWidth = m === undefined ? 0 : (m.edgeWidth ?? (m.edge !== undefined ? 1 : 1.5));
  const h = Math.max(H, Math.ceil((m?.size ?? 0) + edgeWidth + 2));
  const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 2), 4);
  c.width = Math.round(w * ratio);
  c.height = h * ratio;
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const g = c.getContext('2d');
  if (g === null) return;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  const y = h / 2;
  const line = e.line ?? {};
  if (e.colormap !== undefined) {
    const [from, to] = e.colormap.range ?? [0, 1];
    const at = ramp(e.colormap.name);
    const grad = g.createLinearGradient(1, 0, w - 1, 0);
    for (let k = 0; k <= 8; k++) grad.addColorStop(k / 8, at(from + ((to - from) * k) / 8));
    g.fillStyle = grad;
    g.fillRect(1, y - 3, w - 2, 6);
  } else if (e.points !== undefined && e.points.length > 0) {
    const points = e.points;
    [4 / 22, 11 / 22, 18 / 22].forEach((x, k) => drawMarker(g, 'disc', x * w, y, 4.4, color(points[k % points.length]), null, 0));
  } else if (e.colors !== undefined && e.colors.length > 0) {
    const n = e.colors.length;
    const width = Math.min(line.width ?? 2, 3);
    g.globalAlpha = line.opacity ?? 1;
    e.colors.forEach((c, k) => {
      g.fillStyle = color(c);
      g.fillRect(1 + ((w - 2) * k) / n, y - width / 2, (w - 2) / n, width);
    });
  } else if (e.line !== undefined || m === undefined) {
    const band = line.band === true;
    const inset = band ? BAND_PX / 2 : 1;
    g.globalAlpha = line.opacity ?? 1;
    g.strokeStyle = color(line.color);
    g.lineWidth = band ? BAND_PX : Math.min(line.width ?? 2, 3);
    g.lineCap = band ? 'round' : 'butt';
    g.setLineDash(line.dash === undefined ? [] : line.dash.map((d) => d * 0.75));
    g.beginPath();
    g.moveTo(inset, y);
    g.lineTo(w - inset, y);
    g.stroke();
    const heads = Math.max(0, Math.min(2, Math.round(line.heads ?? 0)));
    g.fillStyle = color(line.color);
    for (let k = 0; k < heads; k++) {
      const tip = w / 2 + HEAD_PX / 2 + (HEAD_GAP_PX * (heads - 1)) / 2 - HEAD_GAP_PX * k;
      g.beginPath();
      g.moveTo(tip, y);
      g.lineTo(tip - HEAD_PX, y - HEAD_PX / 2);
      g.lineTo(tip - HEAD_PX, y + HEAD_PX / 2);
      g.closePath();
      g.fill();
    }
  }
  if (m !== undefined && e.colormap === undefined && e.points === undefined) {
    g.globalAlpha = m.opacity ?? 1;
    g.setLineDash([]);
    drawMarker(g, m.shape ?? 'disc', w / 2, y, m.size ?? MARKER_PX, color(m.color), m.edge === undefined ? null : color(m.edge), edgeWidth);
  }
  g.globalAlpha = 1;
}

/**
 * The legend of a panel, `<tycho-legend>`, with one line per entry, each with a sample of what the panel displays and a label. The sample and the label of an
 * entry are one button, the hide/show button. A hidden entry is shown with a crossed-out eye in place of its sample and with a dimmed label. The entries are
 * collapsed and expanded from the title "Legend". The page gives the entries in {@link entries}, and the legend is hidden while it does not have any.
 *
 * When an entry is pressed, its `hidden` is flipped and the event `tycho-legend-toggle` is sent with a {@link LegendToggleDetail}. The entry is kept as it was
 * when the page calls `preventDefault` on this event. When the remove button of an entry is pressed, the event `tycho-legend-remove` is sent with a
 * {@link LegendRemoveDetail}, and the page removes the entry from {@link entries}. When the title is pressed, the event `tycho-legend-collapse` is sent with `{ panel, collapsed }`. Both
 * events bubble out of the shadow root.
 */
export class TychoLegendElement extends Base {
  /** The panel of the legend, which is sent back in its events, and empty by default. */
  panel = '';
  /** Whether the legend is displayed for an exported image or video, in which its hidden entries are left out. */
  picture = false;
  /** The number of columns, which the entries fill from the top down, 1 by default. */
  columns = 1;
  /** The length of a sample in units of the font size, or null for the length of the runtime, 22 CSS pixels. */
  handleLength: number | null = null;
  /** The gap between a sample and its label in units of the font size, or null for the gap of the runtime, 6 CSS pixels. */
  handlePad: number | null = null;
  /** The gap between two columns in units of the font size, 2 by default. */
  columnSpacing = 2;

  private readonly root: ShadowRoot;
  private readonly box: HTMLDivElement;
  private readonly head: HTMLButtonElement;
  private readonly rows: HTMLDivElement;
  private readonly groups: HTMLDivElement;
  private list: LegendEntry[] = [];
  private readonly made = new Map<string, { row: HTMLElement; key: string; parts: HTMLElement[] }>();
  private readonly headings = new Map<string, HTMLElement>();
  private readonly samples = new Map<HTMLCanvasElement, LegendEntry>();
  private readonly probe: HTMLSpanElement;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.box = document.createElement('div');
    this.box.className = 'lg';
    this.box.setAttribute('role', 'group');
    this.box.setAttribute('aria-label', 'Legend');
    this.head = document.createElement('button');
    this.head.type = 'button';
    this.head.className = 'head';
    this.head.setAttribute('aria-expanded', 'true');
    this.head.setAttribute('aria-controls', 'rows');
    const title = document.createElement('span');
    title.textContent = 'Legend';
    this.head.append(title, icon('chevronDown'));
    this.rows = document.createElement('div');
    this.rows.className = 'rows';
    this.rows.id = 'rows';
    this.groups = document.createElement('div');
    this.groups.className = 'groups';
    const list = document.createElement('div');
    list.className = 'list';
    list.append(this.rows, this.groups);
    this.box.append(this.head, list);
    this.probe = document.createElement('span');
    this.probe.className = 'probe';
    this.root.append(partStyle(CSS), this.box, this.probe);
    this.head.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.dispatchEvent(new CustomEvent('tycho-legend-collapse', { detail: { panel: this.panel, collapsed: this.collapsed }, bubbles: true, composed: true }));
    });
    const click = (event: Event) => {
      const remove = (event.target as Element).closest('button.rm') as HTMLButtonElement | null;
      if (remove !== null) {
        const detail: LegendRemoveDetail = { panel: this.panel, id: remove.dataset.id! };
        this.dispatchEvent(new CustomEvent('tycho-legend-remove', { detail, bubbles: true, composed: true }));
        return;
      }
      const row = (event.target as Element).closest('button.row') as HTMLButtonElement | null;
      if (row !== null) this.press(row.dataset.id!);
    };
    this.rows.addEventListener('click', click);
    this.groups.addEventListener('click', click);
  }

  /** The entries, in the order in which they are shown. */
  get entries(): LegendEntry[] {
    return this.list.map((e) => ({ ...e }));
  }

  set entries(entries: readonly LegendEntry[]) {
    this.list = entries.map((e) => ({ ...e }));
    this.render();
  }

  /** Whether the entries are collapsed under the title. */
  get collapsed(): boolean {
    return this.box.classList.contains('closed');
  }

  set collapsed(collapsed: boolean) {
    this.box.classList.toggle('closed', collapsed);
    this.head.setAttribute('aria-expanded', String(!collapsed));
  }

  connectedCallback(): void {
    this.render();
  }

  /** Paints the samples again, e.g. after a change of the colors of the page or of `columns`, `handleLength`, or `handlePad`. */
  repaint(): void {
    if (!this.isConnected) return;
    const em = parseFloat(getComputedStyle(this).fontSize) || 12;
    const handle = this.handleLength === null ? HANDLE_PX : this.handleLength * em;
    const rows = Math.ceil(this.rows.childElementCount / Math.max(1, Math.round(this.columns)));
    const set = (name: string, value: string) => {
      if (this.rows.style.getPropertyValue(name) !== value) this.rows.style.setProperty(name, value);
    };
    set('--rows', String(Math.max(1, rows)));
    set('--column-gap', `${this.columnSpacing * em}px`);
    set('--handle', `${handle}px`);
    set('--pad', `${this.handlePad === null ? PAD_PX : this.handlePad * em}px`);
    const resolve: Resolve = (color) => {
      this.probe.style.color = color === undefined ? '' : colorCode(color, 'var(--fg)');
      return getComputedStyle(this.probe).color;
    };
    const ramp: Ramp = (map) => {
      const background = cssColorHex(getComputedStyle(this.box).backgroundColor) ?? undefined;
      const text = cssColorHex(resolve('text'))!;
      const codes = typeof map === 'string' ? map : map.map((c) => colorCode(c, text));
      return (t) => colormapCss(codes, t, background);
    };
    for (const [c, e] of this.samples) drawSample(c, e, resolve, ramp, handle);
  }

  /** Shows or hides the entry `id` without sending an event. */
  setHidden(id: string, hidden: boolean): void {
    const e = this.list.find((x) => x.id === id);
    if (e === undefined || (e.hidden ?? false) === hidden) return;
    e.hidden = hidden;
    this.render();
  }

  private press(id: string): void {
    const e = this.list.find((x) => x.id === id);
    if (e === undefined || e.fixed === true) return;
    const was = e.hidden ?? false;
    e.hidden = !was;
    this.render();
    const detail: LegendToggleDetail = { panel: this.panel, id, hidden: !was };
    if (this.dispatchEvent(new CustomEvent('tycho-legend-toggle', { detail, bubbles: true, composed: true, cancelable: true }))) return;
    e.hidden = was;
    this.render();
  }

  private render(): void {
    this.hidden = this.list.every((e) => e.absent === true || (this.picture && e.hidden === true));
    const focused = this.root.activeElement as HTMLElement | null;
    const focusedId = focused?.dataset.id;
    const focusedPart = focused?.classList.contains('rm') ? 1 : 0;
    const order: HTMLElement[] = [];
    const grouped: HTMLElement[] = [];
    const keep = new Set<string>();
    let group: string | undefined;
    for (const e of this.list) {
      if (this.picture && (e.hidden === true || e.absent === true)) continue;
      keep.add(e.id);
      if (e.group !== undefined && e.group !== group) grouped.push(this.heading(e.group));
      group = e.group;
      const key = JSON.stringify([e, this.picture]);
      const old = this.made.get(e.id);
      const into = e.group === undefined ? order : grouped;
      if (old !== undefined && old.key === key) {
        into.push(old.row);
        continue;
      }
      const fixed = e.fixed === true;
      const hidden = e.hidden === true;
      const label = plainText(e.label);
      const name = e.detail === undefined ? label : `${label} · ${plainLabel(e.detail)}`;
      const row = document.createElement(fixed ? 'div' : 'button');
      row.className = hidden ? 'row off' : 'row';
      row.dataset.id = e.id;
      if (row instanceof HTMLButtonElement) {
        row.type = 'button';
        row.setAttribute('aria-pressed', String(!hidden));
        row.title = `${hidden ? 'Show' : 'Hide'} ${name}`;
      }
      const smp = document.createElement('span');
      smp.className = 'smp';
      if (hidden) smp.append(icon('eyeOff'));
      else {
        const c = document.createElement('canvas');
        this.samples.set(c, e);
        smp.append(c);
      }
      const lb = document.createElement('span');
      lb.className = 'lb';
      writeLabel(lb, e.label);
      if (e.alternate !== undefined) {
        const alternate = document.createElement('span');
        alternate.className = 'alt';
        alternate.setAttribute('aria-hidden', 'true');
        writeLabel(alternate, e.alternate);
        lb.append(alternate);
      }
      if (e.detail === undefined) row.append(smp, lb);
      else {
        const dt = document.createElement('span');
        dt.className = 'lb dt';
        writeLabel(dt, e.detail);
        const two = document.createElement('span');
        two.className = 'two';
        two.append(lb, dt);
        row.append(smp, two);
        row.setAttribute('aria-label', name);
      }
      const parts: HTMLElement[] = [row];
      let outer: HTMLElement = row;
      if (e.removable === true && !this.picture) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'rm';
        rm.dataset.id = e.id;
        rm.setAttribute('aria-label', `Remove ${name}`);
        rm.title = `Remove ${name}`;
        rm.append(icon('x'));
        outer = document.createElement('div');
        outer.className = 'item';
        outer.append(row, rm);
        parts.push(rm);
      }
      outer.classList.toggle('absent', e.absent === true);
      old?.row.replaceWith(outer);
      this.made.set(e.id, { row: outer, key, parts });
      into.push(outer);
    }
    const used = new Set(grouped);
    for (const [name, heading] of [...this.headings]) if (!used.has(heading)) this.headings.delete(name);
    for (const id of [...this.made.keys()]) if (!keep.has(id)) this.made.delete(id);
    const now = [...this.rows.children];
    if (now.length !== order.length || now.some((c, i) => c !== order[i])) this.rows.replaceChildren(...order);
    const was = [...this.groups.children];
    if (was.length !== grouped.length || was.some((c, i) => c !== grouped[i])) this.groups.replaceChildren(...grouped);
    for (const c of [...this.samples.keys()]) if (!c.isConnected && ![...order, ...grouped].some((r) => r.contains(c))) this.samples.delete(c);
    this.repaint();
    const part = focusedId === undefined ? undefined : this.made.get(focusedId)?.parts[focusedPart];
    if (part !== undefined && this.root.activeElement !== part) part.focus({ preventScroll: true });
  }

  private heading(name: string): HTMLElement {
    let heading = this.headings.get(name);
    if (heading === undefined) {
      heading = document.createElement('div');
      heading.className = 'grp';
      const text = document.createElement('span');
      writeLabel(text, name);
      heading.append(text);
      this.headings.set(name, heading);
    }
    return heading;
  }
}
