/**
 * A boat-log start's analysis as the race view shows it (ui/app.ts in its boat-log mode, from the worker's `log`
 * request): the full analysis of the logs (data/logs/race.ts → analyze.ts), with what a log can't know taken out.
 *
 * - No places: a log has no results and the boats' own RACE_END presses are no finish order, so no finish place, no
 *   start place (the best / worst start would rank a boat ahead of the line first) and no rounding places.
 * - Never over early: a log has no race committee call (analyze.ts already keeps `over` and `ocs` false; kept so here).
 * - Without a pinged line the analysis ran on a stand-in line: nothing about the line (its bias finding) is kept.
 * - A boat in the start because it sailed it (a late boat, or one on another start sequence) and away from the line at
 *   the race's gun is marked so: no start figures of it set the start chart's scale, and its finding says how far out it was.
 * - The data notes in a log's words: the legs come from the boats' turns because a log has no course, never because of
 *   a feed's trackers.
 *
 * The findings are built again on what is left (findings.ts), so they never name a winner or places gained.
 */
import { logRaceData, type LogBoatInput, type LogRace } from '../data/logs/race';
import type { RaceData } from '../data/types';
import { analyzeRace } from './analyze';
import { buildFindings } from './findings';
import { AWAY_LINE_MIN_M } from './line';
import { startDtlM } from './validity';
import type { RaceAnalysis, RaceNote } from './types';

/** A log's scrubber opens this long before the gun (its payload starts 5 min out; a feed race's MAP_PRE_MS is 2). */
export const LOG_PRE_MS = 5 * 60_000;

/** A start's logs, analysed as the race view shows them: the race model, the place-free analysis, and the pinged line. */
export function analyzeLogRace(
  race: { gunMs: number; label: string; fleet: string | null; place: string },
  boats: readonly LogBoatInput[],
): { analysis: RaceAnalysis; data: RaceData; line: LogRace['line'] } {
  const lr = logRaceData(race, boats);
  const joined = new Set(boats.filter((b) => b.joined).map((b) => b.id));
  const analysis = logAnalysis(analyzeRace(lr.data, { mapPreMs: LOG_PRE_MS }), !!lr.line, joined);
  return { analysis, data: lr.data, line: lr.line };
}

/**
 * `pinged`: the start line came from the boats' line pings (data/logs/race.ts LogRace.line). `joined`: boats in the start
 * because they sailed it (their own gun or place differs); one of them more than AWAY_LINE_MIN_M from the line at the
 * race's gun is away from the line, however few boats started (analyze.ts marks that only with three near the line).
 */
export function logAnalysis(a: RaceAnalysis, pinged: boolean, joined: ReadonlySet<string> = new Set()): RaceAnalysis {
  for (const b of a.boats) {
    if (b.start && joined.has(b.id) && Math.abs(startDtlM(b.start)) > AWAY_LINE_MIN_M) b.start.awayFromLine = true;
    b.finishPos = null;
    delete b.finishCode;
    delete b.onWaterPlace;
    delete b.penaltyPlaces;
    delete b.finishSource;
    if (b.start) Object.assign(b.start, { startPlace: null, estPlace: null, ocs: false, over: false });
    for (const l of b.legs) if (l) l.rankAtEnd = null;
    if (b.upwind) b.upwind.place = null;
    if (b.downwind) b.downwind.place = null;
  }
  delete a.meta.results;
  a.notes = a.notes.flatMap((n): RaceNote[] => {
    if (n.kind === 'legs-fleet') {
      const est = n.est;
      const text =
        `Legs are split where ${a.boats.length > 1 ? 'the boats' : 'the boat'} turned at the top and bottom of the course: a log has no course.` +
        (est.length ? ` The ${est.join(' and ')} ${est.length > 1 ? 'are' : 'is'} placed from the tracks (est.).` : '');
      return [{ ...n, text, silent: [], tracked: [], offset: false, log: true }];
    }
    // A finish the feed's results doubt, or a finish line off a committee boat: neither exists for a log.
    if (n.kind === 'finish-unranked' || n.kind === 'finish-est' || n.kind === 'not-racing') return [];
    return [n];
  });
  a.warnings = a.notes.map((n) => n.text);
  a.findings = buildFindings(a).filter((f) => pinged || f.kind !== 'line');
  return a;
}
