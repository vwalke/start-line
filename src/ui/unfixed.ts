/**
 * A boat whose Vakaros wasn't set as fixed to the boat (BoatLog.unfixed): its heel, trim and heading were kept, so
 * wherever its heel shows it carries a small ⚠ with the caveat on hover, and the key lines under the tables and the
 * telemetry chart carry it as a ⚠ chip, its words on screen for touch (ui/info.ts: never only in a title).
 */
import type { BoatResult, RaceAnalysis } from '../analysis/types';
import { UNFIXED_SHORT, UNFIXED_TIP } from '../data/vkx/unfixed';
import { boatLabel, esc } from './format';
import { warnChip, type Chip } from './info';

export { UNFIXED_SHORT, UNFIXED_TIP };

export const isUnfixed = (b: Pick<BoatResult, 'log'> | null | undefined): boolean => !!b?.log?.unfixed;

/** The small ⚠ beside a boat's name; hidden from screen readers (the row's label says it). '' for a fixed boat. */
export const unfixedMark = (b: Pick<BoatResult, 'log'> | null | undefined): string =>
  isUnfixed(b) ? `<span class="unfixed-mark" title="${esc(UNFIXED_TIP)}" aria-hidden="true">⚠</span>` : '';

/** A boat's label with the caveat's words for screen readers and the row's title (", heel may be off"); as is when fixed. */
export const unfixedLabel = (label: string, b: Pick<BoatResult, 'log'> | null | undefined): string => (isUnfixed(b) ? `${label}, ${UNFIXED_SHORT}` : label);

/** A heel figure's HTML marked for an unfixed boat: dotted underline, the caveat on hover. */
export const unfixedHeel = (html: string, b: Pick<BoatResult, 'log'> | null | undefined): string =>
  isUnfixed(b) ? `<span class="unfixed-heel" title="${esc(UNFIXED_TIP)}">${html}<span class="vh"> (${UNFIXED_SHORT})</span></span>` : html;

/** The key line's ⚠ chip naming the boat ("Second Wind heel may be off", "2 boats' heel may be off"); null when every log was fixed. */
export function unfixedChip(a: Pick<RaceAnalysis, 'boats'>): Chip | null {
  const off = a.boats.filter(isUnfixed);
  if (!off.length) return null;
  const names = off.map((b) => boatLabel(b, b.id));
  if (off.length === 1) return warnChip(`${names[0]} ${UNFIXED_SHORT}`, UNFIXED_TIP);
  const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return warnChip(
    `${off.length} boats' ${UNFIXED_SHORT}`,
    `Heel may be off for ${list}: their Vakaros units weren't set as fixed to the boat, so their heel, trim and heading may not be accurate.`,
  );
}
