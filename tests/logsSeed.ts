/**
 * DEV ONLY: a demo boat-log day for `npm run dev:vkx -- --seed-logs` (scripts/vkx-dev.mjs). Never loaded by the
 * site, the functions or the tests' assertions.
 *
 * Synthetic, from the trimmed fixture tests/fixtures/vkx/ro-trim.vkx (or the full sample when present): its two
 * 7-minute pieces around a gun are joined into one 14-minute track, moved from Cascais to Annapolis, turned and
 * spread a little per boat, and retimed onto three starts (1:05, 1:55 and 2:45 PM Eastern) on the most recent
 * Sunday before `now`. Five boats (sail numbers, two with made-up boat names, one by its name alone), uploaded through
 * the real handler by five made-up sailors (the dev user owns USA 833), so the pages show what real uploads would.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseVkx, type VkxLog } from '../src/data/vkx/parse';
import { detectRaces, RACE_END, RACE_START } from '../src/data/logs/detect';
import { logPayloadFor } from '../src/data/logs/payload';
import { easternDay, easternDayStart } from '../src/data/logs/time';
import { createSession, ensureUser, type D1Like } from '../functions/_authDb';
import { randomToken, tokenHash, SESSION_COOKIE } from '../functions/_paywall';
import { handleUpload, type LogsDeps, type LogsEnv } from '../functions/_logs';

const FULL_SAMPLE = process.env.VKX_SAMPLE ?? '/workspace/recall-vkx-run/inputs/ro-usa833-2026-09-11.vkx';
const TRIM = fileURLToPath(new URL('./fixtures/vkx/ro-trim.vkx', import.meta.url));
/** ro-trim's Cascais start-line area, and where the demo day sails (off Annapolis). */
const FROM = { lat: 38.6479, lon: -9.4372 };
const TO = { lat: 38.9585, lon: -76.4407 };
/** Guns in ro-trim's two pieces. */
const GUN_A = Date.parse('2026-09-11T12:05:00Z');
const GUN_B = Date.parse('2026-09-11T13:55:00Z');

/** A signed-in session for `email`: the Cookie header value. */
export async function devSession(db: D1Like, email: string, now: number): Promise<string> {
  const user = await ensureUser(db, email, now);
  const token = randomToken();
  await createSession(db, { tokenHash: await tokenHash('session', token), userId: user.id, now, userAgent: 'recall dev mock', method: 'email' });
  return `${SESSION_COOKIE}=${token}`;
}

/** The last Sunday strictly before `now`'s Eastern date, 'YYYY-MM-DD'. */
export function lastSunday(now: number): string {
  let t = easternDayStart(easternDay(now)) - 12 * 3_600_000;
  for (let i = 0; i < 7; i++, t -= 86_400_000) {
    const d = easternDay(t);
    if (new Date(`${d}T12:00:00Z`).getUTCDay() === 0) return d;
  }
  return easternDay(t);
}

interface Piece {
  t: number[];
  lat: number[];
  lon: number[];
  sog: number[];
  cog: number[];
  hdg: number[];
  heel: number[];
  pitch: number[];
}

function pieceOf(log: VkxLog, from: number, to: number): Piece {
  const p = log.pos;
  const out: Piece = { t: [], lat: [], lon: [], sog: [], cog: [], hdg: [], heel: [], pitch: [] };
  for (let i = 0; i < p.n; i++) {
    if (p.t[i] < from || p.t[i] > to) continue;
    out.t.push(p.t[i]);
    out.lat.push(p.lat[i]);
    out.lon.push(p.lon[i]);
    out.sog.push(p.sog[i]);
    out.cog.push(p.cog[i]);
    out.hdg.push(p.heading[i]);
    out.heel.push(p.heel[i]);
    out.pitch.push(p.pitch[i]);
  }
  return out;
}

/**
 * One boat's 14-minute track: piece A (4 min before its gun to 3 min after), then piece B from its gun on, moved
 * so it carries on from where A ends; turned by `turnDeg` about the gun position and moved to Annapolis + `offset`.
 */
