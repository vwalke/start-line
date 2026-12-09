/**
 * A boat log's boat, as the uploader types it: the boat's name, its sail number, or both (at least one), and,
 * optionally, the class from Recall's list. A boat's name, never an owner's or crew's.
 *
 * Sail numbers are kept as typed, tidied one way everywhere: trimmed, upper-cased, runs of spaces made
 * one, and a country glued to the number split off ("usa833" → "USA 833", "  ita  1474 " → "ITA 1474").
 * Two logs are the same boat when src/data/official/sail.ts gives them the same key (country and number,
 * else the number alone): "USA 833" and "USA-833" are one boat; "833" and "USA 833" are two.
 */
import { CLASS_LIST, classKey } from '../classes';
import { sailFullKey, sailKey } from '../official/sail';
import { BOAT_NAME_MAX, BOAT_NAME_RE, SAIL_RE, normalizeBoatName } from '../vkx/validate';

export function normalizeSail(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  return s.replace(/^([A-Z]{2,3})(?=\d)/, '$1 ');
}

/** The tidied sail number, or null when it can't be one (no digit, too long, odd characters). */
export function validSail(raw: string): string | null {
  const s = normalizeSail(raw);
  return SAIL_RE.test(s) && /\d/.test(s) ? s : null;
}

/** The key two logs of one boat share. */
export const sailIdentity = (sail: string): string => sailFullKey(null, sail) || sailKey(null, sail) || normalizeSail(sail);

/** One boat as stored: `sail` is '' when only a name was given; `name` is null when none was. */
export interface BoatId {
  sail: string;
  name?: string | null;
}

/** The key two logs of one boat share: the sail number's when there is one, else the name's (any case or spacing). */
export const boatIdentity = (b: BoatId): string => (b.sail ? sailIdentity(b.sail) : `name:${nameKey(b.name)}`);

export const sameBoat = (a: BoatId, b: BoatId): boolean => boatIdentity(a) === boatIdentity(b);

const nameKey = (name: string | null | undefined): string => normalizeBoatName(name ?? '').toLowerCase();

/**
 * Whether a sailor's new log of `next` takes the place of their log of `old` at the same start: the same boat, or
 * `old` given by name alone and `next` the same name with a sail number added.
 */
export const replacesBoat = (old: BoatId, next: BoatId): boolean =>
  sameBoat(old, next) || (!old.sail && !!next.sail && !!nameKey(old.name) && nameKey(old.name) === nameKey(next.name));

export { BOAT_NAME_MAX, BOAT_NAME_RE, normalizeBoatName };

/** The tidied boat name, or null when it can't be one (odd characters, too long). */
export function validBoatName(raw: string): string | null {
  const s = normalizeBoatName(raw);
  return BOAT_NAME_RE.test(s) ? s : null;
}

/** How a boat is labeled everywhere: "Rhumb Line (USA 833)" with both, else whichever there is. */
export function boatLabel(b: BoatId): string {
  const name = b.name?.trim();
  if (name && b.sail) return `${name} (${b.sail})`;
  return name || b.sail;
}

export type BoatProblem = { field: 'name' | 'sail' | 'both'; message: string };

/** What's wrong with the boat as typed on the review form, or null: the tidied name and sail to send. */
export function checkBoat(rawName: string, rawSail: string): { name: string | null; sail: string } | BoatProblem {
  const n = normalizeBoatName(rawName);
  const s = normalizeSail(rawSail);
  if (!n && !s) return { field: 'both', message: "Add the boat's name or its sail number." };
  const name = n ? validBoatName(n) : null;
  if (n && !name) return { field: 'name', message: 'Keep the boat name to letters, numbers and simple punctuation, up to 40 characters.' };
  const sail = s ? validSail(s) : '';
  if (sail === null) return { field: 'sail', message: 'A sail number needs at least one digit, like USA 833.' };
  return { name, sail };
}

/** The class list's own spelling of a class ("j70" → "J/70", "CS28" → "ClubSwan 28"), or null when it isn't on the list. */
export function knownClass(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = classKey(raw);
  return CLASS_LIST.find((c) => classKey(c) === key) ?? null;
}
