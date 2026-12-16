/**
 * Boat logs, phase 1 (README "Boat logs (uploads without the feed)"): signed-in sailors upload their own
 * Vakaros logs with no RaceSense feed to check them against, and Recall sorts them into days, places
 * and races by the boats' own start timers. The handlers behind functions/api/logs/*, kept in a `_`
 * file (not a route) so tests and the dev mock call them directly.
 *
 * Trust without the feed: everything (upload and every read) needs a signed-in session (401
 * `{ ok:false, code:'signin' }`); an uploader is shown by their email's domain only, worked out at read
 * time (no email or user id ever goes to anyone else); only a file's owner removes it; the payload is
 * decoded and checked here (src/data/vkx/validate.ts logPayloadProblems); one source file belongs to one
 * sailor (409 for anyone else); 30 race uploads per sailor per Eastern day (D1 auth_rate_limits).
 *
 * Storage: D1 (AUTH_DB; migrations/0006_boat_logs.sql) for days, files, races and entries; R2
 * (VKX_BUCKET) for each entry's payload at u1/<dayId>/<raceId>/<fileId>.bin. Queries stay single-table
 * (two round trips rather than a JOIN) so tests/d1mem.ts runs them. A boat is its sail number (log_files.sail, ''
 * when the uploader gave only a name) and its name, if given, kept in each of its entries' flags (EntryFlags.boatName)
 * so no new column is needed; rows from before names were asked for have none and show the sail number alone. Foreign keys aren't relied on: an
 * entry's R2 object, its row, an emptied race and an emptied day are each deleted here.
 */
import { countRateHit, type D1Like, type UserRow } from './_authDb';
import { notSameOrigin } from './_auth';
import { jsonOut, viewerOf, type PaywallEnv } from './_paywall';
import { MAX_UPLOAD_BYTES, PAYLOAD_TYPE, readCapped, type R2BucketLike } from './_vkx';
import { isFallbackPlace, newBudget, placeName, type GeocodeBudget, type GeocodeDeps } from './_geocode';
import { PayloadError, decodePayloadRaw, gunzip, sha256Hex, type PayloadTrack } from '../src/data/vkx/compact';
import { logPayloadProblems } from '../src/data/vkx/validate';
import { MAX_RACES_PER_FILE, fixAt } from '../src/data/logs/detect';
import { RACE_GUN_MS, SAILED_FAR_GUN_MS, dayCenter, joinDay, joinRace, joinsBySailing, raceCenter, startersOf, type RaceTrack } from '../src/data/logs/group';
import { boatIdentity, knownClass, replacesBoat, sameBoat, validBoatName, validSail, type BoatId } from '../src/data/logs/boat';
import { DAY_RE, dayLabel, easternDay, easternDayEnd, startLabel } from '../src/data/logs/time';

export interface LogsEnv extends PaywallEnv {
  VKX_BUCKET?: R2BucketLike;
}

export interface LogsDeps {
  now?: () => number;
  /** Nominatim's fetch; tests mock it. */
  fetch?: typeof fetch;
  /** Edge cache (caches.default in production) for place names; null to skip. */
  cache?: Cache | null;
  /**
   * A day's place name; the default is functions/_geocode.ts placeName (a quick lookup for a new day, a full one with
   * shore probes for a rename), sharing the upload's call budget. The dev mock's `--geocode=fixture` sets it.
   */
  place?: (lat: number, lon: number, o: { rename: boolean }) => Promise<string>;
  /** Waits between Nominatim calls in a rename; tests advance a fake clock. */
  sleep?: (ms: number) => Promise<void>;
  /** Race uploads per sailor per Eastern day; null: no limit. */
  dailyLimit?: number | null;
}

export interface LogsCtx {
  request: Request;
  env: LogsEnv;
  params?: { id?: string | string[] };
  waitUntil?(p: Promise<unknown>): void;
}

export const DAILY_UPLOADS = 30;
export const ID_RE = /^[A-Za-z0-9]{10}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
/** Days a list answers at most (more of the last date, so a date is never split across pages). */
export const DAYS_PAGE = 30;
const DAYS_SCAN = 500;
const MAX_JSON_BYTES = 8_000;
/** D1 allows 100 bound parameters a statement. */
const IN_CHUNK = 90;
export const DATA_CACHE = 'private, max-age=86400';

export const logObjectKey = (dayId: string, raceId: string, fileId: string): string => `u1/${dayId}/${raceId}/${fileId}.bin`;
export const logDataUrl = (raceId: string, fileId: string, sha: string): string => `/api/logs/data?${new URLSearchParams({ race: raceId, file: fileId, h: sha })}`;
export const rateKey = (userId: string, day: string): string => `logs:${userId}:${day}`;

// ---- rows

interface DayRow {
  id: string;
  day: string;
  lat: number;
  lon: number;
  place: string;
  title: string | null;
  created_at: number;
}
interface RaceRow {
  id: string;
  day_id: string;
  gun_ms: number;
  lat: number;
  lon: number;
  fleet: string | null;
  label: string | null;
}
interface FileRow {
  id: string;
  day_id: string;
  user_id: string;
  sail: string;
  boat_class: string | null;
  source_sha: string;
  status: string;
  uploaded_at: number;
}
interface EntryRow {
  race_id: string;
  file_id: string;
  gun_ms: number;
  r2_key: string;
  payload_sha: string;
  bytes: number;
  rate_hz: number | null;
  t0: number;
  t1: number;
  flags: string | null;
}
/**
 * log_entries.flags: the boat's position at its gun (a race's position is its starters' median), an estimated end, the
 * boat's name, and whether it joined the race by sailing it rather than starting with it.
 */
