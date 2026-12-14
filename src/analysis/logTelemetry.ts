/**
 * A boat-log start's telemetry series (ui/logs/telemetry.ts draws it in the race view's Race tab): every boat's speed,
 * VMG, TWA, heel and trim over the race, from its Vakaros log, with its tacks and gybes. Worked out in the worker
 * (worker.ts `log`), which holds the logs' tracks; the page gets the series.
 *
 * The figures are each boat's track at a moment (`readout`, between fixes as the map's boats are), sampled every
 * SAMPLE_MS and smoothed over SMOOTH_HALF samples either side. The tacks and gybes are the full view's own
 * (manoeuvres.ts detectManoeuvres on the analysis's wind), the ones its tables count.
 */
import { detectManoeuvres, type Manoeuvre } from './manoeuvres';
import { bearingVec, dot, len, sub, vecBearing, wrap180 } from './geo';
import { projectTrack, raceProjection } from './prepare';
import { makeTwdAt, windPoints } from './wind';
import type { BoatResult, LegKind, RaceAnalysis } from './types';
import type { RaceData, Track } from '../data/types';

/** One boat at a moment. */
export interface ReadoutRow {
  id: string;
  /** Knots. */
  sogKn: number;
  /** Signed TWA against the estimated wind, + starboard. */
  twaDeg: number;
  /** Speed made good along the leg's direction (up the wind before the gun and on beats, down it on runs), kn. */
  vmgKn: number;
  /** Heel, + to starboard; null without the IMU. */
  heelDeg: number | null;
  /** Trim, + bow up; null without the IMU. */
  trimDeg: number | null;
}

/** VMG's course over ground is read over this long either side of the moment, ms. */
const COG_SPAN_MS = 2_000;

const lerp = (a: number, b: number, f: number): number => a + (b - a) * f;
const angleLerp = (a: number, b: number, f: number): number => (a + wrap180(b - a) * f + 360) % 360;

/** The fix pair around `t` and the fraction between them (held at the ends). */
function around(t: ArrayLike<number>, at: number): [number, number, number] {
  const n = t.length;
  if (at <= t[0]) return [0, 0, 0];
  if (at >= t[n - 1]) return [n - 1, n - 1, 0];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (t[m] <= at) lo = m;
    else hi = m;
  }
  return [lo, hi, (at - t[lo]) / (t[hi] - t[lo] || 1)];
}

/** The leg boat `r` is on at `t`: its index (−1 before the gun, legs.length once finished). */
export function legAt(r: Pick<BoatResult, 'legs' | 'finishMs'>, gunMs: number, t: number): number {
  if (t < gunMs) return -1;
  if (r.finishMs != null && t >= r.finishMs) return r.legs.length;
  for (let i = r.legs.length - 1; i >= 0; i--) {
    const l = r.legs[i];
    if (l && t >= l.startMs) return i;
  }
  return 0;
}

/** A reach's direction: from its start to its end point (legPts), else the wind's beam. */
function courseOf(a: RaceAnalysis, li: number, twd: number): number {
  const p = a.legPts;
  if (p && p[li] && p[li + 1]) {
    const d = sub(p[li + 1], p[li]);
    if (len(d) > 0) return (Math.atan2(d[0], d[1]) * 180) / Math.PI;
  }
  return twd + 90;
}

/** Each racing boat at `t`, from the analysis input's tracks (the log thinned as the analysis reads it). */
export function readout(a: RaceAnalysis, data: Pick<RaceData, 'boats' | 'startLine'>, t: number): ReadoutRow[] {
  const proj = raceProjection(data);
  const twd = makeTwdAt(windPoints(a.wind), a.wind.twdAtGunDeg)(t);
  const rows: ReadoutRow[] = [];
  for (const r of a.boats) {
    const b = data.boats.find((x) => x.id === r.id);
    if (!b || !b.track.t.length) continue;
    const tr: Track = b.track;
    const [i, j, f] = around(tr.t, t);
    const sog = lerp(tr.sog[i], tr.sog[j], f);
    const hdg = angleLerp(tr.heading[i], tr.heading[j], f);
    const imu = (v: Float32Array | undefined): number | null => {
      if (!v) return null;
      const x = lerp(v[i], v[j], f);
      return Number.isFinite(x) ? x : null;
    };
    const li = legAt(r, a.meta.gunMs, t);
    const kind: LegKind = li < 0 ? 'upwind' : (a.legs[Math.min(li, a.legs.length - 1)]?.kind ?? 'upwind');
    const legDir = kind === 'upwind' ? twd : kind === 'downwind' ? twd + 180 : courseOf(a, Math.max(0, Math.min(li, a.legs.length - 1)), twd);
    // Over the ground, as the full view's VMG: the course made good over COG_SPAN_MS either side.
    const [i0, j0, f0] = around(tr.t, t - COG_SPAN_MS);
    const [i1, j1, f1] = around(tr.t, t + COG_SPAN_MS);
    const p0 = proj.toXY(lerp(tr.lat[i0], tr.lat[j0], f0), lerp(tr.lon[i0], tr.lon[j0], f0));
    const p1 = proj.toXY(lerp(tr.lat[i1], tr.lat[j1], f1), lerp(tr.lon[i1], tr.lon[j1], f1));
    const moved = sub(p1, p0);
    const cog = len(moved) > 0.5 ? vecBearing(moved) : hdg;
    // As the analysis: + starboard tack (the wind over the starboard side).
    rows.push({ id: r.id, sogKn: sog, twaDeg: wrap180(twd - hdg), vmgKn: sog * dot(bearingVec(cog), bearingVec(legDir)), heelDeg: imu(tr.roll), trimDeg: imu(tr.pitch) });
  }
  return rows;
}

