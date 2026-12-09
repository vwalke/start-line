/**
 * Place names past the plain city lookup (functions/_geocode.ts): points off the shore, water bodies, a village
 * beside a city, and the retry bookkeeping. Nominatim is always mocked (tests/nominatimFixture.ts or inline).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { claimRetry, doneRetry, fallbackPlace, GEOCODE_GAP_MS, isFallbackPlace, PLACE_RETRY_MS, PROBE_BEARINGS, PROBE_RINGS_KM, placeFromNominatim, placeName, resetGeocoder } from '../functions/_geocode';
import { venueAt } from '../src/data/logs/venues';
import { ATLANTIC, DANIA_BEACH, FORT_LAUDERDALE, HOLLYWOOD, OFFSHORE, fixtureAnswer, fixtureNominatim } from './nominatimFixture';

const FL = { state: 'Florida', 'ISO3166-2-lvl4': 'US-FL', country: 'United States', country_code: 'us' };
const MD = { state: 'Maryland', 'ISO3166-2-lvl4': 'US-MD', country: 'United States', country_code: 'us' };
const NOTHING = { error: 'Unable to geocode' };

/** A fake clock that the geocoder's waits advance; `at` holds the time of each call. */
function clock(t0 = 1_000_000) {
  let t = t0;
  const at: number[] = [];
  return { now: () => t, sleep: async (ms: number) => void (t += ms), at };
}
type Clock = ReturnType<typeof clock>;