interface EntryFlags {
  gunLat: number;
  gunLon: number;
  estimatedEnd?: true;
  /** In the race because it sailed it (src/data/logs/group.ts joinsBySailing), not one of its starters. */
  sailed?: true;
  /** The boat's name as the uploader typed it (the file's latest upload; absent on older rows). */
  boatName?: string;
}

const DAY_COLS = 'id, day, lat, lon, place, title, created_at';
const RACE_COLS = 'id, day_id, gun_ms, lat, lon, fleet, label';
const FILE_COLS = 'id, day_id, user_id, sail, boat_class, source_sha, status, uploaded_at';
const ENTRY_COLS = 'race_id, file_id, gun_ms, r2_key, payload_sha, bytes, rate_hz, t0, t1, flags';

const flagsOf = (e: EntryRow): EntryFlags | null => {
  try {
    const f = JSON.parse(e.flags ?? 'null') as EntryFlags | null;
    return f && Number.isFinite(f.gunLat) && Number.isFinite(f.gunLon) ? f : null;
  } catch {
    return null;
  }
};

/** An entry's boat name, or null (none given, or a row from before names). */
const boatNameOf = (e: EntryRow): string | null => {
  try {
    const n = (JSON.parse(e.flags ?? 'null') as EntryFlags | null)?.boatName;
    return typeof n === 'string' ? validBoatName(n) : null;
  } catch {
    return null;
  }
};
const boatOf = (f: FileRow, e: EntryRow): BoatId => ({ sail: f.sail, name: boatNameOf(e) });

const dayName = (d: Pick<DayRow, 'title' | 'place'>): string => d.title ?? d.place;
const raceLabel = (r: Pick<RaceRow, 'label' | 'gun_ms'>): string => r.label ?? startLabel(r.gun_ms);
export const emailDomain = (email: string): string => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

async function all<T>(db: D1Like, sql: string, ...binds: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...binds).all<T>()).results;
}

/** `SELECT cols FROM table WHERE col IN (…)` over any number of ids, in chunks. */
async function whereIn<T>(db: D1Like, cols: string, table: string, col: string, ids: readonly string[]): Promise<T[]> {
  const uniq = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < uniq.length; i += IN_CHUNK) {
    const part = uniq.slice(i, i + IN_CHUNK);
    out.push(...(await all<T>(db, `SELECT ${cols} FROM ${table} WHERE ${col} IN (${part.map(() => '?').join(', ')})`, ...part)));
  }
  return out;
}

/** 10 random letters and digits. */
export function newLogId(): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  while (s.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && s.length < 10) s += abc[b % 62];
    }
  }
  return s;
}

// ---- responses

const fail = (status: number, code: string, error: string, extra: Record<string, unknown> = {}): Response => jsonOut(status, { ok: false, code, error, ...extra });
const ok = (body: Record<string, unknown>): Response => jsonOut(200, { ok: true, ...body });

export const SIGNIN_TEXT = 'Sign in to see and share boat logs.';
const UNAVAILABLE_TEXT = 'Boat logs are unavailable right now. Try again in a minute.';
/** Upload refusals in sailor's words; the technical reason rides along as `detail` or `problems`, never shown. */
export const UNREADABLE = "Recall couldn't read this race from your log. Try the upload again, and if it fails again, send us a note with Feedback.";
export const REFUSED = "This race's track didn't pass Recall's checks, so it wasn't saved. If the log looks right to you, send us a note with Feedback.";

/** Any unexpected failure (D1 or R2 down) as a JSON 503, never a bare 500. */
async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch {
    console.error('[recall logs] request failed');
    return fail(503, 'unavailable', UNAVAILABLE_TEXT);
  }
}

interface Signed {
  db: D1Like;
  user: UserRow;
  now: number;
}

/** The signed-in sailor, or the response that refuses the request. */
async function signedIn(ctx: LogsCtx, deps: LogsDeps, write: boolean): Promise<Signed | Response> {
  const now = (deps.now ?? Date.now)();
  const db = ctx.env.AUTH_DB;
  if (!db) return fail(503, 'unavailable', 'Boat logs are not set up on this site.');
  if (write && notSameOrigin(ctx.request)) return fail(403, 'forbidden', 'Refused: not from this site.');
  let user: UserRow | null;
  try {
    user = (await viewerOf(ctx.request, ctx.env, now)).user;
  } catch {
    return fail(503, 'unavailable', 'Sign-in is unavailable right now. Try again in a minute.');
  }
  if (!user) return fail(401, 'signin', SIGNIN_TEXT);
  return { db, user, now };
}

