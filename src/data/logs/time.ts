/**
 * Boat logs are filed and shown on the US Eastern clock (America/New_York, DST included), whatever the
 * viewer's own zone: a day is the Eastern calendar date of its guns, and every time on the boat-log pages
 * reads as Eastern, labeled ET. Shared by the server (functions/_logs.ts) and the pages (src/ui/logs/).
 */
export const LOG_TZ = 'America/New_York';

const dateParts = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });

const parts = (ms: number): Record<string, string> => Object.fromEntries(dateParts.formatToParts(ms).map((p) => [p.type, p.value]));

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 'YYYY-MM-DD': the Eastern calendar date of `ms`. */
export function easternDay(ms: number): string {
  const p = parts(ms);
  return `${p.year}-${p.month}-${p.day}`;
}

/** The instant the Eastern day `day` begins (midnight, EST or EDT as that date has it). */
export function easternDayStart(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  // Eastern midnight is 04:00 or 05:00 UTC; the one that reads as hour 0 of `day` in Eastern is it.
  for (const h of [4, 5]) {
    const at = Date.UTC(y, m - 1, d, h);
    const p = parts(at);
    if (p.hour === '00' && `${p.year}-${p.month}-${p.day}` === day) return at;
  }
  return Date.UTC(y, m - 1, d, 5);
}

/** The instant the Eastern day `day` ends (the next one's midnight). */
export function easternDayEnd(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return easternDayStart(new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10));
}

const clock = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, hour: 'numeric', minute: '2-digit' });
const clockSec = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' });
const zone = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, timeZoneName: 'short' });
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, weekday: 'short', month: 'short', day: 'numeric' });
const dayYearFmt = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** "1:55 PM" (Eastern). */
export const easternClock = (ms: number): string => clock.format(ms);
/** "1:55:20 PM" (Eastern). */
export const easternClockSec = (ms: number): string => clockSec.format(ms);
/** "EST" or "EDT", as Eastern is on that date. */
export const easternZone = (ms: number): string => zone.formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? 'ET';

/** A race's label until someone names it: "1:55 PM start". */
export const startLabel = (gunMs: number): string => `${easternClock(gunMs)} start`;

const noComma = (s: string): string => s.replace(/,/g, '');

/** "Sun Dec 6" for an Eastern day ('YYYY-MM-DD'). */
export function dayLabel(day: string): string {
  return noComma(dayFmt.format(easternDayStart(day) + 12 * 3_600_000));
}

/** "Sun Dec 6, 2026" for an Eastern day. */
export function dayLabelYear(day: string): string {
  const s = dayYearFmt.format(easternDayStart(day) + 12 * 3_600_000);
  // "Sun, Dec 6, 2026" → "Sun Dec 6, 2026"
  return s.replace(/^(\w+),/, '$1');
}
