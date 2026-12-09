/**
 * GET /api/logs/mine (functions/_logs.ts handleMine), and the lazy rename of a day named by its coordinates
 * (renameLater, from an upload, the days list and a day). Nominatim is always mocked.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleDay, handleDays, handleDeleteFile, handleMine, handleUpload, type LogsCtx, type LogsDeps, type LogsEnv } from '../functions/_logs';
import { fallbackPlace, PLACE_RETRY_MS, resetGeocoder } from '../functions/_geocode';
import type { LogBoat } from '../src/data/logs/payload';
import type { VkxLog } from '../src/data/vkx/parse';
import { MemD1 } from './d1mem';
import { MemBucket } from './r2mem';
import { paywallEnv, signIn } from './paywallHelpers';
import { delReq, getReq, iso, oneRaceLog, payloadOf, src, uploadReq } from './logsHelpers';
import { OFFSHORE, fixtureAnswer } from './nominatimFixture';

/** 1:55 PM EDT on Sat Jun 6, 2026. */
const GUN = iso('2026-06-06T17:55:00Z');
const NOW = GUN + 6 * 3_600_000;

function rig(deps: LogsDeps = {}) {
  const db = new MemD1();
  const bucket = new MemBucket();
  const env: LogsEnv = { ...paywallEnv(db), VKX_BUCKET: bucket };
  const waits: Promise<unknown>[] = [];
  const ctx = (request: Request, id?: string): LogsCtx => ({ request, env, params: id ? { id } : undefined, waitUntil: (p) => void waits.push(p) });
  return { db, bucket, env, waits, ctx, deps: { now: () => NOW, place: async () => 'Annapolis, MD', ...deps } as LogsDeps };
}
type Rig = ReturnType<typeof rig>;

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;

async function upload(r: Rig, cookie: string, log: VkxLog, boat: LogBoat, source = src(), deps: LogsDeps = {}): Promise<Record<string, unknown>> {
  const res = await handleUpload(r.ctx(uploadReq(await payloadOf(log, boat, source), cookie)), { ...r.deps, ...deps });
  expect(res.status).toBe(200);
  return body(res);
}

interface Mine {
  files: { fileId: string; sail: string; name: string | null; boatClass: string | null; uploadedAt: number; day: { id: string; name: string; date: string; dateLabel: string }; starts: { id: string; dayId: string; label: string }[] }[];
}
const mine = async (r: Rig, cookie: string): Promise<Mine> => (await body(await handleMine(r.ctx(getReq('/mine', cookie)), r.deps))) as unknown as Mine;

beforeEach(() => resetGeocoder());

describe('GET /api/logs/mine', () => {
  it('401 signed out, with the usual sign-in code', async () => {
    const r = rig();
    const res = await handleMine(r.ctx(getReq('/mine', null)), r.deps);
    expect(res.status).toBe(401);
    expect(await body(res)).toMatchObject({ ok: false, code: 'signin' });
  });

  it("lists the caller's own logs only, newest upload first, with their day and starts; another sailor's are left out", async () => {
    const r = rig();
    const a = await signIn(r.db, 'first.last@gmail.com', NOW);
    const b = await signIn(r.db, 'crew@annapolisyc.org', NOW);
    // a: a sail-numbered boat in two starts (one file), then a name-only boat; b: a boat in the same race.
    const two = oneRaceLog(GUN, { endAfter: 45 });
    const s1 = src('a-two-starts');
    const up1 = await upload(r, a.cookie, two, { sail: 'USA 833', boatClass: 'J/70' }, s1, { now: () => NOW });
    const later = oneRaceLog(GUN + 90 * 60_000, { endAfter: 45 });
    await upload(r, a.cookie, later, { sail: 'USA 833', boatClass: 'J/70' }, s1, { now: () => NOW + 1_000 });
    const up2 = await upload(r, a.cookie, oneRaceLog(GUN + 1_000, { endAfter: 45 }), { sail: '', name: 'Wild Goose' }, src(), { now: () => NOW + 60_000 });
    const upB = await upload(r, b.cookie, oneRaceLog(GUN + 2_000, { endAfter: 45 }), { sail: 'USA 101', name: 'Second Wind' }, src(), { now: () => NOW + 120_000 });

    const res = await handleMine(r.ctx(getReq('/mine', a.cookie)), r.deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const got = (await body(res)) as unknown as Mine;
    expect(got.files.map((f) => f.fileId)).toEqual([up2.fileId, up1.fileId]);
    expect(got.files.map((f) => f.fileId)).not.toContain(upB.fileId);
    const [goose, usa] = got.files;
    expect(goose).toMatchObject({ sail: '', name: 'Wild Goose', boatClass: null, uploadedAt: NOW + 60_000, day: { id: up1.dayId, name: 'Annapolis, MD', date: '2026-06-06', dateLabel: 'Sat Jun 6' } });
    expect(usa).toMatchObject({ sail: 'USA 833', name: null, boatClass: 'J/70', uploadedAt: NOW });
    expect(usa.starts).toHaveLength(2);
    expect(usa.starts.every((s) => s.dayId === up1.dayId)).toBe(true);
    expect(usa.starts[0].label.replace(/\s/g, ' ')).toBe('1:55 PM start');

    // b sees only b's.
    expect((await mine(r, b.cookie)).files.map((f) => f.fileId)).toEqual([upB.fileId]);
  });

  it('never carries a user id or an email, not even a domain', async () => {
    const r = rig();
    const a = await signIn(r.db, 'first.last@gmail.com', NOW);
    await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833', name: 'Rhumb Line' });
    const raw = await (await handleMine(r.ctx(getReq('/mine', a.cookie)), r.deps)).text();
    expect(raw).not.toContain(a.user.id);
    expect(raw).not.toMatch(/@|gmail|first\.last|user_?id|email/i);
    expect(raw).toContain('Rhumb Line');
  });

  it('a removed log leaves the list; the last one leaves it empty', async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const one = await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833' });
    const two = await upload(r, a.cookie, oneRaceLog(GUN + 1_000, { endAfter: 45 }), { sail: 'USA 42' }, src(), { now: () => NOW + 1 });
    expect((await mine(r, a.cookie)).files).toHaveLength(2);
    expect((await handleDeleteFile(r.ctx(delReq(one.fileId as string, a.cookie), one.fileId as string), r.deps)).status).toBe(200);
    expect((await mine(r, a.cookie)).files.map((f) => f.fileId)).toEqual([two.fileId]);
    await handleDeleteFile(r.ctx(delReq(two.fileId as string, a.cookie), two.fileId as string), r.deps);
    expect((await mine(r, a.cookie)).files).toEqual([]);
  });
});

