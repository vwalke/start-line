/**
 * Boats that finished a race together but didn't start together (src/data/logs/group.ts joinRaceByEnd), and the races
 * that must stay apart.
 *
 * The real case: Brevard County, FL, Fri Dec 11, 2026, three Melges 24 logs as uploaded (tests/fixtures/brevard_m24_*.gz).
 * Couch (852) and Sentinel (856) had a 1:53:00 PM EST gun ~95 m apart; Wag Whan (865) read 1:52:00.771 PM, ~4.2 km
 * northwest at its gun. All three pressed RACE_END at 2:36:55.4 PM. By gun and place alone they were two races.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleDay, handleUpload, type DayRace, type LogsCtx, type LogsDeps, type LogsEnv } from '../functions/_logs';
import { resetGeocoder } from '../functions/_geocode';
import { decodePayloadRaw, gunzip, type PayloadTrack } from '../src/data/vkx/compact';
import { END_GUN_MS, RACE_END_MS, joinRaceByEnd } from '../src/data/logs/group';
import { MemD1 } from './d1mem';
import { MemBucket } from './r2mem';
import { paywallEnv, signIn } from './paywallHelpers';
import { END, getReq, payloadOf, src, START, synthLog, uploadReq } from './logsHelpers';

const MIN = 60_000;
/** 1:53 PM EST, Fri Dec 11, 2026: Couch's and Sentinel's gun. */
const GUN = Date.parse('2026-12-11T18:53:00Z');
const NOW = Date.parse('2026-12-15T15:00:00Z');
const BREVARD = { lat: 28.3825, lon: -80.5635 };