const noBucket = (): Response => fail(503, 'no-storage', 'Boat-log storage is not set up on this site.');

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await readCapped(req, MAX_JSON_BYTES);
  if (!raw) return null;
  try {
    const b = JSON.parse(new TextDecoder().decode(raw)) as unknown;
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const idParam = (ctx: LogsCtx): string => {
  const p = ctx.params?.id;
  return Array.isArray(p) ? (p.length === 1 ? p[0] : '') : (p ?? '');
};

// ---- storage steps

/** Remove one entry: its R2 object, then its row. The race is recomputed later (`affected`). */
async function dropEntry(db: D1Like, bucket: R2BucketLike, e: EntryRow, affected: Set<string>): Promise<void> {
  await bucket.delete(e.r2_key);
  await db.prepare('DELETE FROM log_entries WHERE race_id = ? AND file_id = ?').bind(e.race_id, e.file_id).run();
  affected.add(e.race_id);
}

/** A race's gun, position and fleet from its entries; deleted with none left, and its day with no race left. */
async function recompute(db: D1Like, raceId: string): Promise<void> {
  const race = await db.prepare(`SELECT ${RACE_COLS} FROM log_races WHERE id = ?`).bind(raceId).first<RaceRow>();
  if (!race) return;
  const es = await all<EntryRow>(db, `SELECT ${ENTRY_COLS} FROM log_entries WHERE race_id = ?`, raceId);
  if (!es.length) {
    await db.prepare('DELETE FROM log_races WHERE id = ?').bind(raceId).run();
    const left = await db.prepare('SELECT id FROM log_races WHERE day_id = ? LIMIT 1').bind(race.day_id).first();
    if (!left) await db.prepare('DELETE FROM log_days WHERE id = ?').bind(race.day_id).run();
    return;
  }
  const at = es.map((e) => {
    const f = flagsOf(e);
    return { e, f, gunMs: e.gun_ms, lat: f?.gunLat ?? race.lat, lon: f?.gunLon ?? race.lon, sailed: !!f?.sailed };
  });
  const starters = new Set(startersOf(at));
  // Boats that started together outnumbering the race's first starters become its starters.
  for (const b of at) {
    if (!b.f || b.sailed === !starters.has(b)) continue;
    const next: EntryFlags = { ...b.f, sailed: starters.has(b) ? undefined : true };
    await db.prepare('UPDATE log_entries SET flags = ? WHERE race_id = ? AND file_id = ?').bind(JSON.stringify(next), b.e.race_id, b.e.file_id).run();
  }
  const c = raceCenter([...starters]);
  const classes = new Set((await whereIn<FileRow>(db, FILE_COLS, 'log_files', 'id', es.map((e) => e.file_id))).map((f) => f.boat_class ?? ''));
  const fleet = classes.size === 1 ? [...classes][0] || null : null;
  await db.prepare('UPDATE log_races SET gun_ms = ?, lat = ?, lon = ?, fleet = ? WHERE id = ?').bind(c.gunMs, c.lat, c.lon, fleet, raceId).run();
}

async function recomputeAll(db: D1Like, affected: Set<string>): Promise<void> {
  for (const id of affected) await recompute(db, id);
}

/** Delete file rows left with no entries. */
async function dropEmptyFiles(db: D1Like, fileIds: Iterable<string>): Promise<void> {
  for (const id of new Set(fileIds)) {
    const left = await db.prepare('SELECT race_id FROM log_entries WHERE file_id = ? LIMIT 1').bind(id).first();
    if (!left) await db.prepare('DELETE FROM log_files WHERE id = ?').bind(id).run();
  }
}

/** Payloads read from R2 to look for a race a boat sailed, at most, per upload and per race. */
export const SAILED_LOOKS = 8;
export const SAILED_LOOKS_PER_RACE = 4;

/**
 * The race of `held` (the day's races with boats in them) the boat `mine` sailed, by its track against theirs
 * (group.ts joinsBySailing): the most time together if several. Never a race this file is already in (one of its other
 * races). A payload that can't be read is no evidence: with none, no race.
 */
async function sailedRace(db: D1Like, bucket: R2BucketLike, held: RaceRow[], entries: EntryRow[], fileId: string | null, mine: RaceTrack): Promise<RaceRow | null> {
  const near = held
    .filter((r) => Math.abs(r.gun_ms - mine.gunMs) <= SAILED_FAR_GUN_MS && !entries.some((e) => e.race_id === r.id && e.file_id === fileId))
    .sort((a, b) => Math.abs(a.gun_ms - mine.gunMs) - Math.abs(b.gun_ms - mine.gunMs));
  if (!near.length) return null;
  const files = new Map((await whereIn<FileRow>(db, FILE_COLS, 'log_files', 'id', entries.filter((e) => near.some((r) => r.id === e.race_id)).map((e) => e.file_id))).map((f) => [f.id, f]));
  let looks = SAILED_LOOKS;
  let best: RaceRow | null = null;
  let bestMs = 0;
  for (const r of near) {
    // Its starters first, nearest the race's gun.
    const es = entries
      .filter((e) => e.race_id === r.id && files.get(e.file_id)?.status === 'ok')
      .sort((a, b) => Number(!!flagsOf(a)?.sailed) - Number(!!flagsOf(b)?.sailed) || Math.abs(a.gun_ms - r.gun_ms) - Math.abs(b.gun_ms - r.gun_ms))
      .slice(0, Math.min(SAILED_LOOKS_PER_RACE, looks));
    looks -= es.length;
    const boats: RaceTrack[] = [];
    for (const e of es) {
      try {
        const obj = await bucket.get(e.r2_key);
        if (!obj) continue;
        const p = decodePayloadRaw(await gunzip(new Uint8Array(await obj.arrayBuffer())));
        boats.push({ gunMs: e.gun_ms, endMs: p.header.endMs ?? e.gun_ms, estimatedEnd: !!p.header.estimatedEnd, boatClass: files.get(e.file_id)?.boat_class ?? null, t: p.t, lat: p.lat, lon: p.lon });
      } catch (err) {
        if (!(err instanceof PayloadError)) throw err;
      }
    }
    const ms = boats.length ? joinsBySailing(mine, { gunMs: r.gun_ms, boats }) : null;
    if (ms != null && ms > bestMs) {
      best = r;
      bestMs = ms;
    }
    if (looks <= 0) break;
  }
  return best;
}

// ---- POST /api/logs/upload

/**
 * One race of one boat's log: the gzipped log payload (src/data/logs/payload.ts) as
 * application/octet-stream, ≤ 2 MB. The boat's name and/or sail number, class and the source file's SHA-256 ride in
 * its header.
 */
export async function handleUpload(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, true);
    if (s instanceof Response) return s;
    const { db, user, now } = s;
    const bucket = ctx.env.VKX_BUCKET;
    if (!bucket) return noBucket();
    const req = ctx.request;
    const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type !== PAYLOAD_TYPE) return fail(415, 'type', `Send the log as ${PAYLOAD_TYPE}.`);
    const gz = await readCapped(req, MAX_UPLOAD_BYTES);
    if (!gz) return fail(413, 'too-large', `That race is over ${MAX_UPLOAD_BYTES / 1e6} MB packed.`);

    let track: PayloadTrack;
    try {
      track = decodePayloadRaw(await gunzip(gz));
    } catch (e) {
      if (e instanceof PayloadError) return fail(422, 'unreadable', UNREADABLE, { detail: e.message });
      throw e;
    }
    const problems = logPayloadProblems(track, now);
    if (problems.length) return fail(422, 'refused', REFUSED, { problems });
    const h = track.header;
    const sail = h.sail ? validSail(h.sail) : '';
    if (sail === null) return fail(422, 'sail', 'That sail number needs letters and digits only, with at least one digit.');
    const boatName = h.name ? validBoatName(h.name) : null;
    if (!sail && !boatName) return fail(422, 'boat', "Give the boat's name or its sail number.");
    const boat: BoatId = { sail, name: boatName };
    const boatClass = h.boatClass ? knownClass(h.boatClass) : null;
    if (h.boatClass && !boatClass) return fail(422, 'class', "That class isn't on Recall's list.");

    let file = await db.prepare(`SELECT ${FILE_COLS} FROM log_files WHERE source_sha = ?`).bind(h.srcSha256).first<FileRow>();
    if (file && file.user_id !== user.id) return fail(409, 'duplicate', 'This log was already uploaded by another sailor.');

    if (deps.dailyLimit !== null) {
      const today = easternDay(now);
      // The counter's window is the Eastern day's end, so the hourly prune keeps it all day.
      const n = await countRateHit(db, rateKey(user.id, today), easternDayEnd(today));
      if (n > (deps.dailyLimit ?? DAILY_UPLOADS)) return fail(429, 'limit', `That's ${deps.dailyLimit ?? DAILY_UPLOADS} races today, the daily limit. Try again tomorrow.`);
    }

    const budget = newBudget(now);
    const gun = h.gunMs;
    const at = fixAt({ n: track.t.length, t: track.t, lat: track.lat, lon: track.lon }, gun);
    const affected = new Set<string>();
    const touchedFiles: string[] = [];
    if (file) {
      const mine = await all<EntryRow>(db, `SELECT ${ENTRY_COLS} FROM log_entries WHERE file_id = ?`, file.id);
      const same = mine.filter((e) => Math.abs(e.gun_ms - gun) <= RACE_GUN_MS);
      if (!same.length && mine.length >= MAX_RACES_PER_FILE) return fail(422, 'races', `One log can hold at most ${MAX_RACES_PER_FILE} races.`);
      // The same file sent again: its entry for this race is replaced, not doubled.
      for (const e of same) await dropEntry(db, bucket, e, affected);
    }

    const date = easternDay(gun);
    let day = joinDay(await all<DayRow>(db, `SELECT ${DAY_COLS} FROM log_days WHERE day = ?`, date), at);
    let created: DayRow | null = null;
    if (!day) {
      const c = dayCenter(at);
      const place = await nameOf(ctx, deps, budget, c.lat, c.lon, false);
      day = { id: newLogId(), day: date, lat: c.lat, lon: c.lon, place, title: null, created_at: now };
      await db
        .prepare('INSERT INTO log_days (id, day, lat, lon, place, title, title_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(day.id, day.day, day.lat, day.lon, day.place, null, null, now, now)
        .run();
      created = day;
    }

    const races = await all<RaceRow>(db, `SELECT ${RACE_COLS} FROM log_races WHERE day_id = ?`, day.id);
    const dayEntries = await whereIn<EntryRow>(db, ENTRY_COLS, 'log_entries', 'race_id', races.map((r) => r.id));
    const held = races.filter((r) => dayEntries.some((e) => e.race_id === r.id));
    const asJoin = (rs: RaceRow[]) => rs.map((r) => ({ ...r, gunMs: r.gun_ms }));
    // Started with a race; else sailed one; else the race this file's earlier upload just left (kept, not renewed).
    let race = joinRace(asJoin(held), gun, at) as RaceRow | null;
    let sailed = false;
    if (!race) {
      const mine: RaceTrack = { gunMs: gun, endMs: h.endMs ?? gun, estimatedEnd: !!h.estimatedEnd, boatClass, t: track.t, lat: track.lat, lon: track.lon };
      race = await sailedRace(db, bucket, held, dayEntries, file?.id ?? null, mine);
      sailed = !!race;
    }
    race ??= joinRace(asJoin(races.filter((r) => !held.includes(r))), gun, at) as RaceRow | null;
    if (!race) {
      race = { id: newLogId(), day_id: day.id, gun_ms: gun, lat: at.lat, lon: at.lon, fleet: boatClass, label: null };
      await db
        .prepare('INSERT INTO log_races (id, day_id, gun_ms, lat, lon, fleet, label, label_by, line_json, feed_event, feed_div, feed_race, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(race.id, day.id, gun, at.lat, at.lon, boatClass, null, null, null, null, null, null, now)
        .run();
    }

    if (!file) {
      file = { id: newLogId(), day_id: day.id, user_id: user.id, sail, boat_class: boatClass, source_sha: h.srcSha256, status: 'ok', uploaded_at: now };
      await db
        .prepare('INSERT INTO log_files (id, day_id, user_id, sail, boat_class, source_sha, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(file.id, day.id, user.id, sail, boatClass, h.srcSha256, now)
        .run();
    } else {
      // uploaded_at stays the first upload's: it orders a boat's logs ("second log").
      await db.prepare('UPDATE log_files SET day_id = ?, sail = ?, boat_class = ? WHERE id = ?').bind(day.id, sail, boatClass, file.id).run();
      // The name lives in each entry: the file's other races take this upload's, as they take its sail.
      for (const e of await all<EntryRow>(db, `SELECT ${ENTRY_COLS} FROM log_entries WHERE file_id = ?`, file.id)) {
        const f = flagsOf(e);
        if (!f || (f.boatName ?? null) === boatName) continue;
        const next: EntryFlags = { ...f, boatName: boatName ?? undefined };
        await db.prepare('UPDATE log_entries SET flags = ? WHERE race_id = ? AND file_id = ?').bind(JSON.stringify(next), e.race_id, e.file_id).run();
      }
    }

    // One log per sailor per boat per race: their older log of this boat here gives way to this one.
    const inRace = await all<EntryRow>(db, `SELECT ${ENTRY_COLS} FROM log_entries WHERE race_id = ?`, race.id);
    const owners = new Map((await whereIn<FileRow>(db, FILE_COLS, 'log_files', 'id', inRace.map((e) => e.file_id))).map((f) => [f.id, f]));
    let replaced = 0;
    for (const e of inRace) {
      const f = owners.get(e.file_id);
      const older = e.file_id === file.id || (f && f.user_id === user.id && replacesBoat(boatOf(f, e), boat));
      if (!older) continue;
      await dropEntry(db, bucket, e, affected);
      if (e.file_id !== file.id) {
        replaced++;
        touchedFiles.push(e.file_id);
      }
    }

    const key = logObjectKey(day.id, race.id, file.id);
    const sha = await sha256Hex(gz);
    await bucket.put(key, gz, { httpMetadata: { contentType: PAYLOAD_TYPE }, customMetadata: { sha, race: race.id, file: file.id } });
    const flags: EntryFlags = {
      gunLat: at.lat,
      gunLon: at.lon,
      ...(h.estimatedEnd ? { estimatedEnd: true as const } : {}),
      ...(boatName ? { boatName } : {}),
      ...(sailed ? { sailed: true as const } : {}),
    };
    await db
      .prepare('INSERT INTO log_entries (race_id, file_id, gun_ms, r2_key, payload_sha, bytes, rate_hz, t0, t1, flags, verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(race.id, file.id, gun, key, sha, gz.length, h.rateHz, h.t0, h.t1, JSON.stringify(flags), 0)
      .run();
    affected.add(race.id);
    await recomputeAll(db, affected);
    await dropEmptyFiles(db, touchedFiles);
    await renameOnUpload(ctx, deps, db, budget, created, day);
    const after = await db.prepare(`SELECT ${RACE_COLS} FROM log_races WHERE id = ?`).bind(race.id).first<RaceRow>();
    return ok({
      dayId: day.id,
      raceId: race.id,
      fileId: file.id,
      day: { name: dayName(day), date: day.day, dateLabel: dayLabel(day.day) },
      race: { label: raceLabel(after ?? race) },
      replaced,
    });
  });
}

const geocodeDeps = (ctx: LogsCtx, deps: LogsDeps, budget: GeocodeBudget): GeocodeDeps => ({
  fetch: deps.fetch,
  now: deps.now,
  sleep: deps.sleep,
  cache: deps.cache ?? null,
  origin: new URL(ctx.request.url).origin,
  budget,
});

/** A day's place name: a quick lookup for a new day, the full one (shore probes, waiting its turn) for a rename. */
const nameOf = async (ctx: LogsCtx, deps: LogsDeps, budget: GeocodeBudget, lat: number, lon: number, rename: boolean): Promise<string> =>
  deps.place ? deps.place(lat, lon, { rename }) : (await placeName(lat, lon, { ...geocodeDeps(ctx, deps, budget), probe: rename })).name;

/** Older days named by their coordinates an upload looks among: every "Near …" place sorts from 'Near ' to 'Near!'. */
const OLD_FALLBACK_SCAN = 50;

/**
 * Days still named by their coordinates (isFallbackPlace: Nominatim was busy or down, or the quick lookup found no
 * settlement) are named again only here, during an upload and after its response (waitUntil): the day it created,
 * then at most one older such day (the day it joined if that is one, else one at random, so none is stuck behind
 * another). Both share the upload's budget (functions/_geocode.ts MAX_UPLOAD_CALLS), and reads never geocode. A
 * rename that finds only coordinates again keeps the old name; one that finds a name sets it only where the place
 * is still that fallback, so a good name is never overwritten.
 */
async function renameOnUpload(ctx: LogsCtx, deps: LogsDeps, db: D1Like, budget: GeocodeBudget, created: DayRow | null, joined: DayRow): Promise<void> {
  const rename = async (day: Pick<DayRow, 'id' | 'lat' | 'lon' | 'place'>): Promise<void> => {
    const name = await nameOf(ctx, deps, budget, day.lat, day.lon, true);
    if (!name || isFallbackPlace(name)) return;
    await db.prepare('UPDATE log_days SET place = ?, updated_at = ? WHERE id = ? AND place = ?').bind(name, (deps.now ?? Date.now)(), day.id, day.place).run();
  };
  const run = (async () => {
    try {
      if (created && isFallbackPlace(created.place)) await rename(created);
      let old: DayRow | undefined = !created && isFallbackPlace(joined.place) ? joined : undefined;
      if (!old) {
        const rows = await all<DayRow>(db, `SELECT ${DAY_COLS} FROM log_days WHERE place >= ? AND place < ? ORDER BY day DESC LIMIT ${OLD_FALLBACK_SCAN}`, 'Near ', 'Near!');
        const left = rows.filter((d) => d.id !== created?.id && isFallbackPlace(d.place));
        old = left[Math.floor(Math.random() * left.length)];
      }
      if (old) await rename(old);
    } catch {
      console.error('[recall logs] rename failed');
    }
  })();
  if (ctx.waitUntil) ctx.waitUntil(run);
  else await run;
}

// ---- POST /api/logs/resolve

/** For each race the browser found ({gunMs, lat, lon}), the day and the start it would join (or that it's new). Never geocodes. */
export async function handleResolve(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, true);
    if (s instanceof Response) return s;
    const { db } = s;
    const body = await readJson(ctx.request);
    const list = body?.races;
    if (!Array.isArray(list) || list.length > MAX_RACES_PER_FILE) return fail(400, 'bad-request', `Send {races:[{gunMs, lat, lon}]}, at most ${MAX_RACES_PER_FILE}.`);
    const races = list.map((r) => r as { gunMs?: unknown; lat?: unknown; lon?: unknown });
    const okRace = (r: (typeof races)[number]): r is { gunMs: number; lat: number; lon: number } =>
      Number.isFinite(r.gunMs) && typeof r.lat === 'number' && typeof r.lon === 'number' && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180;
    if (!races.every(okRace)) return fail(400, 'bad-request', 'Each race needs a gunMs, lat and lon.');
    const daysByDate = new Map<string, DayRow[]>();
    const racesByDay = new Map<string, RaceRow[]>();
    const out: { gunMs: number; date: string; dateLabel: string; day: { id: string; name: string } | null; race: { id: string; label: string; boats: number } | null }[] = [];
    for (const r of races as { gunMs: number; lat: number; lon: number }[]) {
      const date = easternDay(r.gunMs);
      if (!daysByDate.has(date)) daysByDate.set(date, await all<DayRow>(db, `SELECT ${DAY_COLS} FROM log_days WHERE day = ?`, date));
      const day = joinDay(daysByDate.get(date)!, r);
      let race: RaceRow | null = null;
      if (day) {
        if (!racesByDay.has(day.id)) racesByDay.set(day.id, await all<RaceRow>(db, `SELECT ${RACE_COLS} FROM log_races WHERE day_id = ?`, day.id));
        race = joinRace(
          racesByDay.get(day.id)!.map((x) => ({ ...x, gunMs: x.gun_ms })),
          r.gunMs,
          r,
        );
      }
      out.push({ gunMs: r.gunMs, date, dateLabel: dayLabel(date), day: day ? { id: day.id, name: dayName(day) } : null, race: race ? { id: race.id, label: raceLabel(race), boats: 0 } : null });
    }
    const joined = out.flatMap((o) => (o.race ? [o.race.id] : []));
    if (joined.length) {
      const es = await whereIn<EntryRow>(db, ENTRY_COLS, 'log_entries', 'race_id', joined);
      for (const o of out) if (o.race) o.race.boats = es.filter((e) => e.race_id === o.race!.id).length;
    }
    return ok({ races: out });
  });
}