/** A fetch answering by (lat, lon, zoom), recording each URL and its time. */
function byPoint(answer: (lat: number, lon: number, zoom: number) => unknown, c: Clock) {
  const urls: URL[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    urls.push(u);
    c.at.push(c.now());
    const n = (k: string): number => Number(u.searchParams.get(k));
    return new Response(JSON.stringify(answer(n('lat'), n('lon'), n('zoom'))), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { f, urls };
}

const deps = (c: Clock, f: typeof fetch, probe = true) => ({ fetch: f, now: c.now, sleep: c.sleep, probe });

beforeEach(() => resetGeocoder());

describe('offshore', () => {
  it('no settlement at the point, then the probes toward shore find Dania Beach, Hollywood and Fort Lauderdale: "Off Fort Lauderdale, FL"', async () => {
    const c = clock();
    const { f, urls } = byPoint(fixtureAnswer, c);
    const got = await placeName(OFFSHORE.lat, OFFSHORE.lon, deps(c, f));
    expect(got).toEqual({ name: 'Off Fort Lauderdale, FL', source: 'nominatim' });
    // The point (Broward County's waters: county and state, no city), then the 3 km ring, which found settlements.
    expect(urls).toHaveLength(1 + PROBE_BEARINGS.length);
    const ring = urls.slice(1).map((u) => fixtureAnswer(Number(u.searchParams.get('lat')), Number(u.searchParams.get('lon')), 10));
    // The nearest settlement (due west) is Dania Beach; Hollywood is in the ring too; Fort Lauderdale is named.
    expect(ring[PROBE_BEARINGS.indexOf(270)]).toBe(DANIA_BEACH);
    expect(ring).toContain(HOLLYWOOD);
    expect(ring).toContain(FORT_LAUDERDALE);
    expect(urls.slice(1).every((u) => u.searchParams.get('extratags') === '1' && u.searchParams.get('zoom') === '10')).toBe(true);
    // At most one request a second.
    for (let i = 1; i < c.at.length; i++) expect(c.at[i] - c.at[i - 1]).toBeGreaterThanOrEqual(GEOCODE_GAP_MS);
    console.log(`[offshore example] ${OFFSHORE.lat}° N, ${-OFFSHORE.lon}° W reads "${got.name}" (${urls.length} mocked Nominatim calls)`);
  });

  it('a quick lookup (a new day) does not probe: the coordinates, to be renamed later', async () => {
    const calls: string[] = [];
    const got = await placeName(OFFSHORE.lat, OFFSHORE.lon, { fetch: fixtureNominatim(calls), now: () => 0 });
    expect(got).toEqual({ name: 'Near 26.07° N, 80.10° W', source: 'fallback' });
    expect(isFallbackPlace(got.name)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('a city beats a nearer, more important town', async () => {
    const c = clock();
    const town = { name: 'Lauderdale-by-the-Sea', addresstype: 'town', importance: 0.9, address: { town: 'Lauderdale-by-the-Sea', ...FL } };
    const { f } = byPoint((lat, lon) => (lat === OFFSHORE.lat && lon === OFFSHORE.lon ? NOTHING : lat > OFFSHORE.lat + 0.001 ? town : lon < OFFSHORE.lon - 0.02 ? FORT_LAUDERDALE : NOTHING), c);
    expect((await placeName(OFFSHORE.lat, OFFSHORE.lon, deps(c, f))).name).toBe('Off Fort Lauderdale, FL');
  });

  it('goes out ring by ring, stopping at the first that names a settlement', async () => {
    const c = clock();
    // Land only 10+ km west: the 3 km ring finds nothing, the 8 km ring nothing, the 15 km ring Hollywood.
    const { f, urls } = byPoint((_lat, lon) => (lon < OFFSHORE.lon - 0.1 ? HOLLYWOOD : NOTHING), c);
    expect((await placeName(OFFSHORE.lat, OFFSHORE.lon, deps(c, f))).name).toBe('Off Hollywood, FL');
    expect(urls).toHaveLength(1 + PROBE_RINGS_KM.length * PROBE_BEARINGS.length);
  });

  it('only a water body: "Atlantic, off Florida"', async () => {
    const c = clock();
    const { f, urls } = byPoint(() => ({ ...ATLANTIC, address: { ocean: 'Atlantic Ocean', ...FL } }), c);
    expect(await placeName(27.5, -79.2, deps(c, f))).toEqual({ name: 'Atlantic, off Florida', source: 'nominatim' });
    expect(urls).toHaveLength(1 + PROBE_RINGS_KM.length * PROBE_BEARINGS.length);
  });

  it('a bay keeps its name with the state code; a water body with no region is named alone', async () => {
    const c = clock();
    const bay = { name: 'Chesapeake Bay', type: 'bay', addresstype: 'bay', address: { bay: 'Chesapeake Bay', ...MD } };
    expect((await placeName(38.5, -76.4, deps(c, byPoint(() => bay, c).f))).name).toBe('Chesapeake Bay, MD');
    resetGeocoder();
    expect((await placeName(30, -60, deps(c, byPoint(() => ATLANTIC, c).f))).name).toBe('Atlantic Ocean');
  });

  it('the county only when the probes and the water find nothing; the coordinates last', async () => {
    const c = clock();
    expect((await placeName(24.6, -81.2, deps(c, byPoint(() => ({ address: { county: 'Monroe County', ...FL } }), c).f))).name).toBe('Monroe County, FL');
    resetGeocoder();
    expect(await placeName(24.6, -81.2, deps(c, byPoint(() => NOTHING, c).f))).toEqual({ name: 'Near 24.60° N, 81.20° W', source: 'fallback' });
  });

  it('a failed call (rate limited, down) names nothing and probes nothing', async () => {
    const c = clock();
    let n = 0;
    const f = (async () => {
      n++;
      return new Response('Too Many Requests', { status: 429 });
    }) as typeof fetch;
    expect((await placeName(OFFSHORE.lat, OFFSHORE.lon, deps(c, f))).source).toBe('fallback');
    expect(n).toBe(1);
  });
});

describe('on land', () => {
  /** Away from every seed venue, so Nominatim (mocked) is asked: the answers stand in for Annapolis's. */
  const LAND = { lat: 39.6, lon: -77.4 };
  it('the test point is no seed venue', () => expect(venueAt(LAND.lat, LAND.lon)).toBeNull());

  it('a suburb-level name is used before any probe', async () => {
    const c = clock();
    const { f, urls } = byPoint(() => ({ address: { suburb: 'Eastport', ...MD } }), c);
    expect((await placeName(LAND.lat, LAND.lon, deps(c, f))).name).toBe('Eastport, MD');
    expect(urls).toHaveLength(1);
  });

  it('Annapolis stays Annapolis: a city or town is named as it is, with no extra lookup', async () => {
    const c = clock();
    const baltimore = { name: 'Baltimore', addresstype: 'city', lat: '39.29', lon: '-76.61', address: { city: 'Baltimore', ...MD } };
    const annapolis = { name: 'Annapolis', addresstype: 'city', address: { city: 'Annapolis', county: 'Anne Arundel County', ...MD } };
    const { f, urls } = byPoint((_lat, _lon, zoom) => (zoom === 8 ? baltimore : annapolis), c);
    expect(await placeName(LAND.lat, LAND.lon, deps(c, f, false))).toEqual({ name: 'Annapolis, MD', source: 'nominatim' });
    expect(urls).toHaveLength(1);
  });

  it('a small suburb beside a big city reads as the city: a village takes a city within 25 km from one coarser lookup', async () => {
    const c = clock();
    const village = { name: 'Sea Ranch Lakes', addresstype: 'village', address: { village: 'Sea Ranch Lakes', county: 'Broward County', ...FL } };
    const coarse = { name: 'Fort Lauderdale', addresstype: 'city', lat: '26.1224', lon: '-80.1373', address: { city: 'Fort Lauderdale', county: 'Broward County', ...FL } };
    const { f, urls } = byPoint((_lat, _lon, zoom) => (zoom === 8 ? coarse : village), c);
    expect((await placeName(26.15, -80.1, deps(c, f, false))).name).toBe('Fort Lauderdale, FL');
    expect(urls.map((u) => u.searchParams.get('zoom'))).toEqual(['10', '8']);
    expect(c.at[1] - c.at[0]).toBeGreaterThanOrEqual(GEOCODE_GAP_MS);
    // A city over 25 km away doesn't name the village, and a coarser answer with no city keeps it.
    resetGeocoder();
    const far = { ...coarse, lat: '26.5' };
    expect((await placeName(26.15, -80.1, deps(c, byPoint((_a, _b, z) => (z === 8 ? far : village), c).f, false))).name).toBe('Sea Ranch Lakes, FL');
    resetGeocoder();
    const county = { address: { county: 'Broward County', ...FL } };
    expect((await placeName(26.15, -80.1, deps(c, byPoint((_a, _b, z) => (z === 8 ? county : village), c).f, false))).name).toBe('Sea Ranch Lakes, FL');
  });

  it('formats US places with the state code, the state without one, and the country elsewhere', () => {
    expect(placeFromNominatim({ address: { town: 'Key West', ...FL } })).toBe('Key West, FL');
    expect(placeFromNominatim(FORT_LAUDERDALE)).toBe('Fort Lauderdale, FL');
    expect(placeFromNominatim({ address: { city: 'San Juan', state: 'Puerto Rico', country_code: 'us' } })).toBe('San Juan, Puerto Rico');
    expect(placeFromNominatim({ address: { city: 'Newport', country_code: 'us' } })).toBe('Newport');
    expect(placeFromNominatim({ address: { town: 'Cowes', country: 'United Kingdom', country_code: 'gb' } })).toBe('Cowes, United Kingdom');
  });
});

describe('retrying a fallback name', () => {
  it('knows a fallback by its pattern, and nothing else', () => {
    expect(isFallbackPlace(fallbackPlace(26.07, -80.1))).toBe(true);
    expect(isFallbackPlace(fallbackPlace(-33.86, 151.21))).toBe(true);
    for (const n of ['Off Fort Lauderdale, FL', 'Annapolis, MD', 'Near Annapolis', 'Atlantic, off Florida']) expect(isFallbackPlace(n)).toBe(false);
  });

  it('a day at most once per PLACE_RETRY_MS, and one rename at a time', () => {
    expect(claimRetry('d1', 0)).toBe(true);
    expect(claimRetry('d2', 1)).toBe(false); // d1's rename still runs
    doneRetry();
    expect(claimRetry('d1', 1_000)).toBe(false);
    expect(claimRetry('d2', 1_000)).toBe(true);
    doneRetry();
    expect(claimRetry('d1', PLACE_RETRY_MS)).toBe(true);
    doneRetry();
  });
});
