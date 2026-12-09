import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleData, handleDay, handleDays, handleDeleteFile, handleResolve, handleUpload, logObjectKey, type LogsCtx, type LogsDeps, type LogsEnv } from '../functions/_logs';
import { resetGeocoder } from '../functions/_geocode';
import { encodePayload } from '../src/data/vkx/compact';
import { detectRaces } from '../src/data/logs/detect';
import { logHeader, windowOf, type LogBoat, type LogHeaderInput } from '../src/data/logs/payload';
import { MemD1, parseSchema } from './d1mem';
import { MemBucket } from './r2mem';
import { paywallEnv, signIn } from './paywallHelpers';
import { ANNAPOLIS, delReq, END, getReq, iso, jsonReq, oneRaceLog, payloadOf, src, START, synthLog, uploadReq } from './logsHelpers';
import type { VkxLog } from '../src/data/vkx/parse';

/** 1:55 PM EDT on Sat Jun 6, 2026. */
const GUN = iso('2026-06-06T17:55:00Z');
const NOW = GUN + 6 * 3_600_000;
const MIN = 60_000;

interface Rig {
  db: MemD1;
  bucket: MemBucket;
  env: LogsEnv;
  deps: LogsDeps;
  ctx: (request: Request, id?: string) => LogsCtx;
}

function rig(deps: LogsDeps = {}): Rig {
  const db = new MemD1();
  const bucket = new MemBucket();
  const env: LogsEnv = { ...paywallEnv(db), VKX_BUCKET: bucket };
  return { db, bucket, env, deps: { now: () => NOW, place: async () => 'Annapolis, MD', ...deps }, ctx: (request, id) => ({ request, env, params: id ? { id } : undefined }) };
}

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;

async function upload(r: Rig, cookie: string, log: VkxLog, boat: LogBoat, source = src(), deps: LogsDeps = {}): Promise<Response> {
  return handleUpload(r.ctx(uploadReq(await payloadOf(log, boat, source), cookie)), { ...r.deps, ...deps });
}

/** A log payload with its header changed (or fields removed): to hit one plausibility rule at a time. */
async function custom(over: Partial<LogHeaderInput> & Record<string, unknown>, drop: string[] = [], log = oneRaceLog(GUN, { endAfter: 45 })): Promise<Uint8Array> {
  const race = detectRaces(log).races[0];
  const [i0, i1] = windowOf(log, race);
  const p = log.pos;
  const header = { ...logHeader(log, race, { sail: 'USA 833' }, src(), p.t[i0], p.t[i1 - 1]), ...over } as Record<string, unknown>;
  for (const k of drop) delete header[k];
  return encodePayload(header as LogHeaderInput, { t: p.t.subarray(i0, i1), latE7: p.latE7.subarray(i0, i1), lonE7: p.lonE7.subarray(i0, i1), sog: p.sog.subarray(i0, i1), cog: p.cog.subarray(i0, i1) });
}

const east = (m: number) => ({ lat: ANNAPOLIS.lat, lon: ANNAPOLIS.lon + m / (111_320 * Math.cos((ANNAPOLIS.lat * Math.PI) / 180)) });

beforeEach(() => resetGeocoder());