// ---- GET /api/logs/days

export interface DayListItem {
  id: string;
  name: string;
  date: string;
  dateLabel: string;
  starts: number;
  boats: number;
}

/** Recent days, newest first: `q` filters on the place, `before` (a date) pages back. */
export async function handleDays(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, false);
    if (s instanceof Response) return s;
    const { db } = s;
    const qs = new URL(ctx.request.url).searchParams;
    const before = qs.get('before');
    if (before != null && !DAY_RE.test(before)) return fail(400, 'bad-request', 'Bad before (YYYY-MM-DD).');
    const q = (qs.get('q') ?? '').trim().toLowerCase().slice(0, 60);
    const rows = before
      ? await all<DayRow>(db, `SELECT ${DAY_COLS} FROM log_days WHERE day < ? ORDER BY day DESC LIMIT ${DAYS_SCAN}`, before)
      : await all<DayRow>(db, `SELECT ${DAY_COLS} FROM log_days ORDER BY day DESC LIMIT ${DAYS_SCAN}`);
    const hits = rows.filter((d) => !q || dayName(d).toLowerCase().includes(q) || d.place.toLowerCase().includes(q));
    hits.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.created_at - a.created_at));
    let page = hits.slice(0, DAYS_PAGE);
    const lastDate = page.at(-1)?.day;
    if (lastDate) page = hits.filter((d, i) => i < DAYS_PAGE || d.day === lastDate);
    const more = hits.length > page.length || rows.length === DAYS_SCAN;
    const races = await whereIn<RaceRow>(db, RACE_COLS, 'log_races', 'day_id', page.map((d) => d.id));
    const entries = await whereIn<EntryRow>(db, ENTRY_COLS, 'log_entries', 'race_id', races.map((r) => r.id));
    const files = new Map((await whereIn<FileRow>(db, FILE_COLS, 'log_files', 'id', entries.map((e) => e.file_id))).map((f) => [f.id, f]));
    const raceDay = new Map(races.map((r) => [r.id, r.day_id]));
    const days: DayListItem[] = page.map((d) => {
      const sails = new Set<string>();
      const starts = new Set<string>();
      for (const e of entries) {
        const f = files.get(e.file_id);
        if (raceDay.get(e.race_id) !== d.id || !f || f.status !== 'ok') continue;
        starts.add(e.race_id);
        sails.add(boatIdentity(boatOf(f, e)));
      }
      return { id: d.id, name: dayName(d), date: d.day, dateLabel: dayLabel(d.day), starts: starts.size, boats: sails.size };
    });
    return ok({ days: days.filter((d) => d.starts > 0), next: more && lastDate ? lastDate : null });
  });
}

