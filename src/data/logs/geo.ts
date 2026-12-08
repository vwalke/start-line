/** Small-distance geometry for boat logs (a day is tens of km across at most). */

const R = 6_371_000;
const K = Math.PI / 180;

/** Metres between two fixes (equirectangular: well under 0.1% off at these distances). */
export function metresBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const x = (lon2 - lon1) * K * Math.cos(((lat1 + lat2) / 2) * K);
  const y = (lat2 - lat1) * K;
  return Math.hypot(x, y) * R;
}

/** The median (the mean of the middle two for an even count); NaN for none. */
export function median(xs: readonly number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Rounded to 0.01° (a day's center). */
export const round2 = (x: number): number => Math.round(x * 100) / 100;

/** "38.97° N, 76.48° W". */
export function latLonText(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`;
}
