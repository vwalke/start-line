/**
 * Boat-log test bits: synthetic Vakaros logs (a boat beating back and forth at a steady speed, with whatever timer
 * events a test wants), their payloads, and /api/logs requests. Every time is passed in: nothing reads the clock.
 */
import { createHash } from 'node:crypto';
import type { VkxLog, VkxTimerEvent } from '../src/data/vkx/parse';
import { detectRaces, fixAt, RACE_END, RACE_START, type FoundRace } from '../src/data/logs/detect';
import { logPayloadFor } from '../src/data/logs/payload';
import { ORIGIN } from './paywallHelpers';

export const START = RACE_START;
export const END = RACE_END;

export const ANNAPOLIS = { lat: 38.9585, lon: -76.4407 };

const nameOf = (type: number): VkxTimerEvent['name'] => (type === START ? 'RACE_START' : type === END ? 'RACE_END' : 'UNKNOWN') as VkxTimerEvent['name'];

export interface SynthOpts {
  /** First fix, ms. */
  t0: number;
  /** Minutes logged. */
  minutes: number;
  rateHz?: number;
  lat?: number;
  lon?: number;
  /** m/s; 0 for a boat at the dock. */
  speed?: number;
  /** Mean course, degrees; the boat tacks ±40° about it every 3 minutes. */
  course?: number;
  timers?: { t: number; type: number; value?: number }[];
  /** Extra spans with no fixes, [from, to) ms. */
  pauses?: [number, number][];
  /** The time the boat is at (lat, lon); default its first fix. */
  anchorMs?: number;
}

/** A plausible log: fixes at `rateHz`, zig-zagging upwind at `speed`. */
export function synthLog(o: SynthOpts): VkxLog {
  const hz = o.rateHz ?? 2;
  const dt = 1000 / hz;
  const n0 = Math.round((o.minutes * 60_000) / dt);
  const speed = o.speed ?? 3;
  const course = o.course ?? 0;
  const ts: number[] = [];
  for (let i = 0; i < n0; i++) {
    const t = o.t0 + i * dt;
    if (o.pauses?.some(([a, b]) => t >= a && t < b)) continue;
    ts.push(t);
  }
  const n = ts.length;
  const pos = {
    n,
    t: new Float64Array(n),
    lat: new Float64Array(n),
    lon: new Float64Array(n),
    latE7: new Int32Array(n),
    lonE7: new Int32Array(n),
    sog: new Float32Array(n),
    cog: new Float32Array(n),
    heading: new Float32Array(n),
    heel: new Float32Array(n),
    pitch: new Float32Array(n),
  };
  let lat = o.lat ?? ANNAPOLIS.lat;
  let lon = o.lon ?? ANNAPOLIS.lon;
  for (let i = 0; i < n; i++) {
    const t = ts[i];
    const leg = Math.floor((t - o.t0) / 180_000) % 2;
    const cog = (course + (leg ? 40 : -40) + 360) % 360;
    if (i) {
      const step = (speed * (t - ts[i - 1])) / 1000;
      lat += (step * Math.cos((cog * Math.PI) / 180)) / 111_320;
      lon += (step * Math.sin((cog * Math.PI) / 180)) / (111_320 * Math.cos((lat * Math.PI) / 180));
    }
    pos.t[i] = t;
    pos.latE7[i] = Math.round(lat * 1e7);
    pos.lonE7[i] = Math.round(lon * 1e7);
    pos.lat[i] = pos.latE7[i] / 1e7;
    pos.lon[i] = pos.lonE7[i] / 1e7;
    pos.sog[i] = speed;
    pos.cog[i] = cog;
    pos.heading[i] = cog;
    pos.heel[i] = speed ? (leg ? 12 : -12) : 0;
    pos.pitch[i] = 0;
  }
  if (o.anchorMs !== undefined && n) {
    const at = fixAt(pos, o.anchorMs);
    const dLat = (o.lat ?? ANNAPOLIS.lat) - at.lat;
    const dLon = (o.lon ?? ANNAPOLIS.lon) - at.lon;
    for (let i = 0; i < n; i++) {
      pos.latE7[i] = Math.round((pos.lat[i] + dLat) * 1e7);
      pos.lonE7[i] = Math.round((pos.lon[i] + dLon) * 1e7);
      pos.lat[i] = pos.latE7[i] / 1e7;
      pos.lon[i] = pos.lonE7[i] / 1e7;
    }
  }
  const timers: VkxTimerEvent[] = (o.timers ?? []).map((e) => ({ t: e.t, type: e.type, name: nameOf(e.type), value: e.value ?? 0 }));
  return {
    version: 1,
    bytes: n * 40,
    parsedBytes: n * 40,
    counts: { '0x02': n },
    pos,
    timers,
    pings: [],
    declination: [],
    config: { rateHz: hz, bodyFixed: true },
    stop: null,
    skipped: null,
    newerVersion: false,
  };
}

export const iso = (s: string): number => Date.parse(s);

/**
 * A log with one start: fixes from 15 min before the gun to `after` minutes after it, ending the race at `endAfter` min
 * if set; the boat is at (lat, lon) at the gun.
 */
export function oneRaceLog(gun: number, o: Partial<SynthOpts> & { after?: number; endAfter?: number } = {}): VkxLog {
  const after = o.after ?? 50;
  return synthLog({
    anchorMs: gun,
    ...o,
    t0: gun - 15 * 60_000,
    minutes: 15 + after,
    timers: [{ t: gun, type: START }, ...(o.endAfter ? [{ t: gun + o.endAfter * 60_000, type: END }] : []), ...(o.timers ?? [])],
  });
}

let srcN = 0;
/** A distinct source file id (the SHA-256 the worker takes of the .vkx), or the one given. */
export const src = (tag?: string): { sha256: string; bytes: number } => ({ sha256: createHash('sha256').update(tag ?? `src${++srcN}`).digest('hex'), bytes: 123_456 });

/** The gzipped payload of `log`'s race `i` (default the first). */
export async function payloadOf(log: VkxLog, boat: { sail: string; boatClass?: string | null }, source = src(), i = 0): Promise<Uint8Array> {
  const r: FoundRace | undefined = detectRaces(log).races[i];
  if (!r) throw new Error('synth log has no race');
  const p = await logPayloadFor(log, r, boat, source);
  if (!p) throw new Error('synth log race has no fixes');
  return p.bytes;
}

export function uploadReq(body: Uint8Array | string, cookie: string | null, o: { type?: string; origin?: string | null } = {}): Request {
  const headers: Record<string, string> = { 'content-type': o.type ?? 'application/octet-stream' };
  if (cookie) headers.cookie = cookie;
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return new Request(`${ORIGIN}/api/logs/upload`, { method: 'POST', body: typeof body === 'string' ? body : new Uint8Array(body), headers });
}

export function getReq(path: string, cookie: string | null): Request {
  return new Request(`${ORIGIN}/api/logs${path}`, { headers: cookie ? { cookie } : {} });
}

export function jsonReq(path: string, body: unknown, cookie: string | null, method = 'POST'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: ORIGIN };
  if (cookie) headers.cookie = cookie;
  return new Request(`${ORIGIN}/api/logs${path}`, { method, body: method === 'DELETE' ? undefined : JSON.stringify(body), headers });
}

export function delReq(id: string, cookie: string | null): Request {
  const headers: Record<string, string> = { origin: ORIGIN };
  if (cookie) headers.cookie = cookie;
  return new Request(`${ORIGIN}/api/logs/file/${id}`, { method: 'DELETE', headers });
}
