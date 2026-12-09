/**
 * A new boat-log day's place name (functions/_logs.ts calls this only when it creates a day; never on
 * resolve or a list, never from the browser):
 *
 *   1. the nearest seed venue within its radius (src/data/logs/venues.ts), as RaceSense names it;
 *   2. else OpenStreetMap's Nominatim reverse geocoder at city level ("Annapolis, MD": the city, town
 *      or village, then the US state's code, or the country outside the US);
 *   3. else "Near 38.97° N, 76.48° W".
 *
 * Nominatim's usage policy (https://operations.osmfoundation.org/policies/nominatim/): an identifying
 * User-Agent, at most one request a second, results cached. Here: Recall's UA plus a contact URL; a
 * per-isolate throttle that skips to the fallback, rather than waiting, when a call went out under a
 * second ago; a 3 s timeout; results cached per 0.01° cell in this isolate and in the edge cache. The
 * pages credit "Place names © OpenStreetMap contributors".
 */
import { UA } from './_lib';
import { latLonText } from '../src/data/logs/geo';
import { venueAt } from '../src/data/logs/venues';

export const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';
export const GEOCODE_UA = `${UA} Recall boat logs (contact: https://walkeforward.com)`;
export const GEOCODE_TIMEOUT_MS = 3_000;
export const GEOCODE_GAP_MS = 1_000;
/** Edge-cache lifetime of a cell's name. */
export const GEOCODE_TTL_S = 30 * 86_400;

export type PlaceSource = 'venue' | 'memo' | 'edge' | 'nominatim' | 'fallback';

export interface GeocodeDeps {
  fetch?: typeof fetch;
  now?: () => number;
  /** caches.default in production; null to skip. */
  cache?: Cache | null;
  /** The site's origin, for the edge cache's keys. */
  origin?: string;
}

const memo = new Map<string, string>();
let lastCallAt = -Infinity;

/** For tests: forget this isolate's names and its last call. */
export function resetGeocoder(): void {
  memo.clear();
  lastCallAt = -Infinity;
}

export const cellOf = (lat: number, lon: number): string => `${lat.toFixed(2)},${lon.toFixed(2)}`;

export const fallbackPlace = (lat: number, lon: number): string => `Near ${latLonText(lat, lon)}`;

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  municipality?: string;
  state?: string;
  country?: string;
  country_code?: string;
  'ISO3166-2-lvl4'?: string;
}

/** "Annapolis, MD" from a jsonv2 reverse answer; null when it names no settlement. */
export function placeFromNominatim(body: unknown): string | null {
  const a = (body as { address?: NominatimAddress } | null)?.address;
  if (!a || typeof a !== 'object') return null;
  const local = [a.city, a.town, a.village, a.hamlet, a.municipality].find((x) => typeof x === 'string' && x.trim());
  if (!local) return null;
  const clean = (s: string): string => s.trim().slice(0, 60);
  if (a.country_code?.toLowerCase() === 'us') {
    const code = /^US-([A-Z]{2})$/.exec(a['ISO3166-2-lvl4'] ?? '')?.[1];
    return code ? `${clean(local)}, ${code}` : a.state ? `${clean(local)}, ${clean(a.state)}` : clean(local);
  }
  return a.country ? `${clean(local)}, ${clean(a.country)}` : clean(local);
}

const edgeKey = (origin: string, cell: string): Request => new Request(`${origin}/api/logs/_place?cell=${encodeURIComponent(cell)}`);

/** The place name for a new day at (lat, lon), and where it came from. */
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
  const now = (deps.now ?? Date.now)();
  if (now - lastCallAt < GEOCODE_GAP_MS) return { name: fallbackPlace(lat, lon), source: 'fallback' };
  lastCallAt = now;
  const qs = new URLSearchParams({ format: 'jsonv2', lat: lat.toFixed(5), lon: lon.toFixed(5), zoom: '10', 'accept-language': 'en' });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), GEOCODE_TIMEOUT_MS);
  let name: string | null = null;
  try {
    const res = await (deps.fetch ?? fetch)(`${NOMINATIM_REVERSE}?${qs}`, { headers: { accept: 'application/json', 'user-agent': GEOCODE_UA }, signal: ctl.signal });
    if (res.ok) name = placeFromNominatim(await res.json());
  } catch {
    name = null;
  } finally {
    clearTimeout(timer);
  }
  if (!name) return { name: fallbackPlace(lat, lon), source: 'fallback' };
  if (memo.size > 2_000) memo.clear();
  memo.set(cell, name);
  if (deps.cache) {
    await deps.cache
      .put(edgeKey(origin, cell), new Response(name, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${GEOCODE_TTL_S}` } }))
      .catch(() => undefined);
  }
  return { name, source: 'nominatim' };
}
