import { describe, expect, it } from 'vitest';
import { formatDate } from '../src/calendar';
import { partChars } from '../src/runtime/readouts';
import type { CalendarDate, Scene } from '../src/scene';
import type { SetCache } from '../src/evaluate/sets';

const day: CalendarDate = { epoch: '2000-01-01' };
const minute: CalendarDate = { epoch: '2000-01-01', to: 'minute' };
const j2000: CalendarDate = { epoch: '2000-01-01T12:00', to: 'minute' };

describe('a number shown as a date (date)', () => {
  it('goes back before the epoch for a negative number of days', () => {
    expect(formatDate(-10227.5, j2000)).toBe('1972-01-01 00:00');
    expect(formatDate(-0.5, j2000)).toBe('2000-01-01 00:00');
    expect(formatDate(-0.5 - 1e-6, j2000)).toBe('1999-12-31 23:59');
    expect(formatDate(-1, day)).toBe('1999-12-31');
    expect(formatDate(-1e-6, day)).toBe('1999-12-31');
  });

  it('floors a value that rounding would carry into the next minute or day', () => {
    expect(formatDate(0.5 / 1440, minute)).toBe('2000-01-01 00:00');
    expect(formatDate(59.9 / 86400, minute)).toBe('2000-01-01 00:00');
    expect(formatDate(1 - 0.4 / 86400, minute)).toBe('2000-01-01 23:59');
    expect(formatDate(0.999, day)).toBe('2000-01-01');
  });

  it('shows the minute of a whole number of minutes computed in floating point, not the minute before', () => {
    for (let k = 0; k <= 3 * 1440; k++) {
      const h = Math.floor(k / 60) % 24;
      const want = `2000-01-0${1 + Math.floor(k / 1440)} ${String(h).padStart(2, '0')}:${String(k % 60).padStart(2, '0')}`;
      expect(formatDate(400 * (k / (400 * 1440)), minute)).toBe(want);
      expect(formatDate(k * (1 / 1440), minute)).toBe(want);
    }
  });

  it('agrees with Date.UTC over three centuries', () => {
    const epoch = Date.UTC(2000, 0, 1);
    for (let days = -36524 * 1.5; days < 36524 * 1.5; days += 97.123) {
      const t = new Date(epoch + Math.floor(Math.round(days * 86400000) / 60000) * 60000);
      const pad = (n: number) => String(n).padStart(2, '0');
      const want = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
      expect(formatDate(days, minute)).toBe(want);
    }
  });

  it('writes the years below 1000 with four digits', () => {
    expect(formatDate(0, { epoch: '0001-01-01' })).toBe('0001-01-01');
    expect(formatDate(365, { epoch: '0099-03-01T06:30', to: 'minute' })).toBe('0100-03-01 06:30');
  });

  it('clamps to the years 0001 to 9999, and shows nothing for NaN in a readout that keeps the width of the date', () => {
    expect(formatDate(-1e9, minute)).toBe('0001-01-01 00:00');
    expect(formatDate(1e9, minute)).toBe('9999-12-31 23:59');
    expect(formatDate(-Infinity, day)).toBe('0001-01-01');
    expect(formatDate(Infinity, day)).toBe('9999-12-31');
    expect(formatDate(1e308, day)).toBe('9999-12-31');
    expect(formatDate(NaN, minute)).toBe('');
    expect(formatDate(NaN, day)).toBe('');
    expect(formatDate(0, { epoch: '2000-02-30' })).toBe('');
    expect(partChars({} as Scene, {} as SetCache, { clock: 'value', date: minute })).toBe(16);
    expect(partChars({} as Scene, {} as SetCache, { clock: 'value', date: day })).toBe(10);
  });

  it('has 10 characters to the day and 16 to the minute', () => {
    for (const x of [-1e9, -730000.25, -1, 0, 0.75, 59.5, 3652.5, 1e9]) {
      expect(formatDate(x, day)).toHaveLength(10);
      expect(formatDate(x, minute)).toHaveLength(16);
    }
  });
});