function demoLog(src: VkxLog, gunMs: number, o: { turnDeg: number; offsetM: [number, number]; timeShiftS: number }): VkxLog {
  const a = pieceOf(src, GUN_A - 4 * 60_000, GUN_A + 3 * 60_000);
  const b = pieceOf(src, GUN_B, GUN_B + 3 * 60_000);
  const dt = b.t[0] - a.t[a.t.length - 1];
  const dLat = a.lat[a.lat.length - 1] - b.lat[0];
  const dLon = a.lon[a.lon.length - 1] - b.lon[0];
  const t = [...a.t, ...b.t.slice(1).map((x) => x - dt)];
  const lat = [...a.lat, ...b.lat.slice(1).map((x) => x + dLat)];
  const lon = [...a.lon, ...b.lon.slice(1).map((x) => x + dLon)];
  const cat = (k: keyof Piece) => [...a[k], ...b[k].slice(1)];
  const n = t.length;
  const cos = Math.cos((o.turnDeg * Math.PI) / 180);
  const sin = Math.sin((o.turnDeg * Math.PI) / 180);
  const kLon = Math.cos((FROM.lat * Math.PI) / 180);
  const kTo = Math.cos((TO.lat * Math.PI) / 180);
  const pos = {
    n,
    t: new Float64Array(n),
    lat: new Float64Array(n),
    lon: new Float64Array(n),
    latE7: new Int32Array(n),
    lonE7: new Int32Array(n),
    sog: Float32Array.from(cat('sog')),
    cog: Float32Array.from(cat('cog').map((c) => (c + o.turnDeg + 360) % 360)),
    heading: Float32Array.from(cat('hdg').map((c) => (Number.isFinite(c) ? (c + o.turnDeg + 360) % 360 : c))),
    heel: Float32Array.from(cat('heel')),
    pitch: Float32Array.from(cat('pitch')),
  };
  const shift = gunMs - GUN_A + o.timeShiftS * 1000;
  for (let i = 0; i < n; i++) {
    // Metres east / north of ro-trim's line, turned, then placed off Annapolis.
    const x = (lon[i] - FROM.lon) * 111_320 * kLon;
    const y = (lat[i] - FROM.lat) * 111_320;
    const xr = x * cos + y * sin + o.offsetM[0];
    const yr = -x * sin + y * cos + o.offsetM[1];
    pos.t[i] = t[i] + shift;
    pos.latE7[i] = Math.round((TO.lat + yr / 111_320) * 1e7);
    pos.lonE7[i] = Math.round((TO.lon + xr / (111_320 * kTo)) * 1e7);
    pos.lat[i] = pos.latE7[i] / 1e7;
    pos.lon[i] = pos.lonE7[i] / 1e7;
  }
  const gun = gunMs + o.timeShiftS * 1000;
  return {
    ...src,
    pos,
    timers: [
      { t: gun, type: RACE_START, name: 'RACE_START', value: 0 },
      { t: gun + 10 * 60_000, type: RACE_END, name: 'RACE_END', value: 0 },
    ] as VkxLog['timers'],
    pings: [],
    declination: [],
  };
}

const BOATS = [
  { sail: 'USA 833', name: null, email: null, turnDeg: 0, offsetM: [0, 0] as [number, number], timeShiftS: 0 },
  { sail: 'USA 101', name: 'Second Wind', email: 'crew@annapolisyc.org', turnDeg: 8, offsetM: [-140, 30] as [number, number], timeShiftS: 2 },
  { sail: 'USA 42', name: null, email: 'skipper@outlook.com', turnDeg: -6, offsetM: [120, -20] as [number, number], timeShiftS: -1 },
  { sail: 'USA 1290', name: 'Kestrel', email: 'j70sailor@yahoo.com', turnDeg: 14, offsetM: [-260, 60] as [number, number], timeShiftS: 3 },
  { sail: '', name: 'Wild Goose', email: 'helm@severnsailing.org', turnDeg: -12, offsetM: [240, -50] as [number, number], timeShiftS: 1 },
];

/** Seed the demo day; the dev user owns USA 833. Returns the day's date. */
export async function seedLogs(o: { db: D1Like; env: LogsEnv; deps: LogsDeps; devEmail: string; now: number; origin: string }): Promise<string> {
  const file = existsSync(FULL_SAMPLE) ? FULL_SAMPLE : TRIM;
  const buf = readFileSync(file);
  const src = parseVkx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  const day = lastSunday(o.now);
  const noon = easternDayStart(day) + 12 * 3_600_000;
  // 1:05, 1:55 and 2:45 PM Eastern, with 5, 4 and 3 boats.
  const starts = [
    { gun: noon + 65 * 60_000, boats: 5 },
    { gun: noon + 115 * 60_000, boats: 4 },
    { gun: noon + 165 * 60_000, boats: 3 },
  ];
  const cookies = new Map<string, string>();
  const keyOf = (b: (typeof BOATS)[number]): string => b.sail || b.name || '';
  for (const b of BOATS) cookies.set(keyOf(b), await devSession(o.db, b.email ?? o.devEmail, o.now - 3_600_000));
  let k = 0;
  for (const [si, s] of starts.entries()) {
    for (const b of BOATS.slice(0, s.boats)) {
      const log = demoLog(src, s.gun, { ...b, turnDeg: b.turnDeg + si * 20 });
      const race = detectRaces(log).races[0];
      const sha = createHash('sha256').update(`recall-dev-seed:${day}:${si}:${keyOf(b)}`).digest('hex');
      const p = await logPayloadFor(log, race, { sail: b.sail, name: b.name, boatClass: 'J/70' }, { sha256: sha, bytes: 1_000_000 });
      if (!p) continue;
      const request = new Request(`${o.origin}/api/logs/upload`, {
        method: 'POST',
        body: new Uint8Array(p.bytes),
        headers: { 'content-type': 'application/octet-stream', cookie: cookies.get(keyOf(b))!, origin: o.origin },
      });
      const res = await handleUpload({ request, env: o.env }, { ...o.deps, now: () => o.now - 3_000_000 + k++ * 1_000, dailyLimit: null });
      if (!res.ok) throw new Error(`dev seed: ${keyOf(b)} start ${si + 1}: ${res.status} ${await res.text()}`);
    }
  }
  return day;
}