// ---- GET /api/logs/day/<id>

export interface DayBoat {
  fileId: string;
  /** '' when the uploader gave only the boat's name. */
  sail: string;
  /** The boat's name, or null. Label with src/data/logs/boat.ts boatLabel. */
  name: string | null;
  boatClass: string | null;
  /** The uploader's email domain ("gmail.com"). */
  by: string;
  mine: boolean;
  /** Another sailor's log of a boat already listed in this race. */
  second: boolean;
  rateHz: number | null;
  gunMs: number;
  t0: number;
  t1: number;
  estimatedEnd: boolean;
  /** In the start because it sailed it, not one of its starters: its own gun (`gunMs`) or place at it differs. */
  joined: boolean;
  url: string;
}

export interface DayRace {
  id: string;
  gunMs: number;
  label: string;
  fleet: string | null;
  boats: DayBoat[];
}

/** A day, its races by start time, and each race's boats. */
export async function handleDay(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, false);
    if (s instanceof Response) return s;
    const { db, user } = s;
    const id = idParam(ctx);
    if (!ID_RE.test(id)) return fail(404, 'not-found', 'No such day.');
    const day = await db.prepare(`SELECT ${DAY_COLS} FROM log_days WHERE id = ?`).bind(id).first<DayRow>();
    if (!day) return fail(404, 'not-found', 'No such day.');
    const races = (await all<RaceRow>(db, `SELECT ${RACE_COLS} FROM log_races WHERE day_id = ?`, id)).sort((a, b) => a.gun_ms - b.gun_ms);
    const entries = await whereIn<EntryRow>(db, ENTRY_COLS, 'log_entries', 'race_id', races.map((r) => r.id));
    const files = new Map((await whereIn<FileRow>(db, FILE_COLS, 'log_files', 'id', entries.map((e) => e.file_id))).map((f) => [f.id, f]));
    const users = await whereIn<{ id: string; email: string }>(db, 'id, email', 'users', 'id', [...files.values()].map((f) => f.user_id));
    const domains = new Map(users.map((u) => [u.id, emailDomain(u.email)]));
    const out: DayRace[] = [];
    for (const r of races) {
      const listed: DayBoat[] = [];
      const seen: { boat: BoatId; user: string }[] = [];
      const es = entries
        .filter((e) => e.race_id === r.id && files.get(e.file_id)?.status === 'ok')
        .sort((a, b) => files.get(a.file_id)!.uploaded_at - files.get(b.file_id)!.uploaded_at || (a.file_id < b.file_id ? -1 : 1));
      for (const e of es) {
        const f = files.get(e.file_id)!;
        const boat = boatOf(f, e);
        const second = seen.some((x) => x.user !== f.user_id && sameBoat(x.boat, boat));
        seen.push({ boat, user: f.user_id });
        listed.push({
          fileId: f.id,
          sail: f.sail,
          name: boat.name ?? null,
          boatClass: f.boat_class,
          by: domains.get(f.user_id) ?? '',
          mine: f.user_id === user.id,
          second,
          rateHz: e.rate_hz,
          gunMs: e.gun_ms,
          t0: e.t0,
          t1: e.t1,
          estimatedEnd: !!flagsOf(e)?.estimatedEnd,
          joined: !!flagsOf(e)?.sailed,
          url: logDataUrl(r.id, f.id, e.payload_sha),
        });
      }
      if (listed.length) out.push({ id: r.id, gunMs: r.gun_ms, label: raceLabel(r), fleet: r.fleet, boats: listed });
    }
    return ok({ day: { id: day.id, name: dayName(day), date: day.day, dateLabel: dayLabel(day.day) }, races: out });
  });
}

