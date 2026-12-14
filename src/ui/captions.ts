/**
 * The start chart's, the track map's and the race notes' key lines: chips (facts,
 * ⚠ caveats, legend swatches) and the bullets of their "How to read this" (ui/info.ts).
 */
import { START_TRAIL_MS, type RaceAnalysis, type RaceNote } from '../analysis/types';
import { legSplit, pickedExcluded } from './charts';
import { warnChip, type Chip, type KeyLine } from './info';
import type { StartColour } from './sog';
import type { RankBy, SogScale, TrackColour } from './speed';
import { biasBullets, lineChips } from './startLine';

const GESTURES = 'Zoom: pinch, Ctrl/⌘ + scroll or double-tap; drag to pan when zoomed.';

/** Where a boat-log start's line came from (data/logs/race.ts LogLine): how many boats pinged it, how far apart their ends were. */
export interface LogLineKey {
  boats: number;
  spreadM: number;
}

/** Boats' pinged ends this far apart (m) are worth a caveat: someone's line is not the others' (data/logs/race.ts LINE_SPREAD_WARN_M). */
const LOG_SPREAD_WARN_M = 15;

/**
 * Start chart: line, favoured end, wind, scale; bullets for the rest. `log` (a boat-log start): the bow numbers are
 * unsigned meters to the line, and the line is the boats' pinged ends.
 */
export function startKey(
  a: RaceAnalysis,
  o: { scale: { chip: string | null; info: string }; highlight?: string | null; colour?: StartColour; log?: LogLineKey },
): KeyLine {
  const chips = [...lineChips(a), ...(o.scale.chip ? [{ text: o.scale.chip }] : [])];
  const log = o.log;
  if (log && log.boats > 1) chips.push({ text: `line from ${log.boats} boats' pings` });
  if (log && log.spreadM > LOG_SPREAD_WARN_M) chips.push(warnChip(`pinged ends ${Math.round(log.spreadM)} m apart`, "The boats' pings of one end differ this much; the line is the middle of them."));
  const away = a.boats.filter((b) => b.start?.awayFromLine).length;
  if (away) chips.push({ text: away === 1 ? '1 away from the line' : `${away} away from the line` });
  if (pickedExcluded(a, o.highlight ?? null)) chips.push({ text: 'not racing', swatch: 'nc' });
  const vakaros = a.boats.some((b) => b.start?.rcDtlM != null);
  return {
    chips,
    bullets: [
      `Bows at the gun (Vakaros timing); trails: the last ${START_TRAIL_MS / 1000} s${o.colour === 'speed' ? ', shaded by speed' : ''}.`,
      o.scale.info,
      log ? 'Bow numbers: meters to the line, from the log.' : `Bow numbers: meters behind the line (${vakaros ? 'Vakaros DTL' : 'our GPS check'}).`,
      ...(log ? [`The line is where ${log.boats > 1 ? "the boats' Vakaros units" : "the boat's Vakaros"} pinged the pin and boat ends, the last pings before the gun${log.boats > 1 ? ', the middle of them' : ''}.`] : []),
      ...biasBullets(a),
      'Names: Auto skips overlaps (tap a boat for it); All; Off = selected only.',
      ...(away ? ['Boats far from the line at the gun are listed as away from the line and left out of Fit.'] : []),
      GESTURES,
    ],
  };
}