describe('renaming a day named by its coordinates', () => {
  const near = fallbackPlace(OFFSHORE.lat, OFFSHORE.lon);
  /** A rig whose place lookups answer from the queue (a rename's in `renames`). */
  function placeRig(answers: string[]) {
    const renames: boolean[] = [];
    let clock = NOW;
    const r = rig({
      now: () => clock,
      place: async (_lat, _lon, o) => {
        renames.push(o.rename);
        return answers.shift() ?? near;
      },
    });
    return { r, renames, tick: (ms: number) => void (clock += ms) };
  }
  const offshoreLog = () => oneRaceLog(GUN, { endAfter: 45, lat: OFFSHORE.lat, lon: OFFSHORE.lon });
  const daysOf = async (r: Rig, cookie: string) => ((await body(await handleDays(r.ctx(getReq('/days', cookie)), r.deps))) as { days: { id: string; name: string }[] }).days;
  const settle = async (r: Rig) => {
    await Promise.all(r.waits.splice(0));
  };

  it('a rate-limited quick lookup stores the coordinates, and the rename after the upload replaces them', async () => {
    const { r, renames } = placeRig([near, 'Off Fort Lauderdale, FL']);
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const up = await upload(r, a.cookie, offshoreLog(), { sail: 'USA 833' });
    expect((up.day as { name: string }).name).toBe(near);
    await settle(r);
    expect(renames).toEqual([false, true]);
    expect((await daysOf(r, a.cookie))[0].name).toBe('Off Fort Lauderdale, FL');
  });

  it('a failed rename keeps the old name and is not tried again on every read; a later read past the wait renames it', async () => {
    const { r, renames, tick } = placeRig([near, near]);
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const up = await upload(r, a.cookie, offshoreLog(), { sail: 'USA 833' });
    await settle(r);
    expect(renames).toEqual([false, true]);
    expect((await daysOf(r, a.cookie))[0].name).toBe(near);
    // Reads within PLACE_RETRY_MS: no lookup.
    tick(60_000);
    await daysOf(r, a.cookie);
    await handleDay(r.ctx(getReq(`/day/${up.dayId}`, a.cookie), up.dayId as string), r.deps);
    await settle(r);
    expect(renames).toHaveLength(2);
    // Past it: one rename, which now finds the name.
    tick(PLACE_RETRY_MS);
    r.deps.place = async (_lat, _lon, o) => {
      renames.push(o.rename);
      return 'Off Fort Lauderdale, FL';
    };
    expect((await daysOf(r, a.cookie))[0].name).toBe(near);
    await settle(r);
    expect(renames).toHaveLength(3);
    expect((await daysOf(r, a.cookie))[0].name).toBe('Off Fort Lauderdale, FL');
    const day = (await body(await handleDay(r.ctx(getReq(`/day/${up.dayId}`, a.cookie), up.dayId as string), r.deps))) as { day: { name: string } };
    expect(day.day.name).toBe('Off Fort Lauderdale, FL');
    // A named day is never looked up again.
    tick(PLACE_RETRY_MS * 2);
    await daysOf(r, a.cookie);
    await settle(r);
    expect(renames).toHaveLength(3);
  });

  it('at most one rename a request, however many days need one', async () => {
    const { r, renames, tick } = placeRig([]);
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    for (const [i, lat] of [26.07, 27.5, 28.9].entries()) {
      await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45, lat, lon: -80.1 }), { sail: `USA ${i + 1}` }, src(), { now: () => NOW + i });
      await settle(r);
    }
    expect(renames.filter(Boolean)).toHaveLength(3);
    tick(PLACE_RETRY_MS);
    await daysOf(r, a.cookie);
    await settle(r);
    expect(renames.filter(Boolean)).toHaveLength(4);
  });

  it('with the real geocoder: the upload stores the coordinates (the quick lookup finds no settlement offshore), the rename names it "Off Fort Lauderdale, FL"', async () => {
    let t = NOW;
    const calls: URL[] = [];
    const fetchFixture = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      calls.push(u);
      const n = (k: string): number => Number(u.searchParams.get(k));
      return new Response(JSON.stringify(fixtureAnswer(n('lat'), n('lon'), n('zoom'))), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const r = rig({ now: () => t, sleep: async (ms) => void (t += ms), fetch: fetchFixture, place: undefined, cache: null });
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const up = await upload(r, a.cookie, offshoreLog(), { sail: 'USA 833' });
    expect((up.day as { name: string }).name).toBe('Near 26.07° N, 80.10° W');
    await settle(r);
    expect((await daysOf(r, a.cookie))[0].name).toBe('Off Fort Lauderdale, FL');
    expect(calls.length).toBe(1 + 1 + 8);
  });
});