export type TeleMetric = 'sog' | 'vmg' | 'twa' | 'heel' | 'trim';

export const TELE_METRICS: readonly { id: TeleMetric; label: string; unit: string; imu?: boolean }[] = [
  { id: 'sog', label: 'Speed', unit: 'kn' },
  { id: 'vmg', label: 'VMG', unit: 'kn' },
  { id: 'twa', label: 'TWA', unit: '°' },
  { id: 'heel', label: 'Heel', unit: '°', imu: true },
  { id: 'trim', label: 'Trim', unit: '°', imu: true },
];

/** The chart samples each boat this often, ms… */
export const SAMPLE_MS = 2_000;
/** …and smooths over this many samples either side (speed, VMG, heel, trim; TWA is left sharp so tacks stay crisp). */
const SMOOTH_HALF = 2;

export interface TeleBoat {
  id: string;
  /** One value per sample time; per metric. */
  v: Record<TeleMetric, Float32Array>;
  turns: Manoeuvre[];
}

export interface TeleSeries {
  t0: number;
  t1: number;
  t: Float64Array;
  boats: TeleBoat[];
  /** Some boat has heel and trim. */
  imu: boolean;
}

function smooth(v: Float32Array, half: number): Float32Array {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0;
    let n = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(v.length - 1, i + half); k++) {
      if (Number.isFinite(v[k])) {
        s += v[k];
        n++;
      }
    }
    out[i] = n ? s / n : NaN;
  }
  return out;
}

/** Every racing boat's figures from `t0` to `t1`. */
export function teleSeries(a: RaceAnalysis, data: Pick<RaceData, 'boats' | 'startLine'>, t0: number, t1: number): TeleSeries {
  const n = Math.max(2, Math.floor((t1 - t0) / SAMPLE_MS) + 1);
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) t[i] = Math.min(t1, t0 + i * SAMPLE_MS);
  const rows: ReadoutRow[][] = Array.from(t, (ms) => readout(a, data, ms));
  const proj = raceProjection(data);
  const twdAt = makeTwdAt(windPoints(a.wind), a.wind.twdAtGunDeg);
  let imu = false;
  const boats: TeleBoat[] = a.boats.map((r, bi) => {
    const pick = (f: (x: ReadoutRow) => number | null): Float32Array => Float32Array.from(rows, (rs) => {
      const x = rs.find((q) => q.id === r.id) ?? rs[bi];
      const v = x ? f(x) : null;
      return v == null ? NaN : v;
    });
    const heel = pick((x) => (x.heelDeg == null ? null : Math.abs(x.heelDeg)));
    if (heel.some(Number.isFinite)) imu = true;
    const b = data.boats.find((x) => x.id === r.id);
    const end = r.finishMs ?? (b?.track.t.length ? b.track.t[b.track.t.length - 1] : a.meta.gunMs);
    const tr = b ? projectTrack(b.track, proj) : null;
    const turns = tr && end > a.meta.gunMs ? detectManoeuvres(tr, twdAt, a.meta.gunMs, end, { headingSource: r.headingSource }) : [];
    return {
      id: r.id,
      v: {
        sog: smooth(pick((x) => x.sogKn), SMOOTH_HALF),
        vmg: smooth(pick((x) => x.vmgKn), SMOOTH_HALF),
        twa: pick((x) => x.twaDeg),
        heel: smooth(heel, SMOOTH_HALF),
        trim: smooth(pick((x) => x.trimDeg), SMOOTH_HALF),
      },
      turns,
    };
  });
  return { t0, t1, t, boats, imu };
}

