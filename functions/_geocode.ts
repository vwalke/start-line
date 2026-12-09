/**
 * A boat-log day's place name (functions/_logs.ts calls this when it creates a day, and to rename a day still
 * named by its coordinates; never on resolve, never from the browser):
 *
 *   1. the nearest seed venue within its radius (src/data/logs/venues.ts), as RaceSense names it;
 *   2. else OpenStreetMap's Nominatim reverse geocoder at city level ("Annapolis, MD": the city, town or village,
 *      then the US state's code, or the country outside the US). One small-suburb rule: when that settlement is
 *      only a village or hamlet, one coarser lookup (zoom 8) may name a city within 25 km, and the city wins
 *      (a sailor says "Fort Lauderdale", not the village beside it). A town or city is kept as it is: Annapolis
 *      stays Annapolis;
 *   3. else a suburb-level name from the answer ("Eastport, MD");
 *   4. else, only when asked to probe (`probe`: a rename), points toward shore: rings at 3, 8 and 15 km in 8
 *      directions, stopping at the first ring that names a settlement, which gives "Off Fort Lauderdale, FL".
 *      The best-known settlement of that ring wins, not the nearest: a city over a town over a village, then
 *      Nominatim's importance, then the population (Fort Lauderdale over Dania Beach). A quick lookup (a new
 *      day) stops before this with the fallback, and _logs.ts renames the day in the background;
 *   5. else a named water body ("Atlantic, off Florida"), else the county ("Broward County, FL"). The county
 *      comes after the probes: Florida's coastal counties reach miles offshore, so a race 2 miles off Dania Beach
 *      answers "Broward County" with no city, and the county would hide the Fort Lauderdale a sailor would say;
 *   6. else "Near 38.97° N, 76.48° W" (isFallbackPlace), which _logs.ts tries again later.
 *
 * Nominatim's usage policy (https://operations.osmfoundation.org/policies/nominatim/): an identifying User-Agent,
 * at most one request a second, results cached. Here: Recall's UA plus a contact URL; calls spaced at least
 * GEOCODE_GAP_MS apart in this isolate (a new day's quick lookup skips to the fallback rather than wait; a
 * rename waits its turn); a 3 s timeout each; at most MAX_PROBES probes and PROBE_DEADLINE_MS for one name;
 * names cached per 0.01° cell in this isolate and in the edge cache (fallbacks never are). The pages credit
 * "Place names © OpenStreetMap contributors".
 */
import { UA } from './_lib';
import { latLonText, metresBetween } from '../src/data/logs/geo';
import { venueAt } from '../src/data/logs/venues';

export const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';
export const GEOCODE_UA = `${UA} Recall boat logs (contact: https://walkeforward.com)`;
export const GEOCODE_TIMEOUT_MS = 3_000;
export const GEOCODE_GAP_MS = 1_000;
/** Edge-cache lifetime of a cell's name. */
export const GEOCODE_TTL_S = 30 * 86_400;
/** Probe rings toward shore, km, and the bearings on each. */
export const PROBE_RINGS_KM = [3, 8, 15] as const;
export const PROBE_BEARINGS = [0, 45, 90, 135, 180, 225, 270, 315] as const;
/** Probes and wall-clock one name may spend (a rename runs after the response, in waitUntil's 30 s). */
export const MAX_PROBES = 24;
export const PROBE_DEADLINE_MS = 25_000;
/** How far a coarser answer's city may be from a village and still name it. */
export const NEAR_CITY_M = 25_000;
/** A day named by its coordinates is tried again at most this often (per isolate). */
export const PLACE_RETRY_MS = 10 * 60_000;

export type PlaceSource = 'venue' | 'memo' | 'edge' | 'nominatim' | 'fallback';

export interface GeocodeDeps {
  fetch?: typeof fetch;
  now?: () => number;
  /** caches.default in production; null to skip. */
  cache?: Cache | null;
  /** The site's origin, for the edge cache's keys. */
  origin?: string;
  /** Waits between calls; tests advance a fake clock. */
  sleep?: (ms: number) => Promise<void>;
  /** A rename: wait for a turn rather than skip, and probe toward shore when the point is over the water. */
  probe?: boolean;
}

