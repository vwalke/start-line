/**
 * Boats that sailed a race together but didn't start together (src/data/logs/group.ts joinsBySailing), and the races
 * that must stay apart.
 *
 * The real case: Brevard County, FL, Fri Dec 11, 2026, three Melges 24 logs as uploaded (tests/fixtures/brevard_m24_*.gz).
 * Couch (852) and Sentinel (856) ran an 8:20 countdown to a 1:53:00 PM EST gun ~95 m apart; Wag Whan (865) ran a 5-min
 * sequence to 1:52:00.8 PM and was ~4.2 km northwest at its gun, came within 300 m of the other two at 2:05:35 and
 * sailed the legs with them; all three pressed RACE_END at 2:36:55 PM. By gun and place alone they were two races.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleDay, handleUpload, type DayBoat, type DayRace, type LogsCtx, type LogsDeps, type LogsEnv } from '../functions/_logs';
import { resetGeocoder } from '../functions/_geocode';
import { decodePayloadRaw, gunzip, type PayloadTrack } from '../src/data/vkx/compact';
import { FINISH_MATCH_MS, SAILED_MIN_MS, joinsBySailing, sailedTogether, startersOf, type RaceTrack } from '../src/data/logs/group';
import { analyzeLogRace } from '../src/analysis/logRace';
import { dayHtml } from '../src/ui/logs/views';
import { MemD1 } from './d1mem';
import { MemBucket } from './r2mem';
import { paywallEnv, signIn } from './paywallHelpers';
import { END, getReq, payloadOf, src, START, synthLog, uploadReq } from './logsHelpers';

const MIN = 60_000;
/** 1:53:00 PM EST, Fri Dec 11, 2026: Couch's and Sentinel's gun. */
const GUN = Date.parse('2026-12-11T18:53:00Z');
const NOW = Date.parse('2026-12-15T15:00:00Z');
const BREVARD = { lat: 28.3825, lon: -80.5635 };