const fixture = (id: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/brevard_m24_${id}.gz`, import.meta.url))));
const GZ = { wagWhan: fixture('865'), sentinel: fixture('856'), couch: fixture('852') };
let P: Record<keyof typeof GZ, PayloadTrack>;

beforeAll(async () => {
  const d = async (b: Uint8Array) => decodePayloadRaw(await gunzip(b));
  P = { wagWhan: await d(GZ.wagWhan), sentinel: await d(GZ.sentinel), couch: await d(GZ.couch) };
});
beforeEach(() => resetGeocoder());

describe('joinRaceByEnd', () => {
  const race = (id: string, gunMs: number, ends: number[]) => ({ id, gunMs, ends });
  const end = GUN + 44 * MIN;

  it('a gun within 2 min and a RACE_END press within 10 s of one of its boats’', () => {
    const r = race('a', GUN, [end]);
    expect(joinRaceByEnd([r], GUN - 59_229, end + 7)).toBe(r);
    expect(joinRaceByEnd([r], GUN + END_GUN_MS, end - RACE_END_MS)).toBe(r);
    expect(joinRaceByEnd([r], GUN + END_GUN_MS + 1, end)).toBeNull();
    expect(joinRaceByEnd([r], GUN + MIN, end + RACE_END_MS + 1)).toBeNull();
  });
  it('an estimated end (no press) matches nothing, and a race with no stored press is matched by nothing', () => {
    expect(joinRaceByEnd([race('a', GUN, [end])], GUN + MIN, null)).toBeNull();
    expect(joinRaceByEnd([race('a', GUN, [])], GUN + MIN, end)).toBeNull();
  });
  it('the nearest gun if several', () => {
    const far = race('far', GUN - 100_000, [end]);
    const near = race('near', GUN + 40_000, [end + 5_000]);
    expect(joinRaceByEnd([far, near], GUN, end)).toBe(near);
  });
  it('the Brevard three: guns 59.2 s apart, presses within 7 ms', () => {
    expect(GUN - P.wagWhan.header.gunMs).toBe(59_229);
    expect(P.sentinel.header.gunMs).toBe(GUN);
    expect(P.couch.header.gunMs).toBe(GUN);
    const ends = [P.wagWhan, P.sentinel, P.couch].map((p) => (p.header.estimatedEnd ? null : p.header.endMs!));
    expect(Math.max(...(ends as number[])) - Math.min(...(ends as number[]))).toBeLessThan(10);
  });
});

// ---- the server

interface Rig {
  db: MemD1;
  bucket: MemBucket;
  deps: LogsDeps;
  ctx: (request: Request, id?: string) => LogsCtx;
}

function rig(): Rig {
  const db = new MemD1();
  const bucket = new MemBucket();
  const env: LogsEnv = { ...paywallEnv(db), VKX_BUCKET: bucket };
  return { db, bucket, deps: { now: () => NOW, place: async () => 'Brevard County, FL' }, ctx: (request, id) => ({ request, env, params: id ? { id } : undefined }) };
}

const json = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;

async function send(r: Rig, cookie: string, gz: Uint8Array): Promise<Record<string, unknown>> {
  const res = await handleUpload(r.ctx(uploadReq(gz, cookie)), r.deps);
  const b = await json(res);
  expect(res.status, JSON.stringify(b)).toBe(200);
  return b;
}

async function races(r: Rig, cookie: string, dayId: string): Promise<DayRace[]> {
  return ((await json(await handleDay(r.ctx(getReq(`/day/${dayId}`, cookie), dayId), r.deps))) as { races: DayRace[] }).races;
}

/** Entries as stored before the RACE_END press was kept in their flags. */
async function forgetEnds(r: Rig): Promise<void> {
  for (const e of r.db.rows('log_entries') as { race_id: string; file_id: string; flags: string }[]) {
    const f = JSON.parse(e.flags) as Record<string, unknown>;
    delete f.raceEndMs;
    await r.db.prepare('UPDATE log_entries SET flags = ? WHERE race_id = ? AND file_id = ?').bind(JSON.stringify(f), e.race_id, e.file_id).run();
  }
}

/** A boat's 1:35 PM gun with a RACE_END press 22 s later, from the same source file as its 1:53 PM race. */
async function practice(p: PayloadTrack): Promise<Uint8Array> {
  const gun = GUN - 18 * MIN;
  const log = synthLog({ t0: gun - 10 * MIN, minutes: 30, lat: BREVARD.lat, lon: BREVARD.lon, timers: [{ t: gun, type: START }, { t: gun + 22_000, type: END }] });
  return payloadOf(log, { sail: p.header.sail, name: p.header.name, boatClass: 'Melges 24' }, { sha256: p.header.srcSha256, bytes: p.header.srcBytes });
}

const ORDERS: (keyof typeof GZ)[][] = [
  ['couch', 'sentinel', 'wagWhan'],
  ['couch', 'wagWhan', 'sentinel'],
  ['wagWhan', 'couch', 'sentinel'],
  ['wagWhan', 'sentinel', 'couch'],
  ['sentinel', 'wagWhan', 'couch'],
  ['sentinel', 'couch', 'wagWhan'],
];

describe('uploading the Brevard three', () => {
  it.each(ORDERS)('in the order %s, %s, %s: one 1:53 PM start of three boats', async (...order) => {
    const r = rig();
    let dayId = '';
    for (const [i, who] of order.entries()) {
      const u = await signIn(r.db, `sailor${i}@example.com`, NOW);
      dayId = (await send(r, u.cookie, GZ[who])).dayId as string;
    }
    expect(r.db.rows('log_days')).toHaveLength(1);
    expect(r.db.rows('log_races')).toHaveLength(1);
    const u = await signIn(r.db, 'viewer@example.com', NOW);
    const [race] = await races(r, u.cookie, dayId);
    expect(race.label).toBe('1:53 PM start');
    expect(race.gunMs).toBe(GUN);
    expect(race.fleet).toBe('Melges 24');
    expect(race.boats.map((b) => b.name).sort()).toEqual(['Couch', 'Sentinel', 'Wag Whan']);
    expect(race.boats.find((b) => b.name === 'Wag Whan')!.gunMs).toBe(P.wagWhan.header.gunMs);
  });

  it('Couch’s and Sentinel’s 1:35 PM start (a press 22 s later), from the same files, stays its own start', async () => {
    const r = rig();
    const c = await signIn(r.db, 'c@example.com', NOW);
    const s = await signIn(r.db, 's@example.com', NOW);
    const w = await signIn(r.db, 'w@example.com', NOW);
    await send(r, c.cookie, await practice(P.couch));
    await send(r, s.cookie, await practice(P.sentinel));
    await send(r, w.cookie, GZ.wagWhan);
    await send(r, c.cookie, GZ.couch);
    const last = await send(r, s.cookie, GZ.sentinel);
    const day = await races(r, w.cookie, last.dayId as string);
    expect(day.map((x) => [x.label, x.boats.map((b) => b.name).sort()])).toEqual([
      ['1:35 PM start', ['Couch', 'Sentinel']],
      ['1:53 PM start', ['Couch', 'Sentinel', 'Wag Whan']],
    ]);
  });

  it('a stored split (entries from before the press was kept) regroups when Couch’s and then Wag Whan’s logs are sent again', async () => {
    const r = rig();
    const c = await signIn(r.db, 'c@example.com', NOW);
    const s = await signIn(r.db, 's@example.com', NOW);
    const w = await signIn(r.db, 'w@example.com', NOW);
    const kept = (await send(r, c.cookie, GZ.couch)).raceId;
    await send(r, s.cookie, GZ.sentinel);
    await forgetEnds(r);
    // No stored press to match: Wag Whan gets a start of its own, as before this rule.
    const split = await send(r, w.cookie, GZ.wagWhan);
    expect(split.raceId).not.toBe(kept);
    await forgetEnds(r);
    // Wag Whan sent again alone: the other start still has no press, so nothing changes.
    expect((await send(r, w.cookie, GZ.wagWhan)).raceId).toBe(split.raceId);
    expect(r.db.rows('log_races')).toHaveLength(2);
    // Couch sent again stores its press (and stays where it was); then Wag Whan joins.
    expect((await send(r, c.cookie, GZ.couch)).raceId).toBe(kept);
    const again = await send(r, w.cookie, GZ.wagWhan);
    expect(again.raceId).toBe(kept);
    expect(again.fileId).toBe(split.fileId);
    expect((again.race as { label: string }).label).toBe('1:53 PM start');
    expect(r.db.rows('log_races')).toHaveLength(1);
    expect(r.db.rows('log_entries')).toHaveLength(3);
    expect(r.bucket.objects.size).toBe(3);
  });
});

describe('the server keeps other starts apart', () => {
  /** One synthetic track for every boat (so they sail on top of each other), each with its own gun and end. */
  const shared = (o: { gun: number; end?: number }) =>
    synthLog({ t0: o.gun - 10 * MIN, minutes: 60, lat: BREVARD.lat, lon: BREVARD.lon, timers: [{ t: o.gun, type: START }, ...(o.end ? [{ t: o.end, type: END }] : [])] });

  async function upTwo(a: { gun: number; end?: number; boatClass?: string }, b: { gun: number; end?: number; boatClass?: string }): Promise<number> {
    const r = rig();
    const ua = await signIn(r.db, 'a@example.com', NOW);
    const ub = await signIn(r.db, 'b@example.com', NOW);
    await send(r, ua.cookie, await payloadOf(shared(a), { sail: '101', boatClass: a.boatClass ?? 'Melges 24' }, src()));
    await send(r, ub.cookie, await payloadOf(shared(b), { sail: '202', boatClass: b.boatClass ?? 'Melges 24' }, src()));
    return r.db.rows('log_races').length;
  }
  const end = GUN + 40 * MIN;

  it('back-to-back races of one fleet: the next gun is minutes after the last finish', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: end + 8 * MIN, end: end + 48 * MIN })).toBe(2);
  });
  it('a minute apart on the same water, ends 30 s apart: two', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 59_000, end: end + 30_000 })).toBe(2);
  });
  it('3 min apart, ends 2 min apart: two', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 3 * MIN, end: end + 2 * MIN })).toBe(2);
  });
  it('3 min apart, even with ends pressed together: two (the gun is over 2 min off)', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 3 * MIN, end: end + 2_000 })).toBe(2);
  });
  it('a minute apart with no RACE_END on one side: two, whichever side', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 59_000 })).toBe(2);
    expect(await upTwo({ gun: GUN }, { gun: GUN + 59_000, end })).toBe(2);
  });
  it('a minute apart, ends pressed within 10 s: one', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 59_000, end: end + 4_000 })).toBe(1);
  });
  it('what the rule merges that it might not: another class, or a boat far off on the day, pressing RACE_END within 10 s', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 59_000, end: end + 4_000, boatClass: 'J/70' })).toBe(1);
    const r = rig();
    const ua = await signIn(r.db, 'a@example.com', NOW);
    const ub = await signIn(r.db, 'b@example.com', NOW);
    await send(r, ua.cookie, await payloadOf(shared({ gun: GUN, end }), { sail: '101' }, src()));
    const far = synthLog({ t0: GUN - 10 * MIN, minutes: 60, lat: BREVARD.lat, lon: BREVARD.lon + 0.1, timers: [{ t: GUN, type: START }, { t: end + 3_000, type: END }] });
    await send(r, ub.cookie, await payloadOf(far, { sail: '202' }, src()));
    expect(r.db.rows('log_races')).toHaveLength(1);
  });
});
