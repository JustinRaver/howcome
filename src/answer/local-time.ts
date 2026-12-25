import type { TraceHeader } from '../trace/format.js';

/** What the recorder adds about the clock of the program. */
export interface ClockHeader extends TraceHeader {
  /** Such as `Europe/Berlin`; missing when the program has changed it. */
  timeZone?: string;
}

/** The time zone that the program had all the time; null when it may have had another one meanwhile. */
export function timeZoneOf(header: ClockHeader): string | null {
  const mayChange = header.files.some(({ source }) => /\bTZ\b/.test(source));
  return header.timeZone === undefined || mayChange ? null : header.timeZone;
}

/** Methods of Date whose result depends on the time zone. */
const LOCAL =
  /^(get(Date|Day|Hours|Minutes|Month|FullYear|TimezoneOffset)|to(String|DateString|TimeString|Locale\w*String))$/;

export const isLocalMethod = (name: string): boolean => LOCAL.test(name);

/** A moment as the clock of a time zone shows it, such as `2026-02-28 16:00 UTC-08:00`; null for UTC itself. */
export function localTime(time: number, timeZone: string): string | null {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    era: 'short',
    timeZoneName: 'longOffset',
  }).formatToParts(time);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const offset = part('timeZoneName').replace('GMT', 'UTC');
  if (/^UTC([+-]00:00)?$/.test(offset) || part('era') !== 'AD') return null;
  const year = part('year').padStart(4, '0');
  return `${year}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} ${offset}`;
}
