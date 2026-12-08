import { beforeEach, describe, expect, it } from 'vitest';
import { dayCenter, joinDay, joinRace, raceCenter } from '../src/data/logs/group';
import { dayLabel, easternDay, easternDayEnd, easternDayStart, easternZone, startLabel } from '../src/data/logs/time';
import { venueAt, VENUES } from '../src/data/logs/venues';
import { metresBetween } from '../src/data/logs/geo';
import { fallbackPlace, GEOCODE_UA, NOMINATIM_REVERSE, placeFromNominatim, placeName, resetGeocoder } from '../functions/_geocode';
import { UA } from '../functions/_lib';
import { FakeCache } from './paywallHelpers';

const sp = (s: string): string => s.replace(/\s/g, ' ');
/** A point `m` metres north of `p`. */
const north = (p: { lat: number; lon: number }, m: number) => ({ lat: p.lat + m / 111_320, lon: p.lon });
/** A point `m` metres east of `p`. */
const east = (p: { lat: number; lon: number }, m: number) => ({ lat: p.lat, lon: p.lon + m / (111_320 * Math.cos((p.lat * Math.PI) / 180)) });

describe('Eastern dates and times', () => {
  it('files a gun by its Eastern date: a late-evening Eastern start is the next day in UTC', () => {
    // 8:30 PM EDT on Jul 4 is 00:30 UTC on Jul 5.
    const gun = Date.parse('2026-07-05T00:30:00Z');
    expect(easternDay(gun)).toBe('2026-07-04');
    expect(sp(startLabel(gun))).toBe('8:30 PM start');
    expect(easternZone(gun)).toBe('EDT');
    expect(dayLabel('2026-07-04')).toBe('Sat Jul 4');
  });

  it('follows DST: Eastern midnight is 04:00 UTC in summer and 05:00 UTC in winter, and the change-over day is 23 h', () => {
    expect(easternDayStart('2026-07-04')).toBe(Date.parse('2026-07-04T04:00:00Z'));
    expect(easternDayStart('2026-12-06')).toBe(Date.parse('2026-12-06T05:00:00Z'));
    // Spring forward: Sun Mar 8, 2026.
    expect(easternDayEnd('2026-03-08') - easternDayStart('2026-03-08')).toBe(23 * 3_600_000);
    expect(easternZone(Date.parse('2026-03-08T06:59:00Z'))).toBe('EST');
    expect(easternZone(Date.parse('2026-03-08T07:01:00Z'))).toBe('EDT');
    // 11:30 PM EST on Dec 6 (04:30 UTC on Dec 7).
    expect(easternDay(Date.parse('2026-12-07T04:30:00Z'))).toBe('2026-12-06');
    expect(dayLabel('2026-12-06')).toBe('Sun Dec 6');
  });
});

describe('days: date + 25 km', () => {
  const annapolis = { id: 'a', lat: 38.96, lon: -76.44 };
  it('joins a day of that date within 25 km, the nearest if several', () => {
    expect(joinDay([annapolis], east(annapolis, 24_000))).toBe(annapolis);
    expect(joinDay([annapolis], east(annapolis, 26_000))).toBeNull();
    const near = { id: 'b', ...east(annapolis, 30_000) };
    expect(joinDay([annapolis, near], east(annapolis, 20_000))?.id).toBe('b');
  });

  it('keeps two venues on one date apart', () => {
    const cascais = { id: 'c', lat: 38.65, lon: -9.44 };
    expect(joinDay([annapolis, cascais], { lat: 38.66, lon: -9.45 })?.id).toBe('c');
    expect(joinDay([annapolis, cascais], { lat: 38.97, lon: -76.48 })?.id).toBe('a');
  });

  it('centers a new day on the gun position rounded to 0.01°', () => {
    expect(dayCenter({ lat: 38.95853, lon: -76.44071 })).toEqual({ lat: 38.96, lon: -76.44 });
  });
});

describe('races across boats: 30 s and 2 km', () => {
  const gun = Date.parse('2026-06-06T17:55:00Z');
  const at = { lat: 38.9585, lon: -76.4407 };
  const race = { id: 'r1', gunMs: gun, ...at };
  it('joins a boat whose gun is within 30 s and within 2 km', () => {
    expect(joinRace([race], gun + 29_000, east(at, 1_900))).toBe(race);
    expect(joinRace([race], gun - 30_000, at)).toBe(race);
  });
  it('keeps a different fleet starting 60 s later separate', () => {
    expect(joinRace([race], gun + 60_000, at)).toBeNull();
  });
  it('keeps a far boat separate even at the same gun', () => {
    expect(joinRace([race], gun, north(at, 2_500))).toBeNull();
  });
  it('picks the nearest gun when two starts are close', () => {
    const other = { id: 'r2', gunMs: gun + 40_000, ...at };
    expect(joinRace([race, other], gun + 25_000, at)?.id).toBe('r2');
  });
  it("recomputes a race's gun and position as the medians of its boats'", () => {
    const c = raceCenter([
      { gunMs: gun, lat: 1, lon: 10 },
      { gunMs: gun + 2_000, lat: 2, lon: 30 },
      { gunMs: gun + 20_000, lat: 9, lon: 20 },
    ]);
    expect(c).toEqual({ gunMs: gun + 2_000, lat: 2, lon: 20 });
    expect(raceCenter([{ gunMs: gun, lat: 1, lon: 1 }, { gunMs: gun + 1_001, lat: 2, lon: 2 }]).gunMs).toBe(gun + 501);
  });
});

