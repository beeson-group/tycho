import type { CalendarDate } from './scene.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const EPOCH = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

function civilFromDays(days: number): [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, doy - Math.floor((153 * mp + 2) / 5) + 1];
}

const FIRST_MS = daysFromCivil(1, 1, 1) * DAY_MS;
const LAST_MS = (daysFromCivil(9999, 12, 31) + 1) * DAY_MS - 1;
const epochs = new Map<string, number | null>();

export function epochMilliseconds(epoch: string): number | null {
  let ms = epochs.get(epoch);
  if (ms !== undefined) return ms;
  const g = EPOCH.exec(epoch);
  ms = null;
  if (g !== null) {
    const [y, m, d, hh, mm, ss] = g.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number, number, number];
    const day = daysFromCivil(y, m, d);
    const [cy, cm, cd] = civilFromDays(day);
    if (y >= 1 && cy === y && cm === m && cd === d && hh < 24 && mm < 60 && ss < 60) ms = day * DAY_MS + ((hh * 60 + mm) * 60 + ss) * 1000;
  }
  epochs.set(epoch, ms);
  return ms;
}

const two = (n: number) => (n < 10 ? '0' : '') + n;

export function formatDate(days: number, date: CalendarDate): string {
  const minute = date.to === 'minute';
  const epoch = epochMilliseconds(date.epoch);
  if (Number.isNaN(days) || epoch === null) return minute ? '---------- --:--' : '----------';
  const t = Math.min(LAST_MS, Math.max(FIRST_MS, epoch + Math.round(days * DAY_MS)));
  const day = Math.floor(t / DAY_MS);
  const [y, m, d] = civilFromDays(day);
  const text = `${String(y).padStart(4, '0')}-${two(m)}-${two(d)}`;
  if (!minute) return text;
  const minutes = Math.floor((t - day * DAY_MS) / MINUTE_MS);
  return `${text} ${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}
