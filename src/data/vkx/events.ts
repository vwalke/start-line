/**
 * The timer events and line pings a race's payload carries in its JSON header. Some firmware
 * writes each line end about once a second all day (a 0x05 row per end per second, the position
 * wandering by centimeters), so an hour before a gun can hold thousands. Only the line as it
 * stood matters (src/data/vkx/merge.ts reads the latest of each end near the gun), so pings are
 * kept when an end moves, at a slow heartbeat, and always the latest of each end before the gun
 * and in the window; then capped, keeping those nearest the gun.
 */
import type { PayloadPing, PayloadTimer } from './compact';
import type { VkxLinePing, VkxTimerEvent } from './parse';
import { MAX_PINGS, MAX_TIMERS } from './validate';

/** A ping this far from the end's last kept one is a re-ping, m. */
export const PING_MOVE_M = 3;
/** An unmoved end is still kept this often. */
export const PING_HEARTBEAT_MS = 5 * 60_000;
/** Most pings and timer events in one payload: far under the validator's limits and the header's size cap. */
export const PAYLOAD_PINGS = 400;
export const PAYLOAD_TIMERS = 100;
/** The latest ping of each end up to this long after the gun is always kept (merge.ts looks that far). */
const AFTER_GUN_MS = 60_000;

const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number => {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  return Math.hypot(x, (b.lat - a.lat) * k) * 6_371_000;
};

/** 1e-7° (about a centimeter): the float32 rows carry noise digits that only bloat the header. */
const e7 = (x: number): number => Math.round(x * 1e7) / 1e7;

/** The closest `cap` to the gun, back in time order, always with `must`. */
function nearestToGun<T extends { t: number }>(xs: T[], gunMs: number, cap: number, must: Set<T> = new Set()): T[] {
  if (xs.length <= cap) return xs;
  const rest = xs.filter((x) => !must.has(x)).sort((a, b) => Math.abs(a.t - gunMs) - Math.abs(b.t - gunMs));
  const keep = new Set([...must, ...rest.slice(0, Math.max(0, cap - must.size))]);
  return xs.filter((x) => keep.has(x));
}

export function payloadPings(pings: readonly VkxLinePing[], gunMs: number, from: number, to: number): PayloadPing[] {
  const inWindow = pings.filter((p) => p.t >= from && p.t <= to && (p.end === 0 || p.end === 1) && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const kept: VkxLinePing[] = [];
  const must = new Set<VkxLinePing>();
  for (const end of [0, 1]) {
    const mine = inWindow.filter((p) => p.end === end).sort((a, b) => a.t - b.t);
    let last: VkxLinePing | null = null;
    for (const p of mine) {
      if (!last || metres(last, p) >= PING_MOVE_M || p.t - last.t >= PING_HEARTBEAT_MS) {
        kept.push(p);
        last = p;
      }
    }
    const atGun = mine.filter((p) => p.t <= gunMs + AFTER_GUN_MS).at(-1);
    for (const p of [atGun, mine.at(-1)]) {
      if (!p) continue;
      must.add(p);
      if (!kept.includes(p)) kept.push(p);
    }
  }
  kept.sort((a, b) => a.t - b.t || a.end - b.end);
  return nearestToGun(kept, gunMs, Math.min(PAYLOAD_PINGS, MAX_PINGS), must).map((p) => ({ t: p.t, end: p.end, lat: e7(p.lat), lon: e7(p.lon) }));
}

export function payloadTimers(timers: readonly VkxTimerEvent[], gunMs: number, from: number, to: number): PayloadTimer[] {
  const inWindow = timers.filter((e) => e.t >= from && e.t <= to);
  return nearestToGun(inWindow, gunMs, Math.min(PAYLOAD_TIMERS, MAX_TIMERS)).map((e) => ({ t: e.t, type: e.type, value: e.value }));
}