// ---- GET /api/logs/mine

export interface MyFile {
  fileId: string;
  /** '' when the uploader gave only the boat's name. */
  sail: string;
  /** The boat's name, or null. Label with src/data/logs/boat.ts boatLabel. */
  name: string | null;
  boatClass: string | null;
  /** First upload, ms. */
  uploadedAt: number;
  day: { id: string; name: string; date: string; dateLabel: string };
  /** The starts it's in, by gun, each with its day (one log can run past midnight into another day). */
  starts: { id: string; dayId: string; gunMs: number; label: string }[];
}

/** The most logs a sailor's list answers (newest first); `capped` says so when there may be more. */
export const MINE_MAX = 500;

/** The signed-in sailor's own logs, newest upload first; never another sailor's, and no user id or email in the answer. */
export async function handleMine(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, false);
    if (s instanceof Response) return s;
    const { db, user } = s;
    const rows = await all<FileRow>(db, `SELECT ${FILE_COLS} FROM log_files WHERE user_id = ? ORDER BY uploaded_at DESC LIMIT ${MINE_MAX}`, user.id);
    const files = rows.filter((f) => f.user_id === user.id);
    const entries = await whereIn<EntryRow>(db, ENTRY_COLS, 'log_entries', 'file_id', files.map((f) => f.id));
    const races = new Map((await whereIn<RaceRow>(db, RACE_COLS, 'log_races', 'id', entries.map((e) => e.race_id))).map((r) => [r.id, r]));
    const days = new Map((await whereIn<DayRow>(db, DAY_COLS, 'log_days', 'id', [...races.values()].map((r) => r.day_id))).map((d) => [d.id, d]));
    const out: MyFile[] = [];
    for (const f of files) {
      const es = entries.filter((e) => e.file_id === f.id && days.has(races.get(e.race_id)?.day_id ?? '')).sort((a, b) => a.gun_ms - b.gun_ms);
      if (!es.length) continue;
      const day = days.get(f.day_id) ?? days.get(races.get(es[0].race_id)!.day_id)!;
      out.push({
        fileId: f.id,
        sail: f.sail,
        name: boatNameOf(es[es.length - 1]),
        boatClass: f.boat_class,
        uploadedAt: f.uploaded_at,
        day: { id: day.id, name: dayName(day), date: day.day, dateLabel: dayLabel(day.day) },
        starts: es.map((e) => {
          const r = races.get(e.race_id)!;
          return { id: r.id, dayId: r.day_id, gunMs: r.gun_ms, label: raceLabel(r) };
        }),
      });
    }
    out.sort((a, b) => b.uploadedAt - a.uploadedAt || (a.fileId < b.fileId ? -1 : 1));
    return ok({ files: out, capped: rows.length >= MINE_MAX ? MINE_MAX : null });
  });
}

