/**
 * Venues a new boat-log day is named after before any geocoding: the places Recall's fixture events sail
 * at, with the venue name as RaceSense writes it there, and a center on one of that event's start lines
 * (the line's midpoint, from the fixture named). The nearest venue within its radius names the day;
 * anywhere else goes to OpenStreetMap (functions/_geocode.ts).
 */
import { metresBetween } from './geo';

export interface Venue {
  name: string;
  lat: number;
  lon: number;
  radiusM: number;
}

const RADIUS_M = 15_000;

export const VENUES: readonly Venue[] = [
  // 2026 J105 CBC, race 1's line (tests/fixtures/j105_r1.json); the Fall Brawl and the J/70 NAs sail here too.
  { name: 'Annapolis, MD', lat: 38.9585, lon: -76.4407, radiusM: RADIUS_M },
  // Cascais J/70 World Championship, race 2's line (tests/fixtures/cascais_r2.json).
  { name: 'Cascais, PT', lat: 38.6479, lon: -9.4372, radiusM: RADIUS_M },
  // Benelux Sailing League Act III, race 8's line (tests/fixtures/benelux_r8.json).
  { name: 'Muiden (IJmeer), NL', lat: 52.3448, lon: 5.0762, radiusM: RADIUS_M },
  // Melges 24 Worlds, race 4's line (tests/fixtures/m24_r4.json).
  { name: 'Harbor Springs, Michigan, United States', lat: 45.3985, lon: -85.0084, radiusM: RADIUS_M },
];

/** The nearest seed venue within its radius, or null. */
export function venueAt(lat: number, lon: number, venues: readonly Venue[] = VENUES): Venue | null {
  let best: Venue | null = null;
  let bestM = Infinity;
  for (const v of venues) {
    const m = metresBetween(lat, lon, v.lat, v.lon);
    if (m <= v.radiusM && m < bestM) {
      best = v;
      bestM = m;
    }
  }
  return best;
}
