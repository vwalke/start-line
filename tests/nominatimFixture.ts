/**
 * A made-up Nominatim reverse geocoder around Fort Lauderdale, FL, for the place-name tests and the dev mock's
 * `--geocode=fixture` (scripts/vkx-dev.mjs). Never the real service. West of the shoreline (80.115° W) is land:
 * Fort Lauderdale north of 26.085° N, Dania Beach down to 26.06° N, Hollywood south of that. East of it is water:
 * Broward County's waters (county and state, no city: as Nominatim answers a point 2 miles out) between 25.95° and
 * 26.25° N, the open Atlantic elsewhere. A zoom-8 lookup answers with the county.
 */

export const SHORE_LON = -80.115;
/** The offshore race: about 2 miles off Dania Beach. */
export const OFFSHORE = { lat: 26.07, lon: -80.1 };

const FL = { state: 'Florida', 'ISO3166-2-lvl4': 'US-FL', country: 'United States', country_code: 'us' };

const city = (name: string, importance: number, population: number, addresstype = 'city') => ({
  name,
  category: 'boundary',
  type: 'administrative',
  addresstype,
  importance,
  extratags: { population: String(population) },
  address: { [addresstype]: name, county: 'Broward County', ...FL },
});

export const FORT_LAUDERDALE = city('Fort Lauderdale', 0.66, 182_760);
export const DANIA_BEACH = city('Dania Beach', 0.42, 31_723);
export const HOLLYWOOD = city('Hollywood', 0.55, 153_067);
export const BROWARD_WATERS = { name: 'Broward County', category: 'boundary', type: 'administrative', addresstype: 'county', importance: 0.5, address: { county: 'Broward County', ...FL } };
export const ATLANTIC = { name: 'Atlantic Ocean', category: 'place', type: 'ocean', addresstype: 'ocean', importance: 0.8, address: { ocean: 'Atlantic Ocean' } };

/** The fixture's answer for a point and zoom. */
export function fixtureAnswer(lat: number, lon: number, zoom: number): Record<string, unknown> {
  const land = lon < SHORE_LON && lat > 25.95 && lat < 26.25;
  if (zoom <= 8) return land || (lat > 25.95 && lat < 26.25) ? BROWARD_WATERS : ATLANTIC;
  if (land) return lat > 26.085 ? FORT_LAUDERDALE : lat > 26.06 ? DANIA_BEACH : HOLLYWOOD;
  return lat > 25.95 && lat < 26.25 ? BROWARD_WATERS : ATLANTIC;
}

/** A fetch that answers Nominatim reverse lookups from the fixture; `calls` records each URL. */
export function fixtureNominatim(calls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    calls.push(u.toString());
    const body = fixtureAnswer(Number(u.searchParams.get('lat')), Number(u.searchParams.get('lon')), Number(u.searchParams.get('zoom')));
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