describe('migration 0006', () => {
  const APPROVED = `-- migrations/0006_boat_logs.sql
-- Additive only: four new tables, nothing existing is altered.
-- Apply to Preview first, then production BEFORE the code that reads it.

CREATE TABLE log_days (
  id TEXT PRIMARY KEY,                    -- random, 10 chars
  day TEXT NOT NULL,                      -- 'YYYY-MM-DD', US Eastern
  lat REAL NOT NULL,                      -- bucket center, rounded to 0.01 deg
  lon REAL NOT NULL,
  place TEXT NOT NULL,                    -- geocoded, e.g. 'Annapolis, MD'
  title TEXT,                             -- edited name; NULL = show place
  title_by TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX log_days_day ON log_days (day, lat, lon);

CREATE TABLE log_files (                  -- one row per uploaded .vkx
  id TEXT PRIMARY KEY,
  day_id TEXT NOT NULL REFERENCES log_days (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  sail TEXT NOT NULL,                     -- normalized sail number, typed by the uploader
  boat_class TEXT,                        -- optional, from the class list
  source_sha TEXT NOT NULL,               -- SHA-256 of the original file
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'hidden')),
  uploaded_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX log_files_sha ON log_files (source_sha);
CREATE INDEX log_files_day ON log_files (day_id);
CREATE INDEX log_files_user ON log_files (user_id, uploaded_at);

CREATE TABLE log_races (                  -- a start, as the boats' timers recorded it
  id TEXT PRIMARY KEY,
  day_id TEXT NOT NULL REFERENCES log_days (id),
  gun_ms INTEGER NOT NULL,                -- median of the boats' guns
  lat REAL NOT NULL,                      -- fleet position at the gun
  lon REAL NOT NULL,
  fleet TEXT,                             -- optional class label
  label TEXT,                             -- edited, e.g. 'Race 4'; NULL = show start time
  label_by TEXT REFERENCES users (id),
  line_json TEXT,                         -- start line from pings, cached
  feed_event TEXT,                        -- set when Vakaros access returns
  feed_div TEXT,
  feed_race TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX log_races_day ON log_races (day_id, gun_ms);

CREATE TABLE log_entries (                -- one boat in one race
  race_id TEXT NOT NULL REFERENCES log_races (id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES log_files (id) ON DELETE CASCADE,
  gun_ms INTEGER NOT NULL,                -- this boat's own gun
  r2_key TEXT NOT NULL,
  payload_sha TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  rate_hz REAL,
  t0 INTEGER NOT NULL,
  t1 INTEGER NOT NULL,
  flags TEXT,                             -- JSON: timer offset, moved by uploader, estimated end
  verified INTEGER NOT NULL DEFAULT 0,    -- 1 once checked against the feed
  PRIMARY KEY (race_id, file_id)
);
CREATE INDEX log_entries_file ON log_entries (file_id);
`;
  const text = readFileSync(fileURLToPath(new URL('../migrations/0006_boat_logs.sql', import.meta.url)), 'utf8');

  it('is exactly the approved SQL', () => {
    expect(text).toBe(APPROVED);
  });

  it('loads in the in-memory D1 with the other migrations, unchanged', () => {
    const t = parseSchema(text);
    expect([...t.keys()]).toEqual(['log_days', 'log_files', 'log_races', 'log_entries']);
    expect(t.get('log_files')!.cols).toEqual(['id', 'day_id', 'user_id', 'sail', 'boat_class', 'source_sha', 'status', 'uploaded_at']);
    expect(t.get('log_files')!.unique).toContainEqual(['source_sha']);
    expect(t.get('log_entries')!.unique).toContainEqual(['race_id', 'file_id']);
    const db = new MemD1();
    for (const name of ['users', 'log_days', 'log_files', 'log_races', 'log_entries']) expect(db.rows(name)).toEqual([]);
  });
});