const memo = new Map<string, string>();
let lastCallAt = -Infinity;
const retried = new Map<string, number>();
let renaming = false;

/** For tests: forget this isolate's names, its last call and its renames. */
export function resetGeocoder(): void {
  memo.clear();
  lastCallAt = -Infinity;
  retried.clear();
  renaming = false;
}

export const cellOf = (lat: number, lon: number): string => `${lat.toFixed(2)},${lon.toFixed(2)}`;

export const fallbackPlace = (lat: number, lon: number): string => `Near ${latLonText(lat, lon)}`;

/** A name that is only the coordinates fallback, to be tried again. */
export const isFallbackPlace = (name: string): boolean => /^Near \d+\.\d+° [NS], \d+\.\d+° [EW]$/.test(name);

/**
 * May this request rename `key` (a day id) now? Yes at most once per PLACE_RETRY_MS per day, and never while
 * another rename runs in this isolate. A yes must be followed by doneRetry().
 */
export function claimRetry(key: string, now: number): boolean {
  if (renaming || now - (retried.get(key) ?? -Infinity) < PLACE_RETRY_MS) return false;
  if (retried.size > 2_000) retried.clear();
  retried.set(key, now);
  renaming = true;
  return true;
}

export function doneRetry(): void {
  renaming = false;
}

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  municipality?: string;
  suburb?: string;
  city_district?: string;
  borough?: string;
  quarter?: string;
  county?: string;
  state?: string;
  country?: string;
  country_code?: string;
  'ISO3166-2-lvl4'?: string;
  ocean?: string;
  sea?: string;
  bay?: string;
  strait?: string;
  water?: string;
  body_of_water?: string;
}

interface NominatimAnswer {
  lat?: string;
  lon?: string;
  name?: string;
  category?: string;
  type?: string;
  addresstype?: string;
  importance?: number;
  address?: NominatimAddress;
  extratags?: { population?: string } | null;
  error?: string;
}

const str = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 60) : null);
const addressOf = (body: unknown): NominatimAddress | null => {
  const a = (body as NominatimAnswer | null)?.address;
  return a && typeof a === 'object' ? a : null;
};
const isUs = (a: NominatimAddress): boolean => a.country_code?.toLowerCase() === 'us';
const stateCode = (a: NominatimAddress): string | null => /^US-([A-Z]{2})$/.exec(a['ISO3166-2-lvl4'] ?? '')?.[1] ?? null;

/** "Annapolis" → "Annapolis, MD" (US state code, else the state; the country outside the US). */
function withRegion(local: string, a: NominatimAddress): string {
  if (isUs(a)) {
    const code = stateCode(a);
    const state = str(a.state);
    return code ? `${local}, ${code}` : state ? `${local}, ${state}` : local;
  }
  const country = str(a.country);
  return country ? `${local}, ${country}` : local;
}

const SETTLEMENT_KEYS = ['city', 'town', 'village', 'hamlet', 'municipality'] as const;
/** City 3, town 2, village 1, hamlet 0: how well known a settlement's kind is. */
const TIER: Record<string, number> = { city: 3, town: 2, municipality: 2, village: 1, hamlet: 0 };

interface Settlement {
  name: string;
  tier: number;
  importance: number;
  population: number;
  a: NominatimAddress;
}

function settlementOf(body: unknown): Settlement | null {
  const a = addressOf(body);
  if (!a) return null;
  const key = SETTLEMENT_KEYS.find((k) => str(a[k]));
  if (!key) return null;
  const b = body as NominatimAnswer;
  const name = str(a[key])!;
  // The answer's own kind when it is the settlement itself (a jsonv2 answer at zoom 10 usually is).
  const kind = b.addresstype && b.addresstype in TIER && str(b.name) === name ? b.addresstype : key;
  const pop = Number.parseInt(String(b.extratags?.population ?? '').replace(/[^0-9]/g, ''), 10);
  return { name, tier: TIER[kind], importance: typeof b.importance === 'number' ? b.importance : 0, population: Number.isFinite(pop) ? pop : 0, a };
}

