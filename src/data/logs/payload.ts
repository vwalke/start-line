/**
 * One found race (detect.ts) as the compact "RVKX" payload a boat log uploads: the boat's fixes from
 * 5 min before the gun to 2 min after the end, at the log's full rate, with the header's log variant
 * (PayloadHeader.kind 'log': placeholder ids, the sail and class the uploader typed, the race's end,
 * no boat name). Nothing outside the window (the dock, the sail out) leaves the phone.
 */
import { encodePayload, type PayloadHeader } from '../vkx/compact';
import { logSummary, type VkxLog } from '../vkx/parse';
import { LOG_DIV, LOG_EVENT, LOG_SN, logRaceId } from '../vkx/validate';
import type { FoundRace } from './detect';

/** Timer events and line pings are kept from this long before the gun (the line is pinged 5–20 min out). */
export const EVENTS_PRE_GUN_MS = 60 * 60_000;

export type LogHeaderInput = Omit<PayloadHeader, 'cols' | 'n' | 't0' | 't1' | 'format' | 'v'>;

export function logHeader(log: VkxLog, r: FoundRace, boat: { sail: string; boatClass?: string | null }, src: { sha256: string; bytes: number }, t0: number, t1: number): LogHeaderInput {
  // The validator wants every event within an hour of the samples.
  const from = Math.max(r.gunMs - EVENTS_PRE_GUN_MS, t0 - 3_600_000);
  const to = Math.min(r.toMs, t1 + 3_600_000);
  const decl = log.declination.filter((d) => d.t <= r.toMs).at(-1);
  return {
    event: LOG_EVENT,
    div: LOG_DIV,
    race: logRaceId(r.gunMs),
    gunMs: r.gunMs,
    sn: LOG_SN,
    sail: boat.sail,
    rateHz: logSummary(log).rateHz,
    timers: log.timers.filter((e) => e.t >= from && e.t <= to).map((e) => ({ t: e.t, type: e.type, value: e.value })),
    pings: log.pings.filter((e) => e.t >= from && e.t <= to).map((e) => ({ t: e.t, end: e.end, lat: e.lat, lon: e.lon })),
    declinationRad: decl ? decl.rad : null,
    srcSha256: src.sha256,
    srcBytes: src.bytes,
    kind: 'log',
    ...(boat.boatClass ? { boatClass: boat.boatClass } : {}),
    endMs: r.endMs,
    estimatedEnd: r.estimatedEnd,
  };
}

/** The fixes inside the race's window, [i0, i1). */
export function windowOf(log: VkxLog, r: FoundRace): [number, number] {
  const t = log.pos.t;
  let i0 = 0;
  while (i0 < t.length && t[i0] < r.fromMs) i0++;
  let i1 = i0;
  while (i1 < t.length && t[i1] <= r.toMs) i1++;
  return [i0, i1];
}

/** The gzipped payload for one race, or null when the window holds no fixes. */
export async function logPayloadFor(
  log: VkxLog,
  r: FoundRace,
  boat: { sail: string; boatClass?: string | null },
  src: { sha256: string; bytes: number },
): Promise<{ bytes: Uint8Array; n: number } | null> {
  const [i0, i1] = windowOf(log, r);
  if (i1 <= i0) return null;
  const p = log.pos;
  const orient = log.config?.bodyFixed !== false;
  const header = logHeader(log, r, boat, src, p.t[i0], p.t[i1 - 1]);
  const bytes = await encodePayload(header, {
    t: p.t.subarray(i0, i1),
    latE7: p.latE7.subarray(i0, i1),
    lonE7: p.lonE7.subarray(i0, i1),
    sog: p.sog.subarray(i0, i1),
    cog: p.cog.subarray(i0, i1),
    ...(orient ? { heading: p.heading.subarray(i0, i1), heel: p.heel.subarray(i0, i1), pitch: p.pitch.subarray(i0, i1) } : {}),
  });
  return { bytes, n: i1 - i0 };
}
