/**
 * How the server sorts boat logs into days and races (functions/_logs.ts holds the storage; this is the
 * rule, pure, so it can be tested on its own):
 *
 *   - A day is the Eastern date of the gun (time.ts) and a place: a race joins the day of that date
 *     whose center is within 25 km of its gun position, the nearest if several; else a new day,
 *     centered on the gun position rounded to 0.01°.
 *   - Within the day, a boat joins the race whose gun is within 30 s of its own and whose position at
 *     the gun is within 2 km (the nearest gun if several, then the nearest position); else a new race.
 *     A race's gun and position are the medians of its boats'.
 */
import { median, metresBetween, round2 } from './geo';

export const DAY_RADIUS_M = 25_000;
export const RACE_GUN_MS = 30_000;
export const RACE_RADIUS_M = 2_000;

export interface At {
  lat: number;
  lon: number;
}

/** The day (of the gun's date already) a gun at `p` joins, or null for a new one. */
export function joinDay<T extends At>(days: readonly T[], p: At): T | null {
  let best: T | null = null;
  let bestM = Infinity;
  for (const d of days) {
    const m = metresBetween(d.lat, d.lon, p.lat, p.lon);
    if (m <= DAY_RADIUS_M && m < bestM) {
      best = d;
      bestM = m;
    }
  }
  return best;
}

/** A new day's center. */
export const dayCenter = (p: At): At => ({ lat: round2(p.lat), lon: round2(p.lon) });

/** The race (of the day) a boat's gun at `p` joins, or null for a new one. */
export function joinRace<T extends At & { gunMs: number }>(races: readonly T[], gunMs: number, p: At): T | null {
  let best: T | null = null;
  let bestDt = Infinity;
  let bestM = Infinity;
  for (const r of races) {
    const dt = Math.abs(r.gunMs - gunMs);
    if (dt > RACE_GUN_MS) continue;
    const m = metresBetween(r.lat, r.lon, p.lat, p.lon);
    if (m > RACE_RADIUS_M) continue;
    if (dt < bestDt || (dt === bestDt && m < bestM)) {
      best = r;
      bestDt = dt;
      bestM = m;
    }
  }
  return best;
}

/** A race's gun (whole ms) and position from its boats'. */
export function raceCenter(boats: readonly (At & { gunMs: number })[]): At & { gunMs: number } {
  return {
    gunMs: Math.round(median(boats.map((b) => b.gunMs))),
    lat: median(boats.map((b) => b.lat)),
    lon: median(boats.map((b) => b.lon)),
  };
}