const fixture = (id: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/brevard_m24_${id}.gz`, import.meta.url))));
const GZ = { wagWhan: fixture('865'), sentinel: fixture('856'), couch: fixture('852') };
let P: Record<keyof typeof GZ, PayloadTrack>;
const asRace = (p: PayloadTrack): RaceTrack => ({ gunMs: p.header.gunMs, endMs: p.header.endMs!, estimatedEnd: !!p.header.estimatedEnd, boatClass: p.header.boatClass ?? null, t: p.t, lat: p.lat, lon: p.lon });

beforeAll(async () => {
  const d = async (b: Uint8Array) => decodePayloadRaw(await gunzip(b));
  P = { wagWhan: await d(GZ.wagWhan), sentinel: await d(GZ.sentinel), couch: await d(GZ.couch) };
});
beforeEach(() => resetGeocoder());

/** A synthetic race track: `path(s)` is the boat's offset (east, north m) from BREVARD `s` seconds after GUN, 1 Hz. */
function track(o: { gunMs: number; endMs: number; estimatedEnd?: boolean; boatClass?: string | null; from?: number; to?: number }, path: (s: number) => [number, number]): RaceTrack {
  const t: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  const k = 111_320 * Math.cos((BREVARD.lat * Math.PI) / 180);
  for (let ms = o.from ?? o.gunMs - 5 * MIN; ms <= (o.to ?? o.endMs + 2 * MIN); ms += 1_000) {
    const [x, y] = path((ms - GUN) / 1000);
    t.push(ms);
    lat.push(BREVARD.lat + y / 111_320);
    lon.push(BREVARD.lon + x / k);
  }
  return { gunMs: o.gunMs, endMs: o.endMs, estimatedEnd: !!o.estimatedEnd, boatClass: o.boatClass ?? 'Melges 24', t, lat, lon };
}

/** Up and down a 1.2 km windward-leeward at 3 m/s, starting at the line at `startS`, `dx` m east of the course. */
const course = (startS: number, dx = 0) => (s: number): [number, number] => {
  const run = Math.max(0, s - startS) * 3;
  const lap = run % 2_400;
  return [dx, lap < 1_200 ? lap : 2_400 - lap];
};

describe('the Brevard three, from their logs', () => {
  it('Wag Whan sailed the 1:53 PM race: about 30 min within 300 m of Couch or Sentinel, over half the time both raced', () => {
    const fleet = [asRace(P.sentinel), asRace(P.couch)];
    const t = sailedTogether(asRace(P.wagWhan), fleet);
    expect(t.sharedMs).toBeGreaterThan(43 * MIN);
    expect(t.togetherMs).toBeGreaterThan(28 * MIN);
    expect(t.togetherMs / t.sharedMs).toBeGreaterThan(0.6);
    expect(joinsBySailing(asRace(P.wagWhan), { gunMs: GUN, boats: fleet })).toBe(t.togetherMs);
  });

  it('it holds whichever boat is the race so far, both ways', () => {
    const all = [P.wagWhan, P.sentinel, P.couch].map(asRace);
    for (const a of all) for (const b of all) if (a !== b) expect(joinsBySailing(a, { gunMs: b.gunMs, boats: [b] })).toBeGreaterThanOrEqual(SAILED_MIN_MS);
  });

  it('their race-end presses are within 7 ms; their guns 59.2 s apart', () => {
    expect(Math.abs(P.wagWhan.header.endMs! - P.couch.header.endMs!)).toBeLessThan(10);
    expect(GUN - P.wagWhan.header.gunMs).toBe(59_229);
  });
});

describe('a race’s starters: its gun and place are theirs', () => {
  const at = (gunMs: number, east: number, sailed: boolean) => ({ gunMs, lat: BREVARD.lat, lon: BREVARD.lon + east / 98_000, sailed });
  it('the boats that started together, not the one that sailed in', () => {
    const ww = at(GUN - 59_229, -4_000, true);
    const c = at(GUN, 0, false);
    const s = at(GUN, 95, false);
    expect(startersOf([ww, c, s])).toEqual([c, s]);
  });
  it('the late boat uploaded first: two that started together outnumber it and take over', () => {
    const ww = at(GUN - 59_229, -4_000, false);
    const c = at(GUN, 0, true);
    const s = at(GUN, 95, true);
    expect(startersOf([ww, c, s])).toEqual([c, s]);
    // One against one: the race keeps the gun it had.
    expect(startersOf([ww, c])).toEqual([ww]);
  });
  it('a race of starters only is unchanged', () => {
    const boats = [at(GUN - 25_000, 0, false), at(GUN, 1_500, false), at(GUN + 25_000, 300, false)];
    expect(startersOf(boats)).toEqual(boats);
  });
});

describe('races that stay apart', () => {
  const end = GUN + 45 * MIN;

  it('back-to-back races of one fleet on one course: the next gun is over 10 min on, however close they sail', () => {
    const r1 = track({ gunMs: GUN, endMs: end }, course(0));
    const r2gun = end + 12 * MIN;
    const r2 = track({ gunMs: r2gun, endMs: r2gun + 45 * MIN }, course((r2gun - GUN) / 1000, 40));
    expect(joinsBySailing(r2, { gunMs: GUN, boats: [r1] })).toBeNull();
    // Even a race-1 log with no RACE_END press (its estimated end two hours on) sailing race 2 with them.
    const r1NoEnd = track({ gunMs: GUN, endMs: GUN + 120 * MIN, estimatedEnd: true }, (s) => (s * 1000 < end + 12 * MIN ? course(0)(s) : course((r2gun - GUN) / 1000, 20)(s)));
    expect(joinsBySailing(r1NoEnd, { gunMs: r2gun, boats: [r2] })).toBeNull();
    expect(joinsBySailing(r2, { gunMs: GUN, boats: [r1NoEnd] })).toBeNull();
  });

  it('another fleet starting 5 min later on the same course, sailing among them, finishing at its own time', () => {
    const a = track({ gunMs: GUN, endMs: end }, course(0));
    // Same water the whole race, 50 m apart: still another start.
    const b = track({ gunMs: GUN + 5 * MIN, endMs: end + 4 * MIN }, course(0, 50));
    expect(sailedTogether(b, [a]).togetherMs).toBeGreaterThan(30 * MIN);
    expect(joinsBySailing(b, { gunMs: GUN, boats: [a] })).toBeNull();
    // No RACE_END on either: no finish to match, so still apart.
    const bNoEnd = { ...b, endMs: end, estimatedEnd: true };
    expect(joinsBySailing(bNoEnd, { gunMs: GUN, boats: [a] })).toBeNull();
  });

  it('another class a minute later on the same water', () => {
    const a = track({ gunMs: GUN, endMs: end }, course(0));
    const j70 = track({ gunMs: GUN + MIN, endMs: end, boatClass: 'J/70' }, course(60, 30));
    expect(joinsBySailing(j70, { gunMs: GUN, boats: [a] })).toBeNull();
    // With no class given on one side, it is evidence again.
    expect(joinsBySailing({ ...j70, boatClass: null }, { gunMs: GUN, boats: [a] })).not.toBeNull();
  });

  it('a practice or stopped start (Couch and Sentinel at 1:35 PM: a gun, an end 22 s later) shares no racing time', () => {
    const practiceGun = GUN - 18 * MIN;
    const practice = track({ gunMs: practiceGun, endMs: practiceGun + 22_000, from: practiceGun - 5 * MIN, to: GUN + 50 * MIN }, (s) => course(0)(s));
    const race = track({ gunMs: GUN, endMs: end }, course(0, 20));
    expect(joinsBySailing(practice, { gunMs: GUN, boats: [race] })).toBeNull();
    expect(joinsBySailing(race, { gunMs: practiceGun, boats: [practice] })).toBeNull();
    // Even a stopped start 5 min before: no time racing to share.
    const stopped = { ...practice, gunMs: GUN - 5 * MIN, endMs: GUN - 5 * MIN + 22_000 };
    expect(joinsBySailing(stopped, { gunMs: GUN, boats: [race] })).toBeNull();
  });

  it('a boat 90 s off whose track stays over 300 m from the fleet', () => {
    const a = track({ gunMs: GUN, endMs: end }, course(0));
    const b = track({ gunMs: GUN + 90_000, endMs: end }, course(90, 450));
    expect(joinsBySailing(b, { gunMs: GUN, boats: [a] })).toBeNull();
  });

  it('a boat that only came near for the last third of the race', () => {
    const a = track({ gunMs: GUN, endMs: end }, course(0));
    const b = track({ gunMs: GUN + 60_000, endMs: end }, (s) => (s < 30 * 60 ? [2_000, 0] : course(0, 40)(s)));
    const t = sailedTogether(b, [a]);
    expect(t.togetherMs).toBeLessThan(t.sharedMs / 2);
    expect(joinsBySailing(b, { gunMs: GUN, boats: [a] })).toBeNull();
  });
});

describe('a wider gun gap with matching race-end presses', () => {
  it('5 min apart, together the whole race, ends pressed within 10 s: the same race (a restart its timer missed)', () => {
    const end = GUN + 45 * MIN;
    const a = track({ gunMs: GUN, endMs: end }, course(0));
    const b = track({ gunMs: GUN - 5 * MIN, endMs: end + 4_000 }, course(0, 50));
    expect(joinsBySailing(b, { gunMs: GUN, boats: [a] })).not.toBeNull();
    expect(joinsBySailing({ ...b, endMs: end + FINISH_MATCH_MS + 1 }, { gunMs: GUN, boats: [a] })).toBeNull();
    expect(joinsBySailing({ ...b, gunMs: GUN - 11 * MIN }, { gunMs: GUN, boats: [a] })).toBeNull();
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

const ORDERS: (keyof typeof GZ)[][] = [
  ['couch', 'sentinel', 'wagWhan'],
  ['couch', 'wagWhan', 'sentinel'],
  ['wagWhan', 'couch', 'sentinel'],
  ['wagWhan', 'sentinel', 'couch'],
  ['sentinel', 'wagWhan', 'couch'],
  ['sentinel', 'couch', 'wagWhan'],
];

describe('uploading the Brevard three', () => {
  it.each(ORDERS)('in the order %s, %s, %s: one 1:53 PM start of three boats, Wag Whan joined with its own gun', async (...order) => {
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
    const byName = Object.fromEntries(race.boats.map((b) => [b.name, b]));
    expect(Object.keys(byName).sort()).toEqual(['Couch', 'Sentinel', 'Wag Whan']);
    expect(byName['Wag Whan'].joined).toBe(true);
    expect(byName['Wag Whan'].gunMs).toBe(P.wagWhan.header.gunMs);
    expect(byName.Couch.joined).toBe(false);
    expect(byName.Sentinel.joined).toBe(false);
  });

  it('with no readable log in the race to compare against, it fails safe: a start of its own', async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@example.com', NOW);
    const b = await signIn(r.db, 'b@example.com', NOW);
    await send(r, a.cookie, GZ.couch);
    const get = r.bucket.get.bind(r.bucket);
    r.bucket.get = async () => null;
    await send(r, b.cookie, GZ.wagWhan);
    r.bucket.get = get;
    expect(r.db.rows('log_races')).toHaveLength(2);
  });

  it('a stored split regroups when Wag Whan’s log is sent again: the empty start goes, the other keeps its id and gun', async () => {
    const r = rig();
    const c = await signIn(r.db, 'c@example.com', NOW);
    const s = await signIn(r.db, 's@example.com', NOW);
    const w = await signIn(r.db, 'w@example.com', NOW);
    const kept = (await send(r, c.cookie, GZ.couch)).raceId;
    await send(r, s.cookie, GZ.sentinel);
    // The split as stored before this rule: Wag Whan on a start of its own.
    const get = r.bucket.get.bind(r.bucket);
    r.bucket.get = async () => null;
    const split = await send(r, w.cookie, GZ.wagWhan);
    r.bucket.get = get;
    expect(split.raceId).not.toBe(kept);
    expect(r.db.rows('log_races')).toHaveLength(2);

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
    synthLog({ t0: GUN - 10 * MIN, minutes: 60, lat: BREVARD.lat, lon: BREVARD.lon, timers: [{ t: o.gun, type: START }, ...(o.end ? [{ t: o.end, type: END }] : [])] });

  async function upTwo(a: { gun: number; end?: number; boatClass?: string }, b: { gun: number; end?: number; boatClass?: string }): Promise<number> {
    const r = rig();
    const ua = await signIn(r.db, 'a@example.com', NOW);
    const ub = await signIn(r.db, 'b@example.com', NOW);
    await send(r, ua.cookie, await payloadOf(shared(a), { sail: '101', boatClass: a.boatClass ?? 'Melges 24' }, src()));
    await send(r, ub.cookie, await payloadOf(shared(b), { sail: '202', boatClass: b.boatClass ?? 'Melges 24' }, src()));
    return r.db.rows('log_races').length;
  }
  const end = GUN + 40 * MIN;

  it('a minute apart on the same water: one start', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 59_000, end: end + 30_000 })).toBe(1);
  });
  it('a minute apart, another class: two', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 59_000, end, boatClass: 'J/70' })).toBe(2);
  });
  it('5 min apart, finishing at their own times: two', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 5 * MIN, end: end + 3 * MIN })).toBe(2);
  });
  it('5 min apart, race-end pressed together: one', async () => {
    expect(await upTwo({ gun: GUN, end }, { gun: GUN + 5 * MIN, end: end + 2_000 })).toBe(1);
  });
});

describe('downstream: the start view and the day page', () => {
  const boats = (joined: boolean) =>
    (['wagWhan', 'sentinel', 'couch'] as const).map((k) => ({
      id: k,
      sail: P[k].header.sail,
      name: P[k].header.name ?? null,
      boatClass: 'Melges 24',
      track: P[k],
      ...(joined && k === 'wagWhan' ? { joined: true } : {}),
    }));
  const RACE = { gunMs: GUN, label: '1:53 PM start', fleet: 'Melges 24', place: 'Brevard County, FL' };

  it('Wag Whan, joined and 4 km out at the race’s gun, is away from the line, and its finding says so', () => {
    const { analysis } = analyzeLogRace(RACE, boats(true));
    const ww = analysis.boats.find((b) => b.id === 'wagWhan')!;
    expect(ww.start?.awayFromLine).toBe(true);
    expect(analysis.boats.filter((b) => b.id !== 'wagWhan').every((b) => !b.start?.awayFromLine)).toBe(true);
    expect(analysis.findings.map((f) => f.text).join('\n')).toMatch(/Wag Whan.* was 4\.0 km from the line at the gun \(away from the line\)/);
    // Without the mark (two boats near the line are too few for the fleet rule) it isn't.
    expect(analyzeLogRace(RACE, boats(false)).analysis.boats.find((b) => b.id === 'wagWhan')!.start?.awayFromLine).toBe(false);
  });

  it('the day page shows a joined boat’s own gun, Eastern', () => {
    const boat = (name: string, joined: boolean, gunMs: number): DayBoat => ({
      fileId: name.slice(0, 1).repeat(10),
      sail: '865',
      name,
      boatClass: 'Melges 24',
      by: 'example.com',
      mine: false,
      second: false,
      rateHz: 2,
      gunMs,
      t0: gunMs,
      t1: gunMs,
      estimatedEnd: false,
      joined,
      url: '',
    });
    const html = dayHtml({
      day: { id: 'AbCdEfGhIj', name: 'Brevard County, FL', date: '2026-12-11', dateLabel: 'Fri Dec 11' },
      races: [{ id: 'KlMnOpQrSt', gunMs: GUN, label: '1:53 PM start', fleet: 'Melges 24', boats: [boat('Couch', false, GUN), boat('Wag Whan', true, P.wagWhan.header.gunMs)] }],
    });
    expect(html).toContain('own gun 1:52:00 PM');
    expect(html.match(/own gun/g)).toHaveLength(1);
    expect(html).not.toMatch(/UTC|\dZ\b/);
  });
});
