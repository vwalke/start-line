/**
 * A Vakaros that writes each start-line end about once a second all day, as one sailor's real log did (23,154 0x05
 * rows in 6 h, each end wandering by centimeters). Every ping from an hour before the gun went into the payload's
 * JSON header, which grew to ~0.5 MB, over readHeader's cap: every race came back "Bad header length". Synthetic
 * here, the same shape: 1 Hz per end, float32 positions, a re-ping of the pin before the gun.
 */
import { describe, expect, it } from 'vitest';
import { handleUpload, REFUSED, UNREADABLE } from '../functions/_logs';
import { decodePayload, encodePayload, gunzip, readHeader } from '../src/data/vkx/compact';
import { PAYLOAD_PINGS, PAYLOAD_TIMERS, payloadPings, payloadTimers } from '../src/data/vkx/events';
import { detectRaces } from '../src/data/logs/detect';
import { EVENTS_PRE_GUN_MS, logHeader, logPayloadFor, windowOf } from '../src/data/logs/payload';
import { logPayloadProblems, MAX_PINGS } from '../src/data/vkx/validate';
import type { VkxLinePing, VkxLog, VkxTimerEvent } from '../src/data/vkx/parse';
import { MemD1 } from './d1mem';
import { MemBucket } from './r2mem';
import { paywallEnv, signIn } from './paywallHelpers';
import { ANNAPOLIS, iso, oneRaceLog, src, uploadReq } from './logsHelpers';

const GUN = iso('2026-11-11T17:10:00Z');
const NOW = GUN + 8 * 3_600_000;
const MIN = 60_000;
/** The pin is pinged again (moved 40 m) 8 minutes before the gun. */
const REPING = GUN - 8 * MIN;

const m2lat = (m: number): number => m / 111_320;
const m2lon = (m: number): number => m / (111_320 * Math.cos((ANNAPOLIS.lat * Math.PI) / 180));

function flood(from: number, to: number): VkxLinePing[] {
  const out: VkxLinePing[] = [];
  let k = 0;
  for (let t = from; t <= to; t += 1000, k++) {
    for (const end of [0, 1]) {
      const wobble = Math.sin(k / 7 + end) * 0.3;
      const moved = end === 0 && t >= REPING ? 40 : 0;
      const east = (end ? 250 : 0) + moved + wobble;
      out.push({ t: t + end * 137 + (k % 9) * 11, end, lat: Math.fround(ANNAPOLIS.lat + m2lat(wobble)), lon: Math.fround(ANNAPOLIS.lon + m2lon(east)) });
    }
  }
  return out;
}

function floodedLog(): VkxLog {
  const log = oneRaceLog(GUN, { endAfter: 45 });
  log.pings = flood(GUN - 3 * 3_600_000, GUN + 50 * MIN);
  return log;
}

const latest = <T extends { t: number; end: number }>(ps: T[], end: number): T => ps.filter((p) => p.end === end && p.t <= GUN + MIN).sort((a, b) => b.t - a.t)[0];