describe('sign-in gate', () => {
  it('answers 401 signin, no-store, to every route signed out, and touches nothing', async () => {
    const r = rig();
    const reqs: [string, Promise<Response>][] = [
      ['upload', handleUpload(r.ctx(uploadReq(await payloadOf(oneRaceLog(GUN), { sail: 'USA 833' }), null)), r.deps)],
      ['resolve', handleResolve(r.ctx(jsonReq('/resolve', { races: [{ gunMs: GUN, ...ANNAPOLIS }] }, null)), r.deps)],
      ['days', handleDays(r.ctx(getReq('/days', null)), r.deps)],
      ['day', handleDay(r.ctx(getReq('/day/abcdefghij', null), 'abcdefghij'), r.deps)],
      ['data', handleData(r.ctx(getReq(`/data?race=abcdefghij&file=abcdefghij&h=${'0'.repeat(64)}`, null)), r.deps)],
      ['delete', handleDeleteFile(r.ctx(delReq('abcdefghij', null), 'abcdefghij'), r.deps)],
    ];
    for (const [name, p] of reqs) {
      const res = await p;
      expect(res.status, name).toBe(401);
      expect(res.headers.get('cache-control'), name).toBe('no-store');
      expect(await body(res), name).toMatchObject({ ok: false, code: 'signin' });
    }
    expect(r.db.rows('log_days')).toEqual([]);
    expect(r.bucket.objects.size).toBe(0);
  });

  it('a stale session cookie is signed out too', async () => {
    const r = rig();
    const res = await handleDays(r.ctx(getReq('/days', 'wf_session=not-a-real-token')), r.deps);
    expect(res.status).toBe(401);
  });

  it('refuses a write from another site, and says so without AUTH_DB', async () => {
    const r = rig();
    const { cookie } = await signIn(r.db, 'sailor@gmail.com', NOW);
    const res = await handleUpload(r.ctx(uploadReq(await payloadOf(oneRaceLog(GUN), { sail: 'USA 833' }), cookie, { origin: 'https://evil.example' })), r.deps);
    expect(res.status).toBe(403);
    const off = await handleDays({ request: getReq('/days', cookie), env: { ...r.env, AUTH_DB: undefined } }, r.deps);
    expect(off.status).toBe(503);
  });

  it('signed in: 200 on each, and never another sailor’s email or id, only their domain', async () => {
    const r = rig();
    const a = await signIn(r.db, 'first.last@gmail.com', NOW);
    const b = await signIn(r.db, 'crew@annapolisyc.org', NOW);
    const up = await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833', boatClass: 'J/70' });
    expect(up.status).toBe(200);
    const u = await body(up);
    const dayId = u.dayId as string;

    const days = await handleDays(r.ctx(getReq('/days', b.cookie)), r.deps);
    const day = await handleDay(r.ctx(getReq(`/day/${dayId}`, b.cookie), dayId), r.deps);
    const resolve = await handleResolve(r.ctx(jsonReq('/resolve', { races: [{ gunMs: GUN + 10_000, ...ANNAPOLIS }] }, b.cookie)), r.deps);
    for (const res of [days, day, resolve]) {
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const text = JSON.stringify(await res.clone().json());
      expect(text).not.toContain('first.last');
      expect(text).not.toContain(a.user.id);
      expect(text).not.toContain('@');
    }
    const d = (await body(day)) as { races: { boats: { by: string; mine: boolean; sail: string; url: string }[] }[] };
    expect(d.races[0].boats[0]).toMatchObject({ by: 'gmail.com', mine: false, sail: 'USA 833' });
    const data = await handleData(r.ctx(getReq(d.races[0].boats[0].url.replace('/api/logs', ''), b.cookie)), r.deps);
    expect(data.status).toBe(200);
    expect(data.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(new Uint8Array(await data.arrayBuffer()).slice(0, 2)).toEqual(new Uint8Array([0x1f, 0x8b]));
  });
});

describe('upload plausibility', () => {
  let r: Rig;
  let cookie: string;
  beforeEach(async () => {
    r = rig();
    cookie = (await signIn(r.db, 'sailor@gmail.com', NOW)).cookie;
  });
  const send = (gz: Uint8Array | string, o: { type?: string } = {}) => handleUpload(r.ctx(uploadReq(gz, cookie, o)), r.deps);
  const refusal = async (gz: Uint8Array) => {
    const res = await send(gz);
    expect(res.status).toBe(422);
    return (await body(res)) as { code: string; problems?: string[] };
  };

  it('415 for anything but octet-stream, 413 over 2 MB', async () => {
    expect((await send(await payloadOf(oneRaceLog(GUN), { sail: 'USA 833' }), { type: 'application/json' })).status).toBe(415);
    expect((await send('x'.repeat(2_000_001))).status).toBe(413);
  });

  it('422 for bytes that are not a payload', async () => {
    expect((await refusal(new TextEncoder().encode('not gzip at all'))).code).toBe('unreadable');
  });

  it('422 for each header rule', async () => {
    expect((await refusal(await custom({}, ['kind']))).problems).toContain('not a boat-log payload');
    expect((await refusal(await custom({ event: 'fDHdPcEOM6mcMRkdXNnj' }))).problems).toContain('not a boat-log payload');
    expect((await refusal(await custom({ race: '202606061800' }))).problems).toContain('bad race id');
    expect((await refusal(await custom({ name: '<b>Rumbleboat</b>' }))).problems).toContain('bad boat name');
    expect((await refusal(await custom({ name: 'x'.repeat(41) }))).problems).toContain('bad boat name');
    expect((await refusal(await custom({ sail: '' }))).problems).toContain('no boat name or sail number');
    expect((await refusal(await custom({ sail: 'NONE' }))).problems).toContain('bad sail number');
    expect((await refusal(await custom({ boatClass: '<b>' }))).problems).toContain('bad class');
    expect((await refusal(await custom({ endMs: GUN - 1 }))).problems).toContain('bad race end');
    expect((await refusal(await custom({ srcSha256: 'abc' }))).problems).toContain('bad source hash');
    expect((await refusal(await custom({ rateHz: 500 }))).problems).toContain('bad logging rate');
    expect((await refusal(await custom({ gunMs: GUN - 30 * MIN, race: '202606061725', endMs: GUN }))).problems).toContain('the gun is not inside the window');
  });

  it('tidies a boat name before checking it, as the review form does, and takes ( ) and :', async () => {
    const r = rig();
    const { cookie } = await signIn(r.db, 'a@gmail.com', NOW);
    // 40 characters once tidied, 46 as sent.
    const padded = `  ${'Rhumb   Line'.padEnd(42, 'x')}  `;
    const one = await upload(r, cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: '', name: padded });
    expect(one.status).toBe(200);
    const two = await upload(r, cookie, oneRaceLog(GUN + 60 * MIN, { endAfter: 45 }), { sail: 'USA 833', name: 'Rhumb Line (II): Too' }, src(), { now: () => NOW + 1_000 });
    expect(two.status).toBe(200);
    expect(r.db.rows('log_entries').map((e) => JSON.parse(e.flags as string).boatName).sort()).toEqual(['Rhumb Line (II): Too', `Rhumb Line${'x'.repeat(30)}`]);
    expect((await refusal(await custom({ name: '  <b>x</b>  ' }))).problems).toContain('bad boat name');
    expect((await refusal(await custom({ sail: '', name: '   ' }))).problems).toContain('no boat name or sail number');
  });

  it('422 for a class not on the list', async () => {
    expect((await refusal(await custom({ boatClass: 'Optimist' }))).code).toBe('class');
  });

  it('422 for a log dated in the future', async () => {
    const later = GUN + 7 * 3_600_000;
    const log = oneRaceLog(later, { endAfter: 40 });
    const res = await send(await payloadOf(log, { sail: 'USA 833' }));
    expect(res.status).toBe(422);
    expect(((await body(res)) as { problems: string[] }).problems).toEqual(['dated in the future']);
  });

  it('422 for a too-short window', async () => {
    const log = synthLog({ t0: GUN - 20_000, minutes: 0.8, timers: [{ t: GUN, type: START }] });
    expect((await refusal(await payloadOf(log, { sail: 'USA 833' }))).problems).toContain('too short to be a race');
  });
});

