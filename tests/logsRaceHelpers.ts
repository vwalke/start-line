/**
 * Synthetic boat logs for the boat-log race view's tests (no real log in the repo): a decoded "RVKX" payload of one
 * boat sailing a windward-leeward race at 10 Hz from 5 minutes before the gun, with line pings and timer events.
 *
 * The wind blows from `twd`; the line runs square to it, LINE_M long, centered on ORIGIN. The boat reaches in to the
 * line, starts BEHIND_M behind its middle at the gun, beats on alternating tacks `tackAngle` apart, runs back with
 * gybes, and does it again; its timer stops (RACE_END) as it gets back to the line.
 */
import type { PayloadHeader, PayloadPing, PayloadTimer, PayloadTrack } from '../src/data/vkx/compact';

export const ORIGIN = { lat: 38.97, lon: -76.48 };
export const GUN = Date.UTC(2026, 10, 15, 18, 15, 0); // 1:15 PM EST, Sun Nov 15 2026
export const LINE_M = 200;
const KN = 1852 / 3600;
const M_LAT = 111_320;
const M_LON = M_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);

export interface SynthOptions {
  twd?: number;
  tackAngle?: number;
  /** Seconds on each tack upwind (and each gybe downwind). */
  boardS?: number;
  /** Beat length up the wind, m. */
  beatM?: number;
  laps?: number;
  /** Behind the line at the gun, m. */
  behindM?: number;
  /** Along the line from its middle at the gun, m (+ toward the committee boat end). */
  alongM?: number;
  /** Pings: none, or the line as set (`shiftM` moves both ends square to the line, as another boat's slightly different pings). */
  pings?: boolean;
  shiftM?: number;
  /** A stale line pinged an hour earlier, which must be ignored. */
  stalePing?: boolean;
  sail?: string;
  /** Seed for the heading jitter. */
  seed?: number;
  /** Slow at the marks: `kn` for the first `s` seconds of each leg and its last `m` meters up (or down) the wind. */
  markSlow?: { kn: number; s: number; m: number };
}

const rad = (d: number): number => (d * Math.PI) / 180;

/** Local east/north metres → lat/lon. */
export const toLatLon = (e: number, n: number): { lat: number; lon: number } => ({ lat: ORIGIN.lat + n / M_LAT, lon: ORIGIN.lon + e / M_LON });

/** The line's ends for wind `twd`: pin to the left looking upwind, the committee boat to the right. */
export function lineEnds(twd: number, shiftM = 0): { pin: { lat: number; lon: number }; boat: { lat: number; lon: number } } {
  // Upwind unit vector u (toward where the wind comes from), right-hand r looking upwind.
  const u = [Math.sin(rad(twd)), Math.cos(rad(twd))];
  const r = [u[1], -u[0]];
  const h = LINE_M / 2;
  return {
    pin: toLatLon(-r[0] * h + u[0] * shiftM, -r[1] * h + u[1] * shiftM),
    boat: toLatLon(r[0] * h + u[0] * shiftM, r[1] * h + u[1] * shiftM),
  };
}