/** Best-known first: kind, then importance, then population. */
const betterKnown = (x: Settlement, y: Settlement): number => y.tier - x.tier || y.importance - x.importance || y.population - x.population;

/** "Annapolis, MD" from a jsonv2 reverse answer; null when it names no settlement. */
export function placeFromNominatim(body: unknown): string | null {
  const s = settlementOf(body);
  return s ? withRegion(s.name, s.a) : null;
}

/** "Eastport, MD": a suburb-level name, when the answer has one but no settlement. */
function suburbOf(body: unknown): string | null {
  const a = addressOf(body);
  const local = a && [a.suburb, a.city_district, a.borough, a.quarter].map(str).find(Boolean);
  return a && local ? withRegion(local, a) : null;
}

function countyOf(body: unknown): string | null {
  const a = addressOf(body);
  const county = a && str(a.county);
  return a && county ? withRegion(county, a) : null;
}

const WATER_KEYS = ['ocean', 'sea', 'bay', 'strait', 'body_of_water', 'water'] as const;
const WATER_TYPES = new Set(['ocean', 'sea', 'bay', 'strait', 'water', 'coastline']);

/** The water body an answer names, if any. */
function waterOf(body: unknown): string | null {
  const a = addressOf(body);
  const fromAddress = a && WATER_KEYS.map((k) => str(a[k])).find(Boolean);
  if (fromAddress) return fromAddress;
  const b = body as NominatimAnswer | null;
  return b && WATER_TYPES.has(b.type ?? '') && WATER_TYPES.has(b.addresstype ?? b.type ?? '') ? str(b.name) : null;
}

/**
 * "Atlantic Ocean" → "Atlantic, off Florida"; a bay or sound keeps its name with the state's code
 * ("Chesapeake Bay, MD"). The region comes from any answer seen for this name.
 */
function waterName(water: string, regions: NominatimAddress[]): string {
  const r = regions.find((a) => (isUs(a) ? str(a.state) : str(a.country)));
  const open = /\b(ocean|sea|gulf)\b/i.test(water);
  if (!r) return water;
  if (!open) return withRegion(water, r);
  return `${water.replace(/\s+Ocean$/i, '')}, off ${isUs(r) ? str(r.state) : str(r.country)}`;
}

const edgeKey = (origin: string, cell: string): Request => new Request(`${origin}/api/logs/_place?cell=${encodeURIComponent(cell)}`);

const sleepReal = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Wait for this isolate's next free turn (calls at least GEOCODE_GAP_MS apart), and take it. */
async function turn(deps: GeocodeDeps): Promise<void> {
  const now = (deps.now ?? Date.now)();
  const at = Math.max(now, lastCallAt + GEOCODE_GAP_MS);
  lastCallAt = at;
  if (at > now) await (deps.sleep ?? sleepReal)(at - now);
}