describe('duplicates, replace and the daily limit', () => {
  it('409 for a file another sailor uploaded; the same sailor sending it again changes nothing', async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const b = await signIn(r.db, 'b@yahoo.com', NOW);
    const log = oneRaceLog(GUN, { endAfter: 45 });
    const s = src('the-file');
    const first = await body(await upload(r, a.cookie, log, { sail: 'USA 833' }, s));
    const again = await upload(r, a.cookie, log, { sail: 'USA 833' }, s);
    expect(again.status).toBe(200);
    expect((await body(again)).fileId).toBe(first.fileId);
    expect(r.db.rows('log_entries')).toHaveLength(1);
    expect(r.db.rows('log_files')).toHaveLength(1);
    expect(r.bucket.objects.size).toBe(1);
    const dup = await upload(r, b.cookie, log, { sail: 'USA 101' }, s);
    expect(dup.status).toBe(409);
    expect(await body(dup)).toMatchObject({ code: 'duplicate' });
  });

  it("replaces a sailor's older log of the same boat in the same race; other sailors' logs of it stay, labeled second log", async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const b = await signIn(r.db, 'b@yahoo.com', NOW + 1);
    const first = await body(await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833' }));
    const oldKey = logObjectKey(first.dayId as string, first.raceId as string, first.fileId as string);
    expect(r.bucket.objects.has(oldKey)).toBe(true);
    await upload(r, b.cookie, oneRaceLog(GUN + 2_000, { endAfter: 45 }), { sail: 'usa833' }, src(), { now: () => NOW + 5_000 });
    const second = await body(await upload(r, a.cookie, oneRaceLog(GUN + 1_000, { endAfter: 46 }), { sail: 'USA 833' }, src(), { now: () => NOW + 10_000 }));
    expect(second.replaced).toBe(1);
    expect(second.raceId).toBe(first.raceId);
    expect(r.bucket.objects.has(oldKey)).toBe(false);
    expect(r.db.rows('log_files').map((f) => f.id)).not.toContain(first.fileId);
    const day = (await body(await handleDay(r.ctx(getReq(`/day/${first.dayId}`, a.cookie), first.dayId as string), r.deps))) as {
      races: { boats: { sail: string; mine: boolean; second: boolean }[] }[];
    };
    expect(day.races).toHaveLength(1);
    expect(day.races[0].boats.map((x) => [x.sail, x.mine, x.second])).toEqual([
      ['USA 833', false, false],
      ['USA 833', true, true],
    ]);
  });

  it("a sailor's name-only log gives way to their later log of the same name with a sail number; another name or another sailor's log stays", async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const b = await signIn(r.db, 'b@yahoo.com', NOW + 1);
    const first = await body(await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: '', name: 'Rhumb Line' }));
    await upload(r, a.cookie, oneRaceLog(GUN + 500, { endAfter: 45 }), { sail: '', name: 'Kestrel' }, src(), { now: () => NOW + 2_000 });
    await upload(r, b.cookie, oneRaceLog(GUN + 1_500, { endAfter: 45 }), { sail: '', name: 'Rhumb Line' }, src(), { now: () => NOW + 3_000 });
    const later = await body(await upload(r, a.cookie, oneRaceLog(GUN + 1_000, { endAfter: 46 }), { sail: 'USA 833', name: 'rhumb  line' }, src(), { now: () => NOW + 5_000 }));
    expect(later.raceId).toBe(first.raceId);
    expect(later.replaced).toBe(1);
    expect(r.db.rows('log_files').map((f) => f.id)).not.toContain(first.fileId);
    const day = (await body(await handleDay(r.ctx(getReq(`/day/${first.dayId}`, a.cookie), first.dayId as string), r.deps))) as {
      races: { boats: { sail: string; name: string | null; mine: boolean }[] }[];
    };
    expect(day.races[0].boats.map((x) => [x.sail, x.name, x.mine]).sort()).toEqual([
      ['', 'Kestrel', true],
      ['', 'Rhumb Line', false],
      ['USA 833', 'rhumb line', true],
    ]);
  });

  it('boat names: a name alone, or a name with a sail number, labeled on the day; never inside another boat', async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const b = await signIn(r.db, 'b@yahoo.com', NOW + 1);
    const c = await signIn(r.db, 'c@outlook.com', NOW + 2);
    const one = await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833', name: 'Rhumb Line' });
    expect(one.status).toBe(200);
    const first = await body(one);
    expect((await upload(r, b.cookie, oneRaceLog(GUN + 1_000, { endAfter: 45 }), { sail: '', name: 'Kestrel' }, src(), { now: () => NOW + 2_000 })).status).toBe(200);
    expect((await upload(r, c.cookie, oneRaceLog(GUN + 2_000, { endAfter: 45 }), { sail: '', name: 'kestrel' }, src(), { now: () => NOW + 5_000 })).status).toBe(200);
    // Stored in the existing columns: the sail ('' for a name alone) on the file, the name in the entry's flags.
    expect(r.db.rows('log_files').map((f) => f.sail).sort()).toEqual(['', '', 'USA 833']);
    expect(r.db.rows('log_entries').map((e) => JSON.parse(e.flags as string).boatName).sort()).toEqual(['Kestrel', 'Rhumb Line', 'kestrel']);
    const day = (await body(await handleDay(r.ctx(getReq(`/day/${first.dayId}`, a.cookie), first.dayId as string), r.deps))) as {
      races: { boats: { sail: string; name: string | null; second: boolean }[] }[];
    };
    expect(day.races[0].boats.map((x) => [x.sail, x.name, x.second])).toEqual([
      ['USA 833', 'Rhumb Line', false],
      ['', 'Kestrel', false],
      // The same name from another sailor: one boat, so a second log.
      ['', 'kestrel', true],
    ]);
    const days = (await body(await handleDays(r.ctx(getReq('/days', a.cookie)), r.deps))) as { days: { boats: number }[] };
    expect(days.days[0].boats).toBe(2);
  });

  it('422 with neither a boat name nor a sail number', async () => {
    const r = rig();
    const { cookie } = await signIn(r.db, 'a@gmail.com', NOW);
    const res = await handleUpload(r.ctx(uploadReq(await custom({ sail: '', name: '   ' }), cookie)), r.deps);
    expect(res.status).toBe(422);
  });

  it("a log from before boat names still shows by its sail number; a new upload's name reaches the file's other starts", async () => {
    const r = rig();
    const { cookie } = await signIn(r.db, 'a@gmail.com', NOW);
    const two = synthLog({
      anchorMs: GUN,
      t0: GUN - 15 * MIN,
      minutes: 150,
      timers: [
        { t: GUN, type: START },
        { t: GUN + 45 * MIN, type: END },
        { t: GUN + 70 * MIN, type: START },
        { t: GUN + 115 * MIN, type: END },
      ],
    });
    const s = src('two-starts');
    const first = await body(await handleUpload(r.ctx(uploadReq(await payloadOf(two, { sail: 'USA 833' }, s, 0), cookie)), r.deps));
    // As stored before names were asked for: flags with no boatName.
    expect(JSON.parse(r.db.rows('log_entries')[0].flags as string)).not.toHaveProperty('boatName');
    const dayOf = async () =>
      ((await body(await handleDay(r.ctx(getReq(`/day/${first.dayId}`, cookie), first.dayId as string), r.deps))) as { races: { boats: { sail: string; name: string | null }[] }[] }).races;
    expect((await dayOf())[0].boats[0]).toMatchObject({ sail: 'USA 833', name: null });
    expect((await handleUpload(r.ctx(uploadReq(await payloadOf(two, { sail: 'USA 833', name: 'Rhumb Line' }, s, 1), cookie)), r.deps)).status).toBe(200);
    const races = await dayOf();
    expect(races).toHaveLength(2);
    for (const race of races) expect(race.boats[0]).toMatchObject({ sail: 'USA 833', name: 'Rhumb Line' });
  });

  it('429 past the daily limit of race uploads', async () => {
    const r = rig({ dailyLimit: 2 });
    const { cookie } = await signIn(r.db, 'a@gmail.com', NOW);
    for (let i = 0; i < 2; i++) expect((await upload(r, cookie, oneRaceLog(GUN + i * 90 * MIN, { endAfter: 40 }), { sail: 'USA 833' }, src(), { now: () => NOW + 3 * 3_600_000 })).status).toBe(200);
    const res = await upload(r, cookie, oneRaceLog(GUN + 180 * MIN, { endAfter: 40 }), { sail: 'USA 833' }, src(), { now: () => NOW + 3 * 3_600_000 });
    expect(res.status).toBe(429);
    expect(await body(res)).toMatchObject({ code: 'limit' });
    // Another sailor has their own count.
    const other = await signIn(r.db, 'b@gmail.com', NOW);
    expect((await upload(r, other.cookie, oneRaceLog(GUN, { endAfter: 40 }), { sail: 'USA 7' }, src(), { now: () => NOW + 3 * 3_600_000 })).status).toBe(200);
  });
});