const listOf = (xs: readonly string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** One race note's chips (⚠ for what changes how the numbers read) and its short ⓘ bullets; the full sentence is the chip's title. */
function noteKey(n: RaceNote): KeyLine {
  const t = n.text;
  switch (n.kind) {
    case 'legs-fleet':
      if (n.log) {
        return {
          chips: [{ text: 'legs from the turns', title: t }, ...n.est.map((m) => ({ text: `${m} est.`, title: t }))],
          bullets: ['Legs split where the boats turned at the top and bottom: a log has no course.', ...(n.est.length ? [`${cap(listOf(n.est))} placed from the tracks (est.).`] : [])],
        };
      }
      return {
        chips: [warnChip('legs split from turns', t), ...n.est.map((m) => ({ text: `${m} est.`, title: t }))],
        bullets: [
          'Legs split where each boat turned at the top and bottom.',
          ...(n.silent.length ? [`No tracker positions from ${listOf(n.silent)}.`] : []),
          ...(n.tracked.length ? [`Tracked marks (${listOf(n.tracked)}) don't give the rounding order.`] : []),
          ...(!n.silent.length && !n.tracked.length ? ['The feed has no mark trackers for this course.'] : []),
          ...(n.est.length ? [`${cap(listOf(n.est))} placed from the tracks (est.).`] : []),
          ...(n.offset ? ['The offset mark counts as part of the following run.'] : []),
        ],
      };
    case 'leg-order':
      return { chips: [warnChip('leg order from tracks', t)], bullets: ["Leg order from the leaders' tracks; the feed's course list differs."] };
    case 'shortened':
      return { chips: [warnChip('course shortened', t)], bullets: [`Course treated as shortened (skipping ${listOf(n.dropped)}).`] };
    case 'wind-model':
      return { chips: [{ text: 'model wind', title: t }], bullets: ['Too little steady upwind sailing: wind from the weather model.'] };
    case 'wind-assumed':
      return {
        chips: [warnChip('wind assumed', t)],
        bullets: [`Too little steady upwind sailing${n.modelDeg != null ? ` (model ${n.modelDeg}° far off)` : ''}: first leg assumed upwind.`],
      };
    case 'marks-moved':
      return { chips: [{ text: `${listOf(n.names)} moved`, title: t }], bullets: [`${listOf(n.names)} moved; legs use the mark where it was then.`] };
    case 'not-racing':
      return { chips: [{ text: `${n.n} not racing`, title: t }], bullets: ['Not racing: coach or spare trackers, listed under the boat list.'] };
    case 'finish-est':
      return { chips: [warnChip('finish line est.', t)], bullets: ['Finish line placed off the committee boat from the tracks (est.).'] };
    case 'marks-est':
      return { chips: n.est.map((m) => ({ text: `${m} est.`, title: t })), bullets: [`${cap(listOf(n.est))} not in the feed's course: placed where the fleet turned (est.).`] };
    case 'finish-unranked':
      return { chips: [warnChip(`${n.boat} finish not ranked`, t)], bullets: [`${n.boat}'s finish isn't ranked: ${n.why}.`] };
  }
}

/** The Race Analysis card's notes: every caveat as a chip (⚠ ones first), the why as ⓘ bullets. */
export function raceNotesKey(a: Pick<RaceAnalysis, 'notes'>): KeyLine {
  const keys = a.notes.map(noteKey);
  const chips = keys.flatMap((k) => k.chips);
  return { chips: [...chips.filter((c) => c.warn), ...chips.filter((c) => !c.warn)], bullets: keys.flatMap((k) => k.bullets) };
}

/** A boat-log start's leg split, in a log's words (it never has a course or mark trackers). */
function logSplit(a: RaceAnalysis): { chip: string; info: string } {
  return a.legSource === 'fleet'
    ? { chip: 'legs from the turns', info: `Legs split where ${a.boats.length > 1 ? 'the boats' : 'the boat'} turned at the top and bottom; the marks are placed there (est.).` }
    : { chip: '', info: 'One leg, from the gun to the finish: too few turns to split the race at.' };
}

/**
 * Track map: how the legs were split, estimated marks and a picked not-racing boat as swatches; bullets by colour mode.
 * `log` (a boat-log start): every track is a boat's own log, and the hover has no place.
 */
export function mapKey(
  a: RaceAnalysis,
  o: { highlight?: string | null; colour: TrackColour; rankBy?: RankBy; sogScale?: SogScale; leg?: number | null; log?: boolean },
): KeyLine {
  const split = o.log ? logSplit(a) : legSplit(a);
  const chips: Chip[] = split.chip ? [{ text: split.chip }] : [];
  if (a.marks.some((m) => m.estimated)) chips.push({ text: 'estimated mark', swatch: 'est' });
  if (pickedExcluded(a, o.highlight ?? null)) chips.push({ text: 'not racing', swatch: 'nc' });
  const logged = o.log ? [] : a.boats.filter((b) => b.log);
  for (const b of logged) chips.push({ text: `${b.sail} from boat log`, title: `${b.log!.rateHz} Hz` });
  const bullets = [o.log ? "Each track is that boat's own Vakaros log; the few-meter bow offset is left out." : 'GPS tracker tracks; the few-meter bow offset is left out.', split.info];
  if (logged.length) bullets.push("A boat marked 'from boat log' is drawn from its own uploaded Vakaros log where it covers the race (shared publicly), not the public feed.");
  if (o.colour === 'boat') bullets.push('Boat: each boat in its own color, as in the boat list. Pick a leg above to show only that leg.');
  else if (o.colour === 'leg') bullets.push('Pick a leg above to show only that leg.');
  else if (o.colour === 'rank') {
    bullets.push(
      `Rank: elapsed-time rank${o.rankBy === 'overall' ? ' over the race' : ' on each leg'}; yellow, bold = fastest.`,
      'Top 3 / 10 grays the rest; a picked boat outside them shows its rank.',
    );
  } else if (o.colour === 'sog') {
    bullets.push("Boat speed: SOG, 4 s mean; colors span the fleet's 5th–95th percentile.");
    if (o.leg == null) bullets.push("Scale: Per leg uses each leg's own range; Whole race, one range.");
  } else if (o.colour === 'vmg') {
    bullets.push(
      "VMG: SOG (4 s mean) along COG made good up the wind on a beat, down it on a run (the ladder's smoothed wind), toward the mark on a reach; below 0 = losing ground. Colors span the fleet's 5th–95th percentile.",
    );
    if (o.leg == null) bullets.push("Scale: Per leg uses each leg's own range; Whole race, one range.");
  } else {
    bullets.push(
      'Gain/loss: each leg one color, by the places the boat gained (green) or lost (red) on it, from its place entering the leg (its start place, or its rounding of the mark before) to its rounding at the end or its finish; gray held. Deeper shades for 2 and for 3 or more places. In a replay, the leg a boat is on shows its change so far.',
    );
  }
  bullets.push(`Hover or tap a track for time, speed, course${o.colour === 'vmg' ? ', VMG' : o.colour === 'gain' ? ', places on the leg' : ''}, heel${o.log ? ', leg' : ', place'}.`);
  bullets.push('Select a boat anywhere to highlight it on every chart and table.');
  return { chips, bullets };
}