/** One reverse lookup: the answer (an "Unable to geocode" answer included), or null when the call failed. */
async function reverse(lat: number, lon: number, zoom: number, deps: GeocodeDeps, extra: Record<string, string> = {}): Promise<NominatimAnswer | null> {
  const qs = new URLSearchParams({ format: 'jsonv2', lat: lat.toFixed(5), lon: lon.toFixed(5), zoom: String(zoom), 'accept-language': 'en', ...extra });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), GEOCODE_TIMEOUT_MS);
  try {
    const res = await (deps.fetch ?? fetch)(`${NOMINATIM_REVERSE}?${qs}`, { headers: { accept: 'application/json', 'user-agent': GEOCODE_UA }, signal: ctl.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    return body && typeof body === 'object' ? (body as NominatimAnswer) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The point `km` from (lat, lon) on `bearing` degrees. */
export function offsetPoint(lat: number, lon: number, km: number, bearing: number): { lat: number; lon: number } {
  const b = (bearing * Math.PI) / 180;
  return { lat: lat + (km * Math.cos(b)) / 111.32, lon: lon + (km * Math.sin(b)) / (111.32 * Math.cos((lat * Math.PI) / 180)) };
}

/** A village or hamlet: one coarser lookup, and a city within NEAR_CITY_M names it instead. */
async function nearCity(lat: number, lon: number, s: Settlement, deps: GeocodeDeps): Promise<string | null> {
  if (s.tier > 1) return null;
  await turn(deps);
  const big = await reverse(lat, lon, 8, deps);
  const a = addressOf(big);
  const city = a && (str(a.city) ?? (big!.addresstype === 'city' ? str(big!.name) : null));
  if (!city || city === s.name) return null;
  const bLat = Number(big!.lat);
  const bLon = Number(big!.lon);
  if (big!.lat != null && big!.lon != null && Number.isFinite(bLat) && Number.isFinite(bLon) && metresBetween(lat, lon, bLat, bLon) > NEAR_CITY_M) return null;
  return withRegion(city, a);
}

/** The best-known settlement in the first probe ring that names one; every answer seen goes into `seen`. */
async function probeShore(lat: number, lon: number, deps: GeocodeDeps, seen: NominatimAnswer[]): Promise<Settlement | null> {
  const clock = deps.now ?? Date.now;
  const until = clock() + PROBE_DEADLINE_MS;
  let left = MAX_PROBES;
  for (const km of PROBE_RINGS_KM) {
    const found: Settlement[] = [];
    for (const bearing of PROBE_BEARINGS) {
      if (left <= 0 || clock() >= until) break;
      left--;
      const p = offsetPoint(lat, lon, km, bearing);
      await turn(deps);
      const ans = await reverse(p.lat, p.lon, 10, deps, { extratags: '1' });
      if (!ans) continue;
      seen.push(ans);
      const s = settlementOf(ans);
      if (s) found.push(s);
    }
    if (found.length) return found.sort(betterKnown)[0];
  }
  return null;
}

/** The place name for a day at (lat, lon), and where it came from. */
export async function placeName(lat: number, lon: number, deps: GeocodeDeps = {}): Promise<{ name: string; source: PlaceSource }> {
  const venue = venueAt(lat, lon);
  if (venue) return { name: venue.name, source: 'venue' };
  const cell = cellOf(lat, lon);
  const hit = memo.get(cell);
  if (hit) return { name: hit, source: 'memo' };
  const origin = deps.origin ?? 'https://recall.walkeforward.com';
  if (deps.cache) {
    try {
      const res = await deps.cache.match(edgeKey(origin, cell));
      const name = res ? (await res.text()).trim() : '';
      if (name) {
        memo.set(cell, name);
        return { name, source: 'edge' };
      }
    } catch {
      /* best effort */
    }
  }
  const fallback = { name: fallbackPlace(lat, lon), source: 'fallback' as const };
  if (deps.probe) await turn(deps);
  else {
    const now = (deps.now ?? Date.now)();
    if (now - lastCallAt < GEOCODE_GAP_MS) return fallback;
    lastCallAt = now;
  }
  const first = await reverse(lat, lon, 10, deps);
  if (!first) return fallback;

  let name: string | null = null;
  const s = settlementOf(first);
  if (s) name = (await nearCity(lat, lon, s, deps)) ?? withRegion(s.name, s.a);
  else name = suburbOf(first);
  if (!name && deps.probe) {
    const seen: NominatimAnswer[] = [first];
    const shore = await probeShore(lat, lon, deps, seen);
    if (shore) name = `Off ${withRegion(shore.name, shore.a)}`;
    else {
      const water = seen.map(waterOf).find(Boolean);
      const regions = seen.map(addressOf).filter((a): a is NominatimAddress => !!a);
      name = water ? waterName(water, regions) : countyOf(first);
    }
  }
  if (!name) return fallback;
  if (memo.size > 2_000) memo.clear();
  memo.set(cell, name);
  if (deps.cache) {
    await deps.cache
      .put(edgeKey(origin, cell), new Response(name, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${GEOCODE_TTL_S}` } }))
      .catch(() => undefined);
  }
  return { name, source: 'nominatim' };
}
