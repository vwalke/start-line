/**
 * One boat-log start as the app's race model: the uploaded logs (decoded "RVKX" payloads) become a `RaceData`, so
 * the full race view's analysis (analysis/analyze.ts) and its charts and tables run on them unchanged.
 *
 * - The start line comes from the boats' own line pings (0x05): each boat's latest ping of each end at the gun, and
 *   with several boats the median of theirs. Pin is the left end, the committee boat the right (as merge.ts).
 * - Each boat's track is the log thinned as an uploaded log is in a feed race (merge.ts mergeTrack: 5 Hz around the
 *   start, 1 Hz elsewhere), with its full-rate fixes alongside (`fullRate`), heading, heel and pitch from the IMU.
 * - There's no course, no finish line and no results: the sailor's own RACE_END press is a finish time for leg
 *   timing only (it is not a place), and the legs come from the boats' own turns (course.ts fleetTurns).
 * - No boat is ever flagged over early: there is no race committee call in a log.
 */
import { bowAheadM, classDims } from '../classes';
import type { Boat, BoatLog, LatLon, Line, RaceData } from '../types';
import type { PayloadTrack } from '../vkx/compact';
import { RACE_HZ, START_HZ, fullRateIn, mergeTrack, timerDeltaS } from '../vkx/merge';
import { boatLabel } from './boat';
import { metresBetween, median } from './geo';
import { LOG_TZ } from './time';

/** Pings older than this before the gun are a line from another start. */
export const LINE_PING_MAX_AGE_MS = 30 * 60_000;
/** Boats' pinged ends this far apart (m) are worth a caveat: someone's line is not the others'. */
export const LINE_SPREAD_WARN_M = 15;
/** A line end needs pings this far apart to be a line (two pings of one spot aren't), m. */
export const LINE_MIN_M = 10;
/** A RACE_END press later than this after the gun isn't taken as a finish. */
export const MAX_RACE_MS = 6 * 3_600_000;
/** A RACE_END press earlier than this after the gun isn't taken as a finish (a timer stopped by mistake). */
export const MIN_RACE_MS = 5 * 60_000;

export interface LogBoatInput {
  /** Stable id in this start (the upload's file id). */
  id: string;
  /** '' when the uploader gave only the boat's name. */
  sail: string;
  /** The boat's name, or null. */
  name?: string | null;
  boatClass: string | null;
  track: PayloadTrack;
  /** A second log of the same sail in this start ("second log"). */
  second?: boolean;
}

/** Where the start line came from: how many boats pinged it, and how far apart their ends were. */
export interface LogLine {
  line: Line;
  /** Boats whose pings set each end. */
  boats: number;
  /** The widest a boat's end sat from the line's, m (0 with one boat). */
  spreadM: number;
  /** When the ends were set (the latest ping of either end used), ms. */
  pingedMs: number;
}

export interface LogRace {
  data: RaceData;
  /** The pinged line; null when no boat pinged both ends (the analysis then gets a stand-in line, and nothing of the start is shown). */
  line: LogLine | null;
  /** The sailors' own finish presses (RACE_END), by boat id; absent for a boat without one. */
  finishPress: Map<string, number>;
}

/** The latest ping of `end` at the gun (before it, within LINE_PING_MAX_AGE_MS), else the first in the minute after. */
export function latestPing(tr: Pick<PayloadTrack, 'header'>, end: 0 | 1, gunMs: number): { t: number; lat: number; lon: number } | null {
  const mine = tr.header.pings.filter((p) => p.end === end && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const before = mine.filter((p) => p.t <= gunMs && p.t >= gunMs - LINE_PING_MAX_AGE_MS).sort((a, b) => b.t - a.t)[0];
  if (before) return before;
  return mine.filter((p) => p.t > gunMs && p.t <= gunMs + 60_000).sort((a, b) => a.t - b.t)[0] ?? null;
}

/** The start line from the boats' pings: each boat's latest pin and boat end at the gun, the median over boats. */
export function pingedLine(tracks: readonly Pick<PayloadTrack, 'header'>[], gunMs: number): LogLine | null {
  const ends = tracks
    .map((tr) => ({ pin: latestPing(tr, 0, gunMs), boat: latestPing(tr, 1, gunMs) }))
    .filter((e): e is { pin: NonNullable<typeof e.pin>; boat: NonNullable<typeof e.boat> } => !!e.pin && !!e.boat)
    .filter((e) => metresBetween(e.pin.lat, e.pin.lon, e.boat.lat, e.boat.lon) >= LINE_MIN_M);
  if (!ends.length) return null;
  const mid = (ps: { lat: number; lon: number }[]): LatLon => ({ lat: median(ps.map((p) => p.lat)), lon: median(ps.map((p) => p.lon)) });
  const left = mid(ends.map((e) => e.pin));
  const right = mid(ends.map((e) => e.boat));
  let spreadM = 0;
  for (const e of ends) spreadM = Math.max(spreadM, metresBetween(e.pin.lat, e.pin.lon, left.lat, left.lon), metresBetween(e.boat.lat, e.boat.lon, right.lat, right.lon));
  return { line: { left, right }, boats: ends.length, spreadM, pingedMs: Math.max(...ends.flatMap((e) => [e.pin.t, e.boat.t])) };
}

/** The boat's position at `t`, between fixes (held at the ends). */
function posAt(tr: Pick<PayloadTrack, 't' | 'lat' | 'lon'>, t: number): LatLon {
  const n = tr.t.length;
  let lo = 0;
  let hi = n - 1;
  if (t <= tr.t[0]) return { lat: tr.lat[0], lon: tr.lon[0] };
  if (t >= tr.t[hi]) return { lat: tr.lat[hi], lon: tr.lon[hi] };
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (tr.t[m] <= t) lo = m;
    else hi = m;
  }
  const f = (t - tr.t[lo]) / (tr.t[hi] - tr.t[lo] || 1);
  return { lat: tr.lat[lo] + (tr.lat[hi] - tr.lat[lo]) * f, lon: tr.lon[lo] + (tr.lon[hi] - tr.lon[lo]) * f };
}

