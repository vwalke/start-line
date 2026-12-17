/**
 * The words for a log whose Vakaros wasn't set as fixed to the boat (PayloadHeader.bodyFixed false, BoatLog.unfixed):
 * its heel, trim and heading are kept, with this caveat wherever the boat's heel shows (ui/unfixed.ts).
 */

/** The caveat as a chip's or a mark's short words. */
export const UNFIXED_SHORT = 'heel may be off';

/** The hover / tap text. */
export const UNFIXED_TIP = "Heel may be off: this boat's Vakaros wasn't set as fixed to the boat, so its heel, trim and heading may not be accurate.";
