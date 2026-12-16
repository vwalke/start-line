/**
 * How the server sorts boat logs into days and races (functions/_logs.ts holds the storage; this is the
 * rule, pure, so it can be tested on its own):
 *
 *   - A day is the Eastern date of the gun (time.ts) and a place: a race joins the day of that date
 *     whose center is within 25 km of its gun position, the nearest if several; else a new day,
 *     centered on the gun position rounded to 0.01°.
 *   - Within the day, a boat joins the race whose gun is within 30 s of its own and whose position at
 *     the gun is within 2 km (the nearest gun if several, then the nearest position): it started with them.
 *   - Failing that, it joins a race it sailed (joinsBySailing): a boat whose timer read another gun, or
 *     that was away from the line at its gun (a late boat, another start sequence), still raced with
 *     them. Its gun is within 2 min of the race's (within 10 min only if its RACE_END press is within
 *     10 s of a boat's in the race), no boat it's measured against is of another class, and over the
 *     time both were racing it was within 300 m of one of the race's boats at least half the time, and
 *     for at least 15 min. Else a new race. Back-to-back races are further apart than 10 min, another
 *     fleet's start minutes later doesn't finish with this one, and a practice or stopped start (a gun
 *     and an end seconds later) has no time racing to share.
 *   - A race's gun and position are the medians of its starters' (startersOf): the boats that joined by
 *     the first rule, unless more of those that joined by sailing started together, which then are.
 */
import { median, metresBetween, round2 } from './geo';

export const DAY_RADIUS_M = 25_000;
export const RACE_GUN_MS = 30_000;
export const RACE_RADIUS_M = 2_000;
/** Sailed together: the gun differs by at most this… */
export const SAILED_GUN_MS = 2 * 60_000;
/** …or by at most this with RACE_END presses within FINISH_MATCH_MS of each other. */
export const SAILED_FAR_GUN_MS = 10 * 60_000;
export const FINISH_MATCH_MS = 10_000;
/** Within this of one of the race's boats counts as sailing with it, m. */
export const SAILED_NEAR_M = 300;
/** At least this long together, and this share of the time both were racing. */
export const SAILED_MIN_MS = 15 * 60_000;
export const SAILED_SHARE = 0.5;
/** Tracks are compared this often. */
export const SAILED_STEP_MS = 10_000;
/** No fix for longer than this is a hole: the boat's whereabouts there aren't known. */
export const SAILED_HOLE_MS = 30_000;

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

/** A boat's track in one race, as joinsBySailing reads it (a log payload: its header's gun and end, and its fixes). */
export interface RaceTrack {
  gunMs: number;
  /** Its RACE_END press, or the estimated end. */
  endMs: number;
  estimatedEnd: boolean;
  boatClass: string | null;
  t: ArrayLike<number>;
  lat: ArrayLike<number>;
  lon: ArrayLike<number>;
}

/** The fix at `ms`, between fixes; null outside the track or in a hole. */
function fixIn(tr: RaceTrack, ms: number): At | null {
  const n = tr.t.length;
  if (!n || ms < tr.t[0] || ms > tr.t[n - 1]) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (tr.t[m] <= ms) lo = m;
    else hi = m;
  }
  const dt = tr.t[hi] - tr.t[lo];
  if (dt > SAILED_HOLE_MS) return null;
  const f = dt > 0 ? (ms - tr.t[lo]) / dt : 0;
  return { lat: tr.lat[lo] + (tr.lat[hi] - tr.lat[lo]) * f, lon: tr.lon[lo] + (tr.lon[hi] - tr.lon[lo]) * f };
}

/**
 * Over the boat's race (its gun to its end), the time some boat of `fleet` was racing too, both tracks known
 * (`sharedMs`), and of that the time it was within SAILED_NEAR_M of the nearest such boat (`togetherMs`).
 */
export function sailedTogether(boat: RaceTrack, fleet: readonly RaceTrack[]): { sharedMs: number; togetherMs: number } {
  let sharedMs = 0;
  let togetherMs = 0;
  for (let t = boat.gunMs; t <= boat.endMs; t += SAILED_STEP_MS) {
    const me = fixIn(boat, t);
    if (!me) continue;
    let near = Infinity;
    for (const o of fleet) {
      if (t < o.gunMs || t > o.endMs) continue;
      const p = fixIn(o, t);
      if (p) near = Math.min(near, metresBetween(me.lat, me.lon, p.lat, p.lon));
    }
    if (near === Infinity) continue;
    sharedMs += SAILED_STEP_MS;
    if (near <= SAILED_NEAR_M) togetherMs += SAILED_STEP_MS;
  }
  return { sharedMs, togetherMs };
}

/**
 * Whether a boat that didn't start with a race (joinRace) sailed it: its time together with the race's boats (ms), or
 * null. `race.gunMs` is the race's gun; `race.boats` the tracks of (some of) its boats. Boats of another class than this
 * one's (both known) are no evidence.
 */
export function joinsBySailing(boat: RaceTrack, race: { gunMs: number; boats: readonly RaceTrack[] }): number | null {
  const dGun = Math.abs(boat.gunMs - race.gunMs);
  if (dGun > SAILED_FAR_GUN_MS) return null;
  const fleet = race.boats.filter((o) => !boat.boatClass || !o.boatClass || o.boatClass === boat.boatClass);
  if (!fleet.length) return null;
  if (dGun > SAILED_GUN_MS) {
    const finishedWith = !boat.estimatedEnd && fleet.some((o) => !o.estimatedEnd && Math.abs(o.endMs - boat.endMs) <= FINISH_MATCH_MS);
    if (!finishedWith) return null;
  }
  const { sharedMs, togetherMs } = sailedTogether(boat, fleet);
  return togetherMs >= SAILED_MIN_MS && togetherMs >= SAILED_SHARE * sharedMs ? togetherMs : null;
}

/**
 * A race's starters, whose gun and position are the race's (raceCenter): the boats that joined by gun and position
 * (`sailed` false), unless more of the race's boats started together (guns within RACE_GUN_MS and positions within
 * RACE_RADIUS_M of one of them), which then are. A race whose first boat joined late keeps that boat's gun until
 * the boats that started together outnumber it.
 */
export function startersOf<T extends At & { gunMs: number; sailed: boolean }>(boats: readonly T[]): T[] {
  const now = boats.filter((b) => !b.sailed);
  let best: T[] = now.length ? now : [...boats];
  for (const seed of boats) {
    const group = boats.filter((b) => Math.abs(b.gunMs - seed.gunMs) <= RACE_GUN_MS && metresBetween(b.lat, b.lon, seed.lat, seed.lon) <= RACE_RADIUS_M);
    if (group.length > best.length) best = group;
  }
  return best;
}
