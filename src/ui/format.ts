import { compassRound } from '../analysis/geo';
import type { BoatResult } from '../analysis/types';

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** "#851 Name", as the boat list labels boats (a boat log's own label as is); the id when the boat isn't known. */
export const boatLabel = (b: BoatResult | undefined, id: string): string =>
  b ? (b.labeled ? b.name : `#${b.sail}${b.name !== `#${b.sail}` ? ` ${b.name}` : ''}`) : id;

/** Longest name a chart writes beside a boat; the full label stays in the tables and the readout. */
export const SHORT_NAME_MAX = 14;

/**
 * A boat's name beside it on a chart: its sail number, or a boat log's name when it has no sail number (without a
 * " · second log" after it), cut to SHORT_NAME_MAX characters.
 */
export const boatShort = (b: Pick<BoatResult, 'sail' | 'name' | 'labeled'>): string => {
  if (!b.labeled || b.sail) return b.sail;
  const name = b.name.split(' · ')[0];
  return name.length > SHORT_NAME_MAX ? `${name.slice(0, SHORT_NAME_MAX - 1).trimEnd()}…` : name;
};

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st. */
export const ordinal = (n: number): string => {
  const m = n % 100;
  const suf = m > 10 && m < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suf}`;
};

export const f0 =(x: number | null | undefined): string => (x == null || !Number.isFinite(x) ? '—' : Math.round(x).toString());
export const f1 = (x: number | null | undefined): string => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(1));
export const f2 = (x: number | null | undefined): string => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(2));

/** Thousands separator: a narrow no-break space (SI style), so "12 345" never wraps or reads as a decimal. */
export const THOUSANDS = ' ';

/** Whole metres with a thousands separator: 1234.6 → "1 235". */
export const fM = (x: number | null | undefined): string =>
  x == null || !Number.isFinite(x) ? '—' : Math.round(x).toString().replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS);

/** A 0–1 fraction as a whole percent, rounded down so anything short of complete never reads 100%. */
export const pct = (x: number | null | undefined): string => (x == null || !Number.isFinite(x) ? '—' : `${Math.floor(x * 100 + 1e-9)}%`);

/** Whole compass degrees, never 360°. */
export const degLabel = (x: number | null | undefined): string =>
  x == null || !Number.isFinite(x) ? '—' : `${compassRound(x)}°`;

/** Signed TWA as S37° / P28°. */
export const twaLabel = (twa: number | null | undefined): string =>
  twa == null || !Number.isFinite(twa) ? '—' : `${twa >= 0 ? 'S' : 'P'}${Math.round(Math.abs(twa))}°`;

export function duration(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s)) return '—';
  const m = Math.floor(s / 60);
  const r = Math.round(s - m * 60);
  return r === 60 ? `${m + 1}:00` : `${m}:${String(r).padStart(2, '0')}`;
}

export function tzLabel(offsetMs: number): string {
  const h = offsetMs / 3_600_000;
  if (!h) return 'UTC';
  const sign = h > 0 ? '+' : '−';
  const abs = Math.abs(h);
  return `UTC${sign}${Number.isInteger(abs) ? abs : abs.toFixed(1)}`;
}

/** Clock time at a given UTC offset (from a milliseconds-since-epoch instant). */
export function localTime(ms: number | null, offsetMs: number): string {
  if (ms == null) return '—';
  return new Date(ms + offsetMs).toISOString().slice(11, 19);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function localDate(ms: number, offsetMs: number): string {
  const d = new Date(ms + offsetMs);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Viewer's UTC offset at `ms`, milliseconds east of UTC. */
export function viewerOffsetMs(ms: number): number {
  return -new Date(ms).getTimezoneOffset() * 60_000;
}

/**
 * Gun time for the header: the venue clock first, labelled "(local)",
 * then the viewer's own clock when that differs.
 */
export function gunTimeLine(ms: number, venueOffsetMs: number, viewerOff = viewerOffsetMs(ms)): string {
  const venue = `${localDate(ms, venueOffsetMs)} ${localTime(ms, venueOffsetMs)} (local)`;
  if (viewerOff === venueOffsetMs) return venue;
  const sameDate = localDate(ms, viewerOff) === localDate(ms, venueOffsetMs);
  const viewerClock = sameDate ? localTime(ms, viewerOff) : `${localDate(ms, viewerOff)} ${localTime(ms, viewerOff)}`;
  return `${venue} · ${viewerClock} where you are (${tzLabel(viewerOff)})`;
}

/** "4 legs", "1 leg". */
export const legCount = (n: number): string => `${n} leg${n === 1 ? '' : 's'}`;
