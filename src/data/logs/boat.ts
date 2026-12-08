/**
 * A boat log's boat, as the uploader types it: the sail number (required) and, optionally, the class
 * from Recall's list. Never a boat name, an owner or crew.
 *
 * Sail numbers are kept as typed, tidied one way everywhere: trimmed, upper-cased, runs of spaces made
 * one, and a country glued to the number split off ("usa833" → "USA 833", "  ita  1474 " → "ITA 1474").
 * Two logs are the same boat when src/data/official/sail.ts gives them the same key (country and number,
 * else the number alone): "USA 833" and "USA-833" are one boat; "833" and "USA 833" are two.
 */
import { CLASS_LIST, normalizeClass } from '../classes';
import { sailFullKey, sailKey } from '../official/sail';
import { SAIL_RE } from '../vkx/validate';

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

export const sameBoat = (a: string, b: string): boolean => sailIdentity(a) === sailIdentity(b);

/** The class list's own spelling of a class ("j70" → "J/70"), or null when it isn't on the list. */
export function knownClass(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = normalizeClass(raw);
  return CLASS_LIST.find((c) => normalizeClass(c) === key) ?? null;
}
