/**
 * A boat-log day's place name (functions/_logs.ts calls this only while a sailor uploads: for the day being created,
 * and for at most one older day still named by its coordinates; never on a read, never from the browser):
 *
 *   1. the nearest seed venue within its radius (src/data/logs/venues.ts), as RaceSense names it;
 *   2. else OpenStreetMap's Nominatim reverse geocoder at city level ("Annapolis, MD": the city, town or village,
 *      then the US state's code, or the country outside the US). One small-suburb rule: when that settlement is
 *      only a village or hamlet, one coarser lookup (zoom 8) may name a city within 25 km, and the city wins
 *      (a sailor says "Fort Lauderdale", not the village beside it). A town or city is kept as it is: Annapolis
 *      stays Annapolis;
 *   3. else a suburb-level name from the answer ("Eastport, MD");
 *   4. else, only when asked to probe (`probe`: a rename), one ring of points 5 km out in 8 directions. The
 *      best-known settlement of the ring wins, not the nearest: a city over a town over a village, then
 *      Nominatim's importance, then the population (Fort Lauderdale over Dania Beach). It reads "Off Fort
 *      Lauderdale, FL" only when the point itself is over water (overWater: the answer there names a water body,
 *      has no address, or a street-level lookup there finds no land address), else plainly "Fort Lauderdale, FL".
 *      A quick lookup (a new day) stops before this with the fallback, and _logs.ts renames the day after the
 *      response;
 *   5. else a named water body ("Atlantic, off Florida"), else the county ("Broward County, FL"). The county
 *      comes after the probes: Florida's coastal counties reach miles offshore, so a race 2 miles off Dania Beach
 *      answers "Broward County" with no city, and the county would hide the Fort Lauderdale a sailor would say;
 *   6. else "Near 38.97° N, 76.48° W" (isFallbackPlace), which a later upload may try again.
 *
 * Nominatim's usage policy (https://operations.osmfoundation.org/policies/nominatim/): an identifying User-Agent,
 * at most one request a second, results cached. Here: Recall's UA plus a contact URL; calls spaced at least
 * GEOCODE_GAP_MS apart in this isolate (a new day's quick lookup skips to the fallback rather than wait; a
 * rename waits its turn); names cached per 0.01° cell in this isolate and in the edge cache (fallbacks never are).
 * One upload shares one GeocodeBudget across everything it names: at most MAX_UPLOAD_CALLS calls and BUDGET_MS of
 * wall-clock (waits included, well inside waitUntil's 30 s), each fetch aborted when the budget runs out, and a
 * repeated query answered from the budget's own answers. The spacing is per isolate only: the edge cache is per
 * data center and has no atomic lock, so it can't coordinate isolates. Uploads are rare (30 races per sailor per
 * day at most), reads never geocode, and the cap bounds what any one upload can send. The pages credit "Place
 * names © OpenStreetMap contributors".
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
/** The probe ring toward shore, km, and the bearings on it. */
export const PROBE_RING_KM = 5;
export const PROBE_BEARINGS = [0, 45, 90, 135, 180, 225, 270, 315] as const;
/** Nominatim calls and wall-clock one upload may spend on place names, all told (a rename runs in waitUntil's 30 s). */
export const MAX_UPLOAD_CALLS = 10;
export const BUDGET_MS = 20_000;
/** A call isn't started with less of the budget left than this. */
const MIN_CALL_MS = 500;
/** How far a coarser answer's city may be from a village and still name it. */
export const NEAR_CITY_M = 25_000;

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
  /** A rename: wait for a turn rather than skip, and probe toward shore when the point names no settlement. */
  probe?: boolean;
  /** The upload's shared budget; a fresh one (newBudget) for this name when absent. */
  budget?: GeocodeBudget;
}

/** What one upload may still spend on Nominatim (newBudget), shared by every placeName call it makes. */
export interface GeocodeBudget {
  /** Calls left. */
  left: number;
  /** Wall-clock deadline, ms (deps.now's clock). */
  until: number;
  /** Answers already fetched for this upload, by query: the rename after a quick lookup doesn't ask again. */
  answers: Map<string, NominatimAnswer>;
}

export const newBudget = (now: number): GeocodeBudget => ({ left: MAX_UPLOAD_CALLS, until: now + BUDGET_MS, answers: new Map() });

const memo = new Map<string, string>();
let lastCallAt = -Infinity;

/** For tests: forget this isolate's names and its last call. */
export function resetGeocoder(): void {
  memo.clear();
  lastCallAt = -Infinity;
}

export const cellOf = (lat: number, lon: number): string => `${lat.toFixed(2)},${lon.toFixed(2)}`;

export const fallbackPlace = (lat: number, lon: number): string => `Near ${latLonText(lat, lon)}`;

/** A name that is only the coordinates fallback, to be tried again. */
export const isFallbackPlace = (name: string): boolean => /^Near \d+\.\d+° [NS], \d+\.\d+° [EW]$/.test(name);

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
  road?: string;
  house_number?: string;
  neighbourhood?: string;
  residential?: string;
  isolated_dwelling?: string;
  farm?: string;
  industrial?: string;
  commercial?: string;
}

