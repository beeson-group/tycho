import { formatFixed, type FixedFormat } from './fixed.js';
import { partStyle } from './tokens.js';

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;
const LENGTH: FixedFormat = { decimals: 1, integers: 9 };
const TIME: FixedFormat = { decimals: 6, integers: 3 };

const CSS = `
:host { display: flex; flex-wrap: wrap; column-gap: 1ch; color: var(--dim); font-size: 12px; line-height: 1.4; }
:host([hidden]) { display: none; }
span { white-space: pre; }
`;

/** The length unit of a system in km, and its time unit in s. */
export interface SystemUnits {
  length: number;
  time: number;
}

/**
 * The class of the `<tycho-units>` element, a line with the length of 1 DU in km and the time of 1 TU in days, for the display settings
 * of a page. The property {@link TychoUnitsElement.values} is set by the page for each system. Both numbers are written with a fixed
 * count of digits, in the same width for every system. Where the line is wider than its container, the time is displayed below the
 * length.
 *
 * @example
 * ```js
 * const line = document.createElement('tycho-units');
 * line.values = { length: 384400, time: 375200 };
 * settings.append(line);
 * ```
 */
export class TychoUnitsElement extends Base {
  private shown: SystemUnits = { length: NaN, time: NaN };
  private readonly parts = [document.createElement('span'), document.createElement('span')] as const;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).append(partStyle(CSS), ...this.parts);
  }

  /** The length of 1 DU in km, and the time of 1 TU in s. */
  get values(): SystemUnits {
    return this.shown;
  }

  set values(values: SystemUnits) {
    this.shown = { ...values };
    this.parts[0].textContent = `1 DU = ${formatFixed(values.length, LENGTH)} km,`;
    this.parts[1].textContent = `1 TU = ${formatFixed(values.time / 86400, TIME)} days`;
  }
}

export function defineUnits(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('tycho-units')) customElements.define('tycho-units', TychoUnitsElement);
}

declare global {
  interface HTMLElementTagNameMap {
    'tycho-units': TychoUnitsElement;
  }
}
