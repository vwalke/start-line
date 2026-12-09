/**
 * The races in one boat's .vkx log, found from the boat's own start timer (no feed needed). Pure:
 * the browser worker runs it before upload and the tests run it on fixtures.
 *
 *   - Each RACE_START timer event (type 3) is a gun, at the event's GPS time.
 *   - A second gun within 30 min of the one before, with no RACE_END (type 4) between, is a restart:
 *     the later gun stands (as rebuilt races do, src/data/orphans.ts).
 *   - The end: the first RACE_END after the gun (and before the next gun); else gun + 2 h, or 5 min
 *     before the next gun if that's sooner (an estimated end). Always clipped to the log's last fix.
 *   - Position at the gun: the boat's fix interpolated at the gun.
 *   - A race with under 10 min logged after its gun, or under 1 km sailed from gun to end, is listed as
 *     skipped (the review lets the sailor include it anyway).
 *   - At most 12 races a file (the server holds to that too).
 */
import { metresBetween } from './geo';
import type { VkxLog } from '../vkx/parse';

export const RACE_START = 3;
export const RACE_END = 4;
export const RESTART_MS = 30 * 60_000;
export const DEFAULT_RACE_MS = 2 * 3_600_000;
export const BEFORE_NEXT_GUN_MS = 5 * 60_000;
export const MIN_LOGGED_MS = 10 * 60_000;
export const MIN_SAILED_M = 1_000;
/** The payload's window around the race: from 5 min before the gun to 2 min after the end. */
export const PRE_GUN_MS = 5 * 60_000;
export const POST_END_MS = 2 * 60_000;
export const MAX_RACES_PER_FILE = 12;
/** Fixes further apart than this don't count as logged time between them. */
const LOGGED_STEP_MS = 10_000;
/** Distance sailed is measured between fixes at least this far apart, so GPS jitter at 10 Hz doesn't add up. */
const SAILED_STEP_MS = 5_000;

export type SkipReason = 'short' | 'still';

export interface FoundRace {
  gunMs: number;
  endMs: number;
  estimatedEnd: boolean;
  /** The boat's fix at the gun. */
  lat: number;
  lon: number;
  /** The payload's window. */
  fromMs: number;
  toMs: number;
  /** Time logged between the gun and the end, ms; distance sailed in it, m. */
  loggedMs: number;
  sailedM: number;
  /** Why it is skipped unless included, or null. */
  skip: SkipReason | null;
  /** Earlier guns this one restarted. */
  restarts: number;
}

export interface Detection {
  races: FoundRace[];
  /** The log has no RACE_START at all. */
  noTimer: boolean;
  /** Races past MAX_RACES_PER_FILE, left out. */
  over: number;
}

type LogLike = Pick<VkxLog, 'timers'> & { pos: Pick<VkxLog['pos'], 'n' | 't' | 'lat' | 'lon'> };

/** First index with t[k] >= x (binary search). */
function lowerBound(t: ArrayLike<number>, n: number, x: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The fix at `ms`, interpolated between the fixes either side (held at the ends of the log). */
export function fixAt(pos: LogLike['pos'], ms: number): { lat: number; lon: number } {
  const n = pos.n;
  const k = lowerBound(pos.t, n, ms);
  if (k <= 0) return { lat: pos.lat[0], lon: pos.lon[0] };
  if (k >= n) return { lat: pos.lat[n - 1], lon: pos.lon[n - 1] };
  const t0 = pos.t[k - 1];
  const t1 = pos.t[k];
  const f = t1 > t0 ? (ms - t0) / (t1 - t0) : 0;
  return { lat: pos.lat[k - 1] + (pos.lat[k] - pos.lat[k - 1]) * f, lon: pos.lon[k - 1] + (pos.lon[k] - pos.lon[k - 1]) * f };
}

/** Time logged in [a, b] and distance sailed in it. */
function coverage(pos: LogLike['pos'], a: number, b: number): { loggedMs: number; sailedM: number } {
  const n = pos.n;
  let k = lowerBound(pos.t, n, a);
  let loggedMs = 0;
  let sailedM = 0;
  let anchor = k;
  for (k = k + 1; k < n && pos.t[k] <= b; k++) {
    const dt = pos.t[k] - pos.t[k - 1];
    if (dt <= LOGGED_STEP_MS) loggedMs += dt;
    if (pos.t[k] - pos.t[anchor] >= SAILED_STEP_MS) {
      if (pos.t[k] - pos.t[k - 1] <= LOGGED_STEP_MS) sailedM += metresBetween(pos.lat[anchor], pos.lon[anchor], pos.lat[k], pos.lon[k]);
      anchor = k;
    }
  }
  return { loggedMs, sailedM };
}

export function detectRaces(log: LogLike): Detection {
  const starts = log.timers.filter((e) => e.type === RACE_START).sort((a, b) => a.t - b.t);
  const ends = log.timers.filter((e) => e.type === RACE_END).map((e) => e.t).sort((a, b) => a - b);
  if (!starts.length || !log.pos.n) return { races: [], noTimer: !starts.length, over: 0 };

  const guns: { t: number; restarts: number }[] = [];
  for (const s of starts) {
    const prev = guns.at(-1);
    if (prev && s.t - prev.t <= RESTART_MS && !ends.some((e) => e > prev.t && e < s.t)) {
      guns[guns.length - 1] = { t: s.t, restarts: prev.restarts + 1 };
      continue;
    }
    guns.push({ t: s.t, restarts: 0 });
  }

  const last = log.pos.t[log.pos.n - 1];
  const races: FoundRace[] = guns.map((g, i) => {
    const next = guns[i + 1]?.t ?? Infinity;
    const end = ends.find((e) => e > g.t && e < next);
    let endMs = end ?? Math.min(g.t + DEFAULT_RACE_MS, next - BEFORE_NEXT_GUN_MS);
    endMs = Math.max(g.t, Math.min(endMs, last));
    const at = fixAt(log.pos, g.t);
    const c = coverage(log.pos, g.t, endMs);
    return {
      gunMs: g.t,
      endMs,
      estimatedEnd: end === undefined,
      lat: at.lat,
      lon: at.lon,
      fromMs: g.t - PRE_GUN_MS,
      toMs: endMs + POST_END_MS,
      loggedMs: c.loggedMs,
      sailedM: c.sailedM,
      skip: c.loggedMs < MIN_LOGGED_MS ? 'short' : c.sailedM < MIN_SAILED_M ? 'still' : null,
      restarts: g.restarts,
    };
  });
  return { races: races.slice(0, MAX_RACES_PER_FILE), noTimer: false, over: Math.max(0, races.length - MAX_RACES_PER_FILE) };
}
