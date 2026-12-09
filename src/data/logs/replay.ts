/**
 * The boat-log race page's plot (src/ui/logs/replay.ts), pure: an equal-area (sinusoidal) projection about the
 * fleet's middle, north up, fitted to a box; each boat's state at a time; the tracks thinned for drawing.
 * A boat's state before its first fix or after its last is held at that fix, so every boat is always drawn.
 */
import type { PayloadTrack } from '../vkx/compact';
import { median } from './geo';

const R = 6_371_000;
const RAD = Math.PI / 180;

export interface BoatState {
  lat: number;
  lon: number;
  /** Knots. */
  sog: number;
  /** Degrees true: the heading when the log has it, else the course. */
  hdg: number;
}

export interface Projection {
  /** Plot coordinates (y down) for a position. */
  xy(lat: number, lon: number): [number, number];
  width: number;
  height: number;
}

/** Fit every track into `width` × at most `maxHeight`, with `pad` all round; height follows the tracks' shape. */
export function projection(tracks: readonly Pick<PayloadTrack, 'lat' | 'lon'>[], o: { width: number; maxHeight: number; minHeight?: number; pad: number }): Projection {
  const lats: number[] = [];
  const lons: number[] = [];
  for (const t of tracks)
    for (let i = 0; i < t.lat.length; i += Math.max(1, Math.floor(t.lat.length / 400))) {
      lats.push(t.lat[i]);
      lons.push(t.lon[i]);
    }
  const lat0 = lats.length ? median(lats) : 0;
  const lon0 = lons.length ? median(lons) : 0;
  const raw = (lat: number, lon: number): [number, number] => [R * (lon - lon0) * RAD * Math.cos(lat * RAD), -R * (lat - lat0) * RAD];
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const t of tracks)
    for (let i = 0; i < t.lat.length; i++) {
      const [x, y] = raw(t.lat[i], t.lon[i]);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (!Number.isFinite(x0)) {
    x0 = y0 = -100;
    x1 = y1 = 100;
  }
  const spanX = Math.max(x1 - x0, 50);
  const spanY = Math.max(y1 - y0, 50);
  const inner = o.width - 2 * o.pad;
  let k = inner / spanX;
  let height = spanY * k + 2 * o.pad;
  if (height > o.maxHeight) {
    k = (o.maxHeight - 2 * o.pad) / spanY;
    height = o.maxHeight;
  }
  height = Math.max(height, o.minHeight ?? 0);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return {
    xy: (lat, lon) => {
      const [x, y] = raw(lat, lon);
      return [(x - cx) * k + o.width / 2, (y - cy) * k + height / 2];
    },
    width: o.width,
    height,
  };
}

/** The last sample at or before `t` (0 before the first). */
function indexAt(ts: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = ts.length - 1;
  if (hi < 0 || t <= ts[0]) return 0;
  if (t >= ts[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

const angleLerp = (a: number, b: number, f: number): number => {
  const d = ((b - a + 540) % 360) - 180;
  return (a + d * f + 360) % 360;
};

/** A boat's position, speed and heading at `t`, between fixes by straight line; held at the ends. */
export function stateAt(tr: PayloadTrack, t: number): BoatState {
  const n = tr.t.length;
  const i = indexAt(tr.t, t);
  const j = Math.min(i + 1, n - 1);
  const span = tr.t[j] - tr.t[i];
  const f = span > 0 ? Math.min(1, Math.max(0, (t - tr.t[i]) / span)) : 0;
  const hdgs = tr.heading ?? tr.cog;
  return {
    lat: tr.lat[i] + (tr.lat[j] - tr.lat[i]) * f,
    lon: tr.lon[i] + (tr.lon[j] - tr.lon[i]) * f,
    sog: tr.sog[i] + (tr.sog[j] - tr.sog[i]) * f,
    hdg: angleLerp(hdgs[i], hdgs[j], f),
  };
}

/** About `max` evenly spaced sample indexes, first and last kept. */
export function thinned(n: number, max: number): number[] {
  if (n <= 0) return [];
  const step = Math.max(1, Math.ceil(n / max));
  const out: number[] = [];
  for (let i = 0; i < n; i += step) out.push(i);
  if (out[out.length - 1] !== n - 1) out.push(n - 1);
  return out;
}

/** "2:30 after the start" / "4:30 before the start" / "At the start", for the scrubber. */
export function fromGun(t: number, gunMs: number): string {
  const s = Math.round((t - gunMs) / 1000);
  if (s === 0) return 'At the start';
  const a = Math.abs(s);
  const h = Math.floor(a / 3600);
  const m = Math.floor((a % 3600) / 60);
  const sec = a % 60;
  const clock = h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  return `${clock} ${s < 0 ? 'before' : 'after'} the start`;
}