// ---- GET /api/logs/data?race&file&h

/** One boat's payload for one race. `h` is its SHA-256: a stale one (replaced or removed) is 404. Private to the browser, never the edge cache. */
export async function handleData(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, false);
    if (s instanceof Response) return s;
    const { db } = s;
    const bucket = ctx.env.VKX_BUCKET;
    if (!bucket) return noBucket();
    const qs = new URL(ctx.request.url).searchParams;
    const race = qs.get('race') ?? '';
    const fileId = qs.get('file') ?? '';
    const h = qs.get('h') ?? '';
    if (!ID_RE.test(race) || !ID_RE.test(fileId) || !SHA_RE.test(h)) return fail(400, 'bad-request', 'Bad race, file or h.');
    const e = await db.prepare(`SELECT ${ENTRY_COLS} FROM log_entries WHERE race_id = ? AND file_id = ?`).bind(race, fileId).first<EntryRow>();
    const f = e ? await db.prepare(`SELECT ${FILE_COLS} FROM log_files WHERE id = ?`).bind(fileId).first<FileRow>() : null;
    if (!e || !f || f.status !== 'ok' || e.payload_sha !== h) return fail(404, 'not-found', 'That log has been replaced or removed.');
    const obj = await bucket.get(e.r2_key);
    if (!obj) return fail(404, 'not-found', 'That log has been replaced or removed.');
    return new Response(await obj.arrayBuffer(), {
      headers: { 'content-type': PAYLOAD_TYPE, 'cache-control': DATA_CACHE, vary: 'Cookie', etag: `"${h}"`, 'x-content-type-options': 'nosniff' },
    });
  });
}