export interface NominatimAnswer {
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

const spent = (b: GeocodeBudget, now: number): boolean => b.left <= 0 || b.until - now < MIN_CALL_MS;

/**
 * One reverse lookup: the answer (an "Unable to geocode" answer included), or null when the call failed or wasn't
 * made. It takes this isolate's next turn (calls at least GEOCODE_GAP_MS apart), waiting for it when `wait`, else
 * skipping when the last call was under GEOCODE_GAP_MS ago; and one of the budget's calls, aborted when the budget's
 * time runs out (or after GEOCODE_TIMEOUT_MS).
 */
async function reverse(lat: number, lon: number, zoom: number, deps: GeocodeDeps, budget: GeocodeBudget, wait: boolean, extra: Record<string, string> = {}): Promise<NominatimAnswer | null> {
  const qs = new URLSearchParams({ format: 'jsonv2', lat: lat.toFixed(5), lon: lon.toFixed(5), zoom: String(zoom), 'accept-language': 'en', ...extra });
  const key = qs.toString();
  const known = budget.answers.get(key);
  if (known) return known;
  const clock = deps.now ?? Date.now;
  const now = clock();
  const at = Math.max(now, lastCallAt + GEOCODE_GAP_MS);
  if ((at > now && !wait) || spent(budget, at)) return null;
  lastCallAt = at;
  budget.left--;
  if (at > now) await (deps.sleep ?? sleepReal)(at - now);
  const ms = Math.min(GEOCODE_TIMEOUT_MS, budget.until - clock());
  if (ms <= 0) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await (deps.fetch ?? fetch)(`${NOMINATIM_REVERSE}?${key}`, { headers: { accept: 'application/json', 'user-agent': GEOCODE_UA }, signal: ctl.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    if (!body || typeof body !== 'object') return null;
    budget.answers.set(key, body as NominatimAnswer);
    return body as NominatimAnswer;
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
async function nearCity(lat: number, lon: number, s: Settlement, deps: GeocodeDeps, budget: GeocodeBudget): Promise<string | null> {
  if (s.tier > 1) return null;
  const big = await reverse(lat, lon, 8, deps, budget, true);
  const a = addressOf(big);
  const city = a && (str(a.city) ?? (big!.addresstype === 'city' ? str(big!.name) : null));
  if (!city || city === s.name) return null;
  const bLat = Number(big!.lat);
  const bLon = Number(big!.lon);
  if (big!.lat != null && big!.lon != null && Number.isFinite(bLat) && Number.isFinite(bLon) && metresBetween(lat, lon, bLat, bLon) > NEAR_CITY_M) return null;
  return withRegion(city, a);
}

/** Address parts only land has: a street, a house, a neighborhood, a farm, a settlement. */
const LAND_KEYS = ['road', 'house_number', 'neighbourhood', 'residential', 'isolated_dwelling', 'farm', 'industrial', 'commercial', 'suburb', 'city_district', 'quarter', ...SETTLEMENT_KEYS] as const;
const WATER_FEATURES = new Set(['water', 'bay', 'coastline', 'strait', 'ocean', 'sea']);

/** Over water by this answer alone (no address, a water body, natural=water/bay/coastline); false when it can't tell. */
function waterAnswer(b: NominatimAnswer): boolean {
  if (b.error || !addressOf(b) || waterOf(b)) return true;
  return (b.category === 'natural' || b.category === 'waterway') && (WATER_FEATURES.has(b.type ?? '') || WATER_FEATURES.has(b.addresstype ?? ''));
}

/**
 * Is the point itself over water? Its city-level answer may say so; when it can't (a county and no more, as for a
 * point in a county's waters or out in the country), one street-level lookup there: no land address means water.
 * Unknown (that lookup failed or the budget ran out) counts as land, so "Off" is never a guess.
 */
async function overWater(lat: number, lon: number, first: NominatimAnswer, deps: GeocodeDeps, budget: GeocodeBudget): Promise<boolean> {
  if (waterAnswer(first)) return true;
  const near = await reverse(lat, lon, 18, deps, budget, true);
  if (!near) return false;
  if (waterAnswer(near)) return true;
  const a = addressOf(near)!;
  return !LAND_KEYS.some((k) => str(a[k]));
}

/** The best-known settlement on the probe ring, from every probe the budget allows (each answer goes into `seen`). */
async function probeShore(lat: number, lon: number, deps: GeocodeDeps, budget: GeocodeBudget, seen: NominatimAnswer[]): Promise<Settlement | null> {
  const clock = deps.now ?? Date.now;
  const found: Settlement[] = [];
  for (const bearing of PROBE_BEARINGS) {
    if (spent(budget, clock())) break;
    const p = offsetPoint(lat, lon, PROBE_RING_KM, bearing);
    const ans = await reverse(p.lat, p.lon, 10, deps, budget, true, { extratags: '1' });
    if (!ans) continue;
    seen.push(ans);
    const s = settlementOf(ans);
    if (s) found.push(s);
  }
  return found.sort(betterKnown)[0] ?? null;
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
  const budget = deps.budget ?? newBudget((deps.now ?? Date.now)());
  const first = await reverse(lat, lon, 10, deps, budget, !!deps.probe);
  if (!first) return fallback;

  let name: string | null = null;
  const s = settlementOf(first);
  if (s) name = (await nearCity(lat, lon, s, deps, budget)) ?? withRegion(s.name, s.a);
  else name = suburbOf(first);
  if (!name && deps.probe) {
    const offshore = await overWater(lat, lon, first, deps, budget);
    const seen: NominatimAnswer[] = [first];
    const shore = await probeShore(lat, lon, deps, budget, seen);
    if (shore) name = `${offshore ? 'Off ' : ''}${withRegion(shore.name, shore.a)}`;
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