export function synthLog(o: SynthOptions = {}): PayloadTrack {
  const twd = o.twd ?? 0;
  const tackAngle = o.tackAngle ?? 80;
  const boardS = o.boardS ?? 90;
  const beatM = o.beatM ?? 900;
  const laps = o.laps ?? 2;
  const behind = o.behindM ?? 8;
  const along = o.alongM ?? 0;
  let seed = o.seed ?? 7;
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const u = [Math.sin(rad(twd)), Math.cos(rad(twd))];
  const r = [u[1], -u[0]];
  const t: number[] = [];
  const e: number[] = [];
  const n: number[] = [];
  const sog: number[] = [];
  const hdg: number[] = [];
  const heel: number[] = [];
  const pitch: number[] = [];
  // Starboard tack has the wind over the starboard side (heading left of the wind) and heels to port (roll −).
  const stbd = (twd - tackAngle / 2 + 360) % 360;
  const port = (twd + tackAngle / 2) % 360;
  let x = r[0] * along - u[0] * behind;
  let y = r[1] * along - u[1] * behind;
  // Pre-start: work back along the approach so the boat arrives at the gun spot.
  const preS = 300;
  const approach = (stbd + 180) % 360;
  const preKn = 4;
  const p0 = [x + Math.sin(rad(approach)) * preKn * KN * preS, y + Math.cos(rad(approach)) * preKn * KN * preS];
  const dt = 0.1;
  let px = p0[0];
  let py = p0[1];
  let ms = GUN - preS * 1000;
  const push = (h: number, kn: number, roll: number): void => {
    const jitter = rnd() * 3;
    t.push(Math.round(ms));
    e.push(px);
    n.push(py);
    sog.push(kn + rnd() * 0.2);
    hdg.push((h + jitter + 360) % 360);
    heel.push(roll + rnd() * 2);
    pitch.push(5 + rnd());
    px += Math.sin(rad(h)) * kn * KN * dt;
    py += Math.cos(rad(h)) * kn * KN * dt;
    ms += dt * 1000;
  };
  for (let k = 0; k < preS / dt; k++) push(stbd, preKn, -12);
  x = px;
  y = py;
  const upOf = (): number => (px - x) * u[0] + (py - y) * u[1];
  const timers: PayloadTimer[] = [
    { t: GUN - 5 * 60_000, type: 1, value: 300 },
    { t: GUN, type: 3, value: 0 },
  ];
  for (let lap = 0; lap < laps; lap++) {
    // Beat: alternate tacks, turning over 4 s through head to wind.
    let tack = 0;
    let onBoard = 0;
    let h = stbd;
    const slow = o.markSlow;
    let legFrom = ms;
    /** The leg's speed `kn`, or markSlow's at either end of it (`toGoM` from its mark). */
    const pace = (kn: number, toGoM: number): number => (slow && (ms - legFrom < slow.s * 1000 || toGoM < slow.m) ? slow.kn : kn);
    while (upOf() < beatM) {
      const want = tack % 2 === 0 ? stbd : port;
      if (onBoard >= boardS) {
        tack++;
        onBoard = 0;
      }
      const d = ((want - h + 540) % 360) - 180;
      const turning = Math.abs(d) > 1;
      h = (h + Math.sign(d) * Math.min(Math.abs(d), (tackAngle / 4) * dt) + 360) % 360;
      push(h, pace(turning ? 4 : 6, beatM - upOf()), turning ? 0 : tack % 2 === 0 ? -20 : 20);
      onBoard += dt;
    }
    // Run: gybe between broad reaches 30° either side of dead downwind.
    const down = (twd + 180) % 360;
    let gybe = 0;
    onBoard = 0;
    h = (down + 30) % 360;
    legFrom = ms;
    while (upOf() > 0) {
      const want = gybe % 2 === 0 ? (down + 30) % 360 : (down - 30 + 360) % 360;
      if (onBoard >= boardS) {
        gybe++;
        onBoard = 0;
      }
      const d = ((want - h + 540) % 360) - 180;
      h = (h + Math.sign(d) * Math.min(Math.abs(d), 15 * dt) + 360) % 360;
      push(h, pace(8, upOf()), gybe % 2 === 0 ? -8 : 8);
      onBoard += dt;
    }
  }
  timers.push({ t: Math.round(ms), type: 4, value: 0 });
  // A minute past the finish.
  for (let k = 0; k < 600; k++) push((twd + 90) % 360, 3, 0);
  const pings: PayloadPing[] = [];
  if (o.pings !== false) {
    const ends = lineEnds(twd, o.shiftM ?? 0);
    if (o.stalePing) {
      const old = lineEnds(twd, 400);
      pings.push({ t: GUN - 60 * 60_000, end: 0, ...old.pin }, { t: GUN - 60 * 60_000 + 1000, end: 1, ...old.boat });
    }
    // Set 10 min out, then the pin re-pinged 3 min out (the latest counts), and a ping well after the gun (ignored).
    const early = lineEnds(twd, (o.shiftM ?? 0) + 30);
    pings.push({ t: GUN - 10 * 60_000, end: 0, ...early.pin }, { t: GUN - 10 * 60_000 + 500, end: 1, ...ends.boat });
    pings.push({ t: GUN - 3 * 60_000, end: 0, ...ends.pin });
    pings.push({ t: GUN + 10 * 60_000, end: 0, ...lineEnds(twd, 300).pin });
  }
  const N = t.length;
  const lat = new Float64Array(N);
  const lon = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const p = toLatLon(e[i], n[i]);
    lat[i] = p.lat;
    lon[i] = p.lon;
  }
  const header = {
    format: 'recall-vkx',
    v: 1,
    event: 'boatlog',
    div: 'log',
    race: '202611151815',
    gunMs: GUN,
    sn: 0,
    sail: o.sail ?? 'USA 1',
    rateHz: 10,
    n: N,
    t0: t[0],
    t1: t[N - 1],
    cols: ['t', 'lat', 'lon', 'sog', 'cog', 'hdg', 'heel', 'pitch'],
    timers,
    pings,
    declinationRad: null,
    srcSha256: '0'.repeat(64),
    srcBytes: 1,
    kind: 'log',
    endMs: timers[timers.length - 1].t,
    estimatedEnd: false,
  } satisfies PayloadHeader;
  return {
    header,
    t: Float64Array.from(t),
    lat,
    lon,
    sog: Float32Array.from(sog),
    cog: Float32Array.from(hdg),
    heading: Float32Array.from(hdg),
    heel: Float32Array.from(heel),
    pitch: Float32Array.from(pitch),
  };
}