describe('a log that streams its line ends all day', () => {
  it('as packed before: every ping of the hour before the gun overflows the header ("Bad header length")', async () => {
    const log = floodedLog();
    const race = detectRaces(log).races[0];
    const [i0, i1] = windowOf(log, race);
    const p = log.pos;
    const from = Math.max(race.gunMs - EVENTS_PRE_GUN_MS, p.t[i0] - 3_600_000);
    const naive = log.pings.filter((e) => e.t >= from && e.t <= race.toMs).map((e) => ({ t: e.t, end: e.end, lat: e.lat, lon: e.lon }));
    expect(naive.length).toBeGreaterThan(MAX_PINGS);
    const header = { ...logHeader(log, race, { sail: 'USA 833' }, src(), p.t[i0], p.t[i1 - 1]), pings: naive };
    const gz = await encodePayload(header, { t: p.t.subarray(i0, i1), latE7: p.latE7.subarray(i0, i1), lonE7: p.lonE7.subarray(i0, i1), sog: p.sog.subarray(i0, i1), cog: p.cog.subarray(i0, i1) });
    const raw = await gunzip(gz);
    expect(() => readHeader(raw)).toThrow('Bad header length');
  });

  it('packs each race with the line as it stood: a few hundred pings, the latest of each end at the gun kept exactly', async () => {
    const log = floodedLog();
    const race = detectRaces(log).races[0];
    const p = await logPayloadFor(log, race, { sail: 'USA 833' }, src());
    const track = await decodePayload(p!.bytes);
    const kept = track.header.pings;
    expect(kept.length).toBeGreaterThan(2);
    expect(kept.length).toBeLessThanOrEqual(PAYLOAD_PINGS);
    expect(logPayloadProblems(track, NOW)).toEqual([]);
    for (const end of [0, 1]) {
      const raw = latest(log.pings, end);
      const got = latest(kept, end);
      expect(got.t).toBe(raw.t);
      expect(got.lat).toBeCloseTo(raw.lat, 6);
      expect(got.lon).toBeCloseTo(raw.lon, 6);
    }
    // The re-ping is kept the moment it moved.
    expect(kept.some((x) => x.end === 0 && x.t >= REPING && x.t < REPING + 1000)).toBe(true);
    expect(kept.map((x) => x.t)).toEqual([...kept.map((x) => x.t)].sort((a, b) => a - b));
  });

  it('the server takes all of it', async () => {
    const db = new MemD1();
    const env = { ...paywallEnv(db), VKX_BUCKET: new MemBucket() };
    const { cookie } = await signIn(db, 'sailor@gmail.com', NOW);
    const log = floodedLog();
    const race = detectRaces(log).races[0];
    const p = await logPayloadFor(log, race, { sail: 'USA 833' }, src());
    const res = await handleUpload({ request: uploadReq(p!.bytes, cookie), env }, { now: () => NOW, place: async () => 'Annapolis, MD' });
    expect(res.status).toBe(200);
  });

  it('a payload the server still cannot read is refused in plain words, the reason kept out of sight', async () => {
    const db = new MemD1();
    const env = { ...paywallEnv(db), VKX_BUCKET: new MemBucket() };
    const { cookie } = await signIn(db, 'sailor@gmail.com', NOW);
    const res = await handleUpload({ request: uploadReq(new TextEncoder().encode('not gzip'), cookie), env }, { now: () => NOW });
    const body = (await res.json()) as { code: string; error: string; detail: string };
    expect(res.status).toBe(422);
    expect(body.error).toBe(UNREADABLE);
    expect(body.detail).toMatch(/gzip/);
    for (const text of [UNREADABLE, REFUSED]) expect(text).not.toMatch(/header|payload|gzip|JSON|column|\d/i);
  });
});

describe('payload events', () => {
  it('pings: keeps moves and a slow heartbeat, drops repeats, skips bad ends', () => {
    const ps: VkxLinePing[] = [
      ...flood(GUN - 30 * MIN, GUN),
      { t: GUN - 5 * MIN, end: 7, lat: 1, lon: 1 },
      { t: GUN - 4 * MIN, end: 1, lat: NaN, lon: 1 },
    ];
    const kept = payloadPings(ps, GUN, GUN - 60 * MIN, GUN + 60 * MIN);
    // Per end: the first, a heartbeat every 5 min (6), the re-ping for the pin, the latest at the gun.
    expect(kept.length).toBeLessThan(20);
    expect(kept.every((x) => x.end === 0 || x.end === 1)).toBe(true);
    expect(kept.every((x) => Number.isFinite(x.lat))).toBe(true);
  });

  it('pings and timers: capped, keeping those nearest the gun and the latest of each end', () => {
    const scattered: VkxLinePing[] = Array.from({ length: 3000 }, (_, i) => ({ t: GUN - 50 * MIN + i * 1000, end: i % 2, lat: ANNAPOLIS.lat + m2lat(i * 5), lon: ANNAPOLIS.lon }));
    const kept = payloadPings(scattered, GUN, GUN - 60 * MIN, GUN + 60 * MIN);
    expect(kept).toHaveLength(PAYLOAD_PINGS);
    for (const end of [0, 1]) expect(latest(kept, end).t).toBe(latest(scattered, end).t);

    const timers: VkxTimerEvent[] = Array.from({ length: 300 }, (_, i) => ({ t: GUN - 150 * 1000 + i * 1000, type: i === 150 ? 3 : 2, name: i === 150 ? 'RACE_START' : 'SYNC', value: 0 }));
    const kt = payloadTimers(timers, GUN, GUN - 60 * MIN, GUN + 60 * MIN);
    expect(kt).toHaveLength(PAYLOAD_TIMERS);
    expect(kt.some((e) => e.type === 3 && e.t === GUN)).toBe(true);
  });
});