describe('place names', () => {
  beforeEach(() => resetGeocoder());

  const nominatim = (address: Record<string, string>) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ address }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { f, calls };
  };

  it('uses the seed venue first, as RaceSense names it, without calling Nominatim', async () => {
    const v = VENUES.find((x) => x.name === 'Annapolis, MD')!;
    const { f, calls } = nominatim({ city: 'Somewhere' });
    expect(await placeName(v.lat + 0.02, v.lon, { fetch: f, now: () => 0 })).toEqual({ name: 'Annapolis, MD', source: 'venue' });
    expect(calls).toHaveLength(0);
    expect(venueAt(v.lat, v.lon)?.name).toBe('Annapolis, MD');
    // Every venue sits well apart from the others.
    for (const a of VENUES) for (const b of VENUES) if (a !== b) expect(metresBetween(a.lat, a.lon, b.lat, b.lon)).toBeGreaterThan(a.radiusM + b.radiusM);
  });

  it("names a place from Nominatim's city and US state code, with an identifying User-Agent and the policy's query", async () => {
    const { f, calls } = nominatim({ city: 'Newport', state: 'Rhode Island', 'ISO3166-2-lvl4': 'US-RI', country: 'United States', country_code: 'us' });
    const got = await placeName(41.49, -71.31, { fetch: f, now: () => 10_000 });
    expect(got).toEqual({ name: 'Newport, RI', source: 'nominatim' });
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0].url);
    expect(`${u.origin}${u.pathname}`).toBe(NOMINATIM_REVERSE);
    expect(Object.fromEntries(u.searchParams)).toEqual({ format: 'jsonv2', lat: '41.49000', lon: '-71.31000', zoom: '10', 'accept-language': 'en' });
    expect(calls[0].headers['user-agent']).toBe(GEOCODE_UA);
    expect(GEOCODE_UA.startsWith(UA)).toBe(true);
    expect(GEOCODE_UA).toMatch(/contact: https:\/\//);
  });

  it('names the country outside the US', () => {
    expect(placeFromNominatim({ address: { town: 'Hanko', country: 'Finland', country_code: 'fi' } })).toBe('Hanko, Finland');
    expect(placeFromNominatim({ address: { country: 'Finland' } })).toBeNull();
  });

  it('caches by 0.01° cell: in the isolate and at the edge', async () => {
    const { f, calls } = nominatim({ village: 'Oxford', 'ISO3166-2-lvl4': 'US-MD', country_code: 'us' });
    const cache = new FakeCache();
    expect((await placeName(38.691, -76.171, { fetch: f, now: () => 0, cache: cache as unknown as Cache })).name).toBe('Oxford, MD');
    expect(await placeName(38.694, -76.172, { fetch: f, now: () => 5_000 })).toEqual({ name: 'Oxford, MD', source: 'memo' });
    resetGeocoder();
    expect(await placeName(38.692, -76.169, { fetch: f, now: () => 9_000, cache: cache as unknown as Cache })).toEqual({ name: 'Oxford, MD', source: 'edge' });
    expect(calls).toHaveLength(1);
  });

  it('holds to 1 request a second: a second call under 1 s later uses the fallback rather than wait', async () => {
    const { f, calls } = nominatim({ city: 'Newport', 'ISO3166-2-lvl4': 'US-RI', country_code: 'us' });
    await placeName(41.49, -71.31, { fetch: f, now: () => 100_000 });
    expect(await placeName(42.36, -71.05, { fetch: f, now: () => 100_500 })).toEqual({ name: fallbackPlace(42.36, -71.05), source: 'fallback' });
    expect(calls).toHaveLength(1);
    expect((await placeName(42.36, -71.05, { fetch: f, now: () => 101_100 })).source).toBe('nominatim');
    expect(calls).toHaveLength(2);
  });

  it('falls back to the coordinates when Nominatim fails or names nothing', async () => {
    const down = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    expect(await placeName(39.2734, -76.5812, { fetch: down, now: () => 0 })).toEqual({ name: 'Near 39.27° N, 76.58° W', source: 'fallback' });
    const { f } = nominatim({ country: 'United States' });
    expect((await placeName(30, -80, { fetch: f, now: () => 50_000 })).source).toBe('fallback');
  });
});
