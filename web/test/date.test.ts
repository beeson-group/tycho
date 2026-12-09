import { describe, expect, it } from 'vitest';
import { epochMilliseconds, formatDate } from '../src/calendar';
import { partChars } from '../src/runtime/readouts';
import type { CalendarDate, Scene } from '../src/scene';
import type { SetCache } from '../src/evaluate/sets';

const day: CalendarDate = { epoch: '2000-01-01' };
const minute: CalendarDate = { epoch: '2000-01-01', to: 'minute' };
const j2000: CalendarDate = { epoch: '2000-01-01T12:00', to: 'minute' };

describe('a number shown as a date (date)', () => {
  it('counts a leap day in a leap year and not in a common year', () => {
    expect(formatDate(31 + 28, day)).toBe('2000-02-29');
    expect(formatDate(31 + 29, day)).toBe('2000-03-01');
    expect(formatDate(31 + 28, { epoch: '2100-01-01' })).toBe('2100-03-01');
    expect(formatDate(31 + 28, { epoch: '1900-01-01' })).toBe('1900-03-01');
  });

  it('goes back before the epoch for a negative number of days', () => {
    expect(formatDate(-10227.5, j2000)).toBe('1972-01-01 00:00');
    expect(formatDate(-0.5, j2000)).toBe('2000-01-01 00:00');
    expect(formatDate(-0.5 - 1e-6, j2000)).toBe('1999-12-31 23:59');
    expect(formatDate(-1, day)).toBe('1999-12-31');
    expect(formatDate(-1e-6, day)).toBe('1999-12-31');
  });

  it('shows the last minute of a year until the next year has begun', () => {
    expect(formatDate(366 - 1 / 1440, minute)).toBe('2000-12-31 23:59');
    expect(formatDate(366 - 1e-6, minute)).toBe('2000-12-31 23:59');
    expect(formatDate(366, minute)).toBe('2001-01-01 00:00');
    expect(formatDate(366 - 1e-6, day)).toBe('2000-12-31');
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

  it('takes an epoch of the years 0001 to 9999 to the day, the minute, or the second', () => {
    expect(epochMilliseconds('1970-01-01')).toBe(0);
    expect(epochMilliseconds('2000-01-01T12:00')).toBe(Date.UTC(2000, 0, 1, 12));
    expect(epochMilliseconds('2000-01-01T12:00:30')).toBe(Date.UTC(2000, 0, 1, 12, 0, 30));
    expect(epochMilliseconds('9999-12-31T23:59:59')).toBe(Date.UTC(9999, 11, 31, 23, 59, 59));
    for (const e of [
      '2001-02-29',
      '2000-13-01',
      '2000-00-10',
      '2000-01-00',
      '0000-01-01',
      '2000-01-01T24:00',
      '2000-01-01T00:60',
      '2000-01-01 00:00',
      '2000-1-1',
    ])
      expect(epochMilliseconds(e)).toBeNull();
  });
});