/**
 * With no pinged line the analysis still needs one (it measures legs from it): a short stand-in across the fleet's
 * position at the gun, square to where it sailed in the first minute. Nothing of the start is shown from it.
 */
export function standInLine(tracks: readonly Pick<PayloadTrack, 't' | 'lat' | 'lon'>[], gunMs: number): Line {
  const at = tracks.map((tr) => posAt(tr, gunMs));
  const on = tracks.map((tr) => posAt(tr, gunMs + 60_000));
  const c = { lat: median(at.map((p) => p.lat)), lon: median(at.map((p) => p.lon)) };
  const k = Math.cos((c.lat * Math.PI) / 180);
  let dx = median(on.map((p, i) => (p.lon - at[i].lon) * k));
  let dy = median(on.map((p, i) => p.lat - at[i].lat));
  const n = Math.hypot(dx, dy);
  if (!(n > 0)) [dx, dy] = [0, 1];
  else [dx, dy] = [dx / n, dy / n];
  // 50 m each side, left looking along the course.
  const half = 50 / 111_320;
  return { left: { lat: c.lat + dx * half, lon: c.lon - (dy * half) / k }, right: { lat: c.lat - dx * half, lon: c.lon + (dy * half) / k } };
}

/** The sailor's RACE_END press after the gun (the first, in MIN_RACE_MS–MAX_RACE_MS), else null. */
export function finishPressMs(tr: Pick<PayloadTrack, 'header'>, gunMs: number): number | null {
  const e = tr.header.timers.filter((x) => x.type === 4 && x.t >= gunMs + MIN_RACE_MS && x.t <= gunMs + MAX_RACE_MS).sort((a, b) => a.t - b.t)[0];
  return e ? e.t : null;
}

/** The America/New_York offset from UTC at `ms`, ms (−5 h in winter, −4 h in summer). */
export function easternOffsetMs(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: LOG_TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms);
  const v = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000) * 60_000;
}

/** The start as a `RaceData`: every log a boat, the line from their pings. */
export function logRaceData(race: { gunMs: number; label: string; fleet: string | null; place: string }, boats: readonly LogBoatInput[]): LogRace {
  const gun = race.gunMs;
  const used = boats.filter((b) => b.track.t.length > 1);
  const line = pingedLine(
    used.map((b) => b.track),
    gun,
  );
  const startLine = line?.line ?? standInLine(
    used.map((b) => b.track),
    gun,
  );
  const classes = [...new Set(used.map((b) => b.boatClass).filter((c): c is string => !!c))];
  const boatClass = race.fleet ?? (classes.length === 1 ? classes[0] : '');
  const finishPress = new Map<string, number>();
  const out: Boat[] = used.map((b) => {
    const tr = b.track;
    const n = tr.t.length;
    const press = finishPressMs(tr, gun);
    if (press != null) finishPress.set(b.id, press);
    const info: BoatLog = {
      kind: 'vkx',
      rateHz: tr.header.rateHz,
      fromMs: tr.t[0],
      toMs: tr.t[n - 1],
      samples: n,
      startHz: START_HZ,
      raceHz: RACE_HZ,
      timerDeltaS: timerDeltaS(tr, gun),
      linePinM: null,
      lineBoatM: null,
    };
    const dims = classDims(b.boatClass ?? boatClass);
    // The boat's label ("Rhumb Line (USA 833)", else whichever was given) stands as its sail, and its name follows the
    // feed's unnamed boats (`#<sail>`), so every view shows the label once (owner and crew are never stored or shown).
    const label = boatLabel(b);
    return {
      id: b.id,
      sail: label,
      name: b.second ? 'second log' : `#${label}`,
      bowOffsetM: bowAheadM(null, dims),
      track: mergeTrack(null, tr, gun),
      finishMs: press,
      log: info,
      fullRate: fullRateIn(tr, gun),
    };
  });
  const data: RaceData = {
    source: { kind: 'vkx', label: 'Boat logs (Vakaros .vkx)' },
    eventName: race.place,
    division: boatClass,
    boatClass,
    raceNumber: 1,
    gunMs: gun,
    tzOffsetMs: easternOffsetMs(gun),
    startLine,
    finishLine: null,
    course: [],
    boats: out,
  };
  return { data, line, finishPress };
}