// ---- DELETE /api/logs/file/<id>

/** The owner removes their log: every race entry, its R2 objects, then emptied races and days. */
export async function handleDeleteFile(ctx: LogsCtx, deps: LogsDeps = {}): Promise<Response> {
  return guarded(async () => {
    const s = await signedIn(ctx, deps, true);
    if (s instanceof Response) return s;
    const { db, user } = s;
    const bucket = ctx.env.VKX_BUCKET;
    if (!bucket) return noBucket();
    const id = idParam(ctx);
    if (!ID_RE.test(id)) return fail(404, 'not-found', 'No such log.');
    const file = await db.prepare(`SELECT ${FILE_COLS} FROM log_files WHERE id = ?`).bind(id).first<FileRow>();
    if (!file) return fail(404, 'not-found', 'No such log.');
    if (file.user_id !== user.id) return fail(403, 'not-yours', 'Only the sailor who uploaded a log can remove it.');
    const affected = new Set<string>();
    const es = await all<EntryRow>(db, `SELECT ${ENTRY_COLS} FROM log_entries WHERE file_id = ?`, id);
    for (const e of es) await dropEntry(db, bucket, e, affected);
    await db.prepare('DELETE FROM log_files WHERE id = ?').bind(id).run();
    await recomputeAll(db, affected);
    return ok({ removed: es.length });
  });
}

export { methodNotAllowed } from './_vkx';