describe('days and races across boats', () => {
  it('joins boats within 30 s and 2 km into one start; a start 60 s later and a far boat stay separate; medians recomputed', async () => {
    const r = rig();
    const users = await Promise.all(['a@gmail.com', 'b@gmail.com', 'c@gmail.com', 'd@gmail.com', 'e@gmail.com'].map((e) => signIn(r.db, e, NOW)));
    const ups = [
      await body(await upload(r, users[0].cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833', boatClass: 'J/70' })),
      await body(await upload(r, users[1].cookie, oneRaceLog(GUN + 20_000, { endAfter: 45, ...east(800) }), { sail: 'USA 101', boatClass: 'J/70' })),
      await body(await upload(r, users[2].cookie, oneRaceLog(GUN + 4_000, { endAfter: 45, ...east(1_500) }), { sail: 'USA 42', boatClass: 'J/70' })),
      await body(await upload(r, users[3].cookie, oneRaceLog(GUN + 60_000, { endAfter: 45 }), { sail: 'USA 7', boatClass: 'J/105' })),
      await body(await upload(r, users[4].cookie, oneRaceLog(GUN, { endAfter: 45, ...east(5_000) }), { sail: 'USA 1290' })),
    ];
    expect(new Set(ups.map((u) => u.dayId)).size).toBe(1);
    expect(ups[1].raceId).toBe(ups[0].raceId);
    expect(ups[2].raceId).toBe(ups[0].raceId);
    expect(ups[3].raceId).not.toBe(ups[0].raceId);
    expect(ups[4].raceId).not.toBe(ups[0].raceId);
    const race = r.db.rows('log_races').find((x) => x.id === ups[0].raceId)!;
    expect(race.gun_ms).toBe(GUN + 4_000);
    expect(race.fleet).toBe('J/70');
    const c = east(800);
    expect(race.lon as number).toBeCloseTo(c.lon, 3);

    const day = (await body(await handleDay(r.ctx(getReq(`/day/${ups[0].dayId}`, users[0].cookie), ups[0].dayId as string), r.deps))) as {
      day: { name: string; dateLabel: string };
      races: { label: string; fleet: string | null; boats: unknown[] }[];
    };
    expect(day.day).toMatchObject({ name: 'Annapolis, MD', dateLabel: 'Sat Jun 6' });
    expect(day.races.map((x) => [x.label.replace(/\s/g, ' '), x.boats.length, x.fleet])).toEqual([
      ['1:55 PM start', 1, null],
      ['1:55 PM start', 3, 'J/70'],
      ['1:56 PM start', 1, 'J/105'],
    ]);
    const days = (await body(await handleDays(r.ctx(getReq('/days', users[0].cookie)), r.deps))) as { days: { starts: number; boats: number }[] };
    expect(days.days).toEqual([expect.objectContaining({ name: 'Annapolis, MD', date: '2026-06-06', dateLabel: 'Sat Jun 6', starts: 3, boats: 5 })]);
  });

  it('files a late-evening start under its Eastern date, and keeps two venues on one date apart', async () => {
    const late = iso('2026-07-05T00:30:00Z');
    const r = rig({ now: () => late + 3 * 3_600_000, place: undefined, fetch: (async () => new Response('{}')) as typeof fetch });
    const { cookie } = await signIn(r.db, 'a@gmail.com', late);
    const here = await body(await upload(r, cookie, oneRaceLog(late, { endAfter: 40 }), { sail: 'USA 833' }));
    const there = await body(await upload(r, cookie, oneRaceLog(late + 30 * 60_000, { endAfter: 40, lat: 38.6479, lon: -9.4372 }), { sail: 'USA 833' }));
    expect(here.day).toMatchObject({ name: 'Annapolis, MD', date: '2026-07-04', dateLabel: 'Sat Jul 4' });
    expect(there.day).toMatchObject({ name: 'Cascais, PT', date: '2026-07-04' });
    expect(here.dayId).not.toBe(there.dayId);
  });

  it('resolve says which day and start a race would join, and that a new place is named after upload', async () => {
    const r = rig();
    const { cookie } = await signIn(r.db, 'a@gmail.com', NOW);
    const before = (await body(await handleResolve(r.ctx(jsonReq('/resolve', { races: [{ gunMs: GUN, ...ANNAPOLIS }] }, cookie)), r.deps))) as { races: { day: unknown; race: unknown }[] };
    expect(before.races[0]).toMatchObject({ day: null, race: null, date: '2026-06-06' });
    const up = await body(await upload(r, cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833' }));
    const after = (await body(await handleResolve(r.ctx(jsonReq('/resolve', { races: [{ gunMs: GUN + 15_000, ...ANNAPOLIS }, { gunMs: GUN + 40 * MIN, ...ANNAPOLIS }] }, cookie)), r.deps))) as {
      races: { day: { id: string } | null; race: { id: string; boats: number } | null }[];
    };
    expect(after.races[0]).toMatchObject({ day: { id: up.dayId }, race: { id: up.raceId, boats: 1 } });
    expect(after.races[1]).toMatchObject({ day: { id: up.dayId }, race: null });
    expect(r.db.rows('log_days')).toHaveLength(1);
  });
});

describe('remove', () => {
  it('owner only; deletes the R2 objects, then emptied starts and days; medians recomputed', async () => {
    const r = rig();
    const a = await signIn(r.db, 'a@gmail.com', NOW);
    const b = await signIn(r.db, 'b@gmail.com', NOW);
    const ua = await body(await upload(r, a.cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833' }));
    const ub = await body(await upload(r, b.cookie, oneRaceLog(GUN + 10_000, { endAfter: 45, ...east(1_000) }), { sail: 'USA 101' }));
    expect(ub.raceId).toBe(ua.raceId);
    expect(r.db.rows('log_races')[0].gun_ms).toBe(GUN + 5_000);

    const notYours = await handleDeleteFile(r.ctx(delReq(ua.fileId as string, b.cookie), ua.fileId as string), r.deps);
    expect(notYours.status).toBe(403);
    expect(r.bucket.objects.size).toBe(2);

    const mine = await handleDeleteFile(r.ctx(delReq(ua.fileId as string, a.cookie), ua.fileId as string), r.deps);
    expect(mine.status).toBe(200);
    expect(r.bucket.objects.has(logObjectKey(ua.dayId as string, ua.raceId as string, ua.fileId as string))).toBe(false);
    expect(r.bucket.objects.size).toBe(1);
    const race = r.db.rows('log_races')[0];
    expect(race.gun_ms).toBe(GUN + 10_000);
    expect(race.lon as number).toBeCloseTo(east(1_000).lon, 4);

    expect((await handleDeleteFile(r.ctx(delReq(ub.fileId as string, b.cookie), ub.fileId as string), r.deps)).status).toBe(200);
    expect(r.bucket.objects.size).toBe(0);
    for (const t of ['log_days', 'log_files', 'log_races', 'log_entries']) expect(r.db.rows(t), t).toEqual([]);
    expect((await handleDay(r.ctx(getReq(`/day/${ua.dayId}`, a.cookie), ua.dayId as string), r.deps)).status).toBe(404);
  });

  it('a stale data link is 404 once its log is replaced', async () => {
    const r = rig();
    const { cookie } = await signIn(r.db, 'a@gmail.com', NOW);
    const ua = await body(await upload(r, cookie, oneRaceLog(GUN, { endAfter: 45 }), { sail: 'USA 833' }));
    const day = (await body(await handleDay(r.ctx(getReq(`/day/${ua.dayId}`, cookie), ua.dayId as string), r.deps))) as { races: { boats: { url: string }[] }[] };
    const url = day.races[0].boats[0].url.replace('/api/logs', '');
    await upload(r, cookie, oneRaceLog(GUN, { endAfter: 50 }), { sail: 'USA 833' });
    expect((await handleData(r.ctx(getReq(url, cookie)), r.deps)).status).toBe(404);
  });
});
