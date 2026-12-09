/**
 * The boat-log race page's pure pieces (src/ui/logs/replay.ts puts them on screen): the key lines under its charts,
 * the start replay's frame and window, and each boat's readout at the scrubber's moment. Everything is read off the
 * full race view's analysis of the logs (data/logs/race.ts → analysis/analyze.ts), so the numbers are the full view's.
 *
 * Wording rules: no places (a log has no results), nothing that says or marks a boat early or over (a log has no race
 * committee call), and the estimated wind always says so.
 */
import { bearingVec, dot, len, sub, vecBearing, wrap180, type Vec } from '../../analysis/geo';
import { biasAngle, biasSensitivityM, lineBias, PLENTY_SAMPLES } from '../../analysis/line';
import { raceProjection } from '../../analysis/prepare';
import { makeTwdAt, windPoints } from '../../analysis/wind';
import { gunReadout } from '../../analysis/startSummary';
import type { BoatResult, LegKind, RaceAnalysis } from '../../analysis/types';
import type { LatLon, RaceData, Track } from '../../data/types';
import { LINE_SPREAD_WARN_M, type LogRace } from '../../data/logs/race';
import { gunReadoutCells } from '../gunReadout';
import { rotator } from '../charts';
import { legRanges, timeRange } from '../mapPieces';
import type { Box } from '../view';
import { boatLabel, f0, f1 } from '../format';
import { warnChip, type Chip, type KeyLine } from '../info';

/** The scrubber opens this long before the gun (the payload starts 5 min out). */
export const LOG_PRE_MS = 5 * 60_000;
/** The start replay: from this long before the gun… */
export const START_PRE_MS = 3 * 60_000;
/** …to this long after it. */
export const START_POST_MS = 60_000;
/** Fewer tacks than this on the beats (all boats together) and the wind is a rough estimate. */
export const FEW_TACKS = 3;

export type ReplayMode = 'start' | 'race';
/** VMG's course over ground is read over this long either side of the moment, ms. */
const COG_SPAN_MS = 2_000;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const deg3 = (d: number): string => `${String(Math.round(((d % 360) + 360) % 360) % 360).padStart(3, '0')}°`;

/** Tacks on the beats, every boat together. */
export function beatTacks(a: Pick<RaceAnalysis, 'boats' | 'legs'>): number {
  let n = 0;
  for (const b of a.boats) for (const leg of a.legs) if (leg.kind === 'upwind') n += b.legs[leg.index]?.tacks ?? 0;
  return n;
}

/** Steady close-hauled headings the wind was read from (the first beat's, or the gun window's). */
export function windSamples(a: Pick<RaceAnalysis, 'wind'>): number {
  const w = a.wind;
  if (w.startWindow) return w.startWindow.samples;
  return [...w.estimates].sort((x, y) => x.tMs - y.tMs)[0]?.samples ?? 0;
}

export type WindTrust = 'good' | 'rough' | 'assumed';

/** How far to trust the estimated wind: tacked enough on the beats with plenty of steady headings, or not. */
export function windTrust(a: Pick<RaceAnalysis, 'wind' | 'boats' | 'legs'>): WindTrust {
  if (a.wind.method !== 'tacks') return 'assumed';
  return beatTacks(a) < FEW_TACKS || windSamples(a) < PLENTY_SAMPLES ? 'rough' : 'good';
}

/** The wind chips: the direction (always "est."), and a caveat when there were too few tacks to be sure. */
export function windChips(a: RaceAnalysis): Chip[] {
  const twd = a.wind.twdAtGunDeg;
  const trust = windTrust(a);
  const tacks = beatTacks(a);
  if (trust === 'assumed') return [warnChip(`wind ${deg3(twd)} assumed`, 'Not enough steady upwind sailing to read the wind, so the first leg is taken as straight upwind.')];
  const est = a.wind.estimates[0];
  const title = `From the tacks on the beats: halfway between the port and starboard close-hauled headings${est ? `, tack angle ${f0(est.tackAngleDeg)}°` : ''}.`;
  const chips: Chip[] = [{ text: `wind ${deg3(twd)} est.`, title }];
  if (trust === 'rough') chips.push(warnChip(tacks < FEW_TACKS ? `${plural(tacks, 'tack')} · wind rough` : 'short beats · wind rough', 'Few tacks or little steady upwind sailing to read the wind from, so the direction may be off by several degrees.'));
  return chips;
}

/** How the wind was worked out, for the ⓘ. */
export function windBullets(a: RaceAnalysis): string[] {
  if (a.wind.method !== 'tacks') return ['Too little steady upwind sailing to read the wind, so the first leg is taken as straight upwind.'];
  const ests = a.wind.estimates;
  const per = ests.length > 1 ? ` (${ests.map((e) => `${a.legs[e.legIndex]?.name ?? `leg ${e.legIndex + 1}`} ${deg3(e.twdDeg)}`).join(', ')})` : '';
  return [
    `Wind is estimated from the tacks: on each beat the steady close-hauled headings fall into a port and a starboard group, and the wind is halfway between them${per}. The figure at the gun is the first beat's.`,
    `That's ${plural(beatTacks(a), 'tack')} on the beats here${a.boats.length > 1 ? ', all boats together' : ''}. With fewer than ${FEW_TACKS}, or under ${PLENTY_SAMPLES / 60} minutes of steady upwind sailing, it's marked rough.`,
  ];
}

/** The start card's key line: the line, its favored end, the wind, where the line came from. */
export function startKey(a: RaceAnalysis, lr: Pick<LogRace, 'line'>): KeyLine {
  const line = lr.line!;
  const b = lineBias(a.line, a.wind.twdAtGunDeg);
  const fav = b.favored === 'square' ? 'Square line' : `${b.favored === 'left' ? 'Pin' : 'RC'} fav. ${f0(biasAngle(b))}° · ${f0(b.byM)} m`;
  const chips: Chip[] = [{ text: `Line ${f0(a.line.lengthM)} m` }, { text: fav }, ...windChips(a)];
  if (line.boats > 1) chips.push({ text: `line from ${line.boats} boats' pings` });
  if (line.spreadM > LINE_SPREAD_WARN_M) chips.push(warnChip(`pinged ends ${f0(line.spreadM)} m apart`, "The boats' pings of one end differ this much; the line is the middle of them."));
  return {
    chips,
    bullets: [
      `The line is where ${line.boats > 1 ? "the boats' Vakaros units" : "the boat's Vakaros"} pinged the pin and boat ends, the last pings before the gun${line.boats > 1 ? ', the middle of them' : ''}.`,
      'Bows at the gun, with the last minute of each track. Numbers on the bows are meters to the line.',
      `Favored end against the estimated wind; 5° of wind shift moves it ${f0(biasSensitivityM(a.line.lengthM))} m.`,
      ...windBullets(a),
    ],
  };
}

/** The start table's key line. */
export function startTableKey(a: RaceAnalysis): KeyLine {
  return {
    chips: [{ text: 'at the gun' }],
    bullets: [
      'To line: the bow’s distance to the line at the gun, from the log.',
      'Late: for a boat still short of the line at the gun, that distance at its speed toward the line, in seconds.',
      'Line pos: 0% pin end, 100% committee boat (RC) end.',
      `TWA against the estimated wind: S starboard tack, P port.${a.hasHeel ? ' Heel to leeward, from the Vakaros.' : ''}`,
      'Tap a column to sort, a row to pick the boat.',
    ],
  };
}

/**
 * Boat `b` at the gun, the cells a Vakaros start display shows (gunReadout), with the distance to the line unsigned
 * and Late only for a boat still short of the line: a log has no race committee call, so nothing reads as early.
 */
export function gunCells(b: Pick<BoatResult, 'start'>): { label: string; value: string; title: string }[] {
  const r = gunReadout(b);
  if (!r) return [];
  const cells = gunReadoutCells({ ...r, dtlM: r.dtlM == null ? null : Math.abs(r.dtlM) }).map((c) =>
    c.label === 'Dist. to line' ? { ...c, label: 'To line', title: 'Bow to the line at the gun' } : c,
  );
  const st = b.start;
  if (st?.lateS != null && st.lateS >= 0 && st.dtlM >= 0) cells.push({ label: 'Late', value: `${f1(st.lateS)} s`, title: 'Distance to the line at the gun over the speed toward it' });
  return cells;
}

/** The one plain line when some logs of a start couldn't be read ("Couldn't load 1 of 4 logs."); null when all loaded. */
export function loadNote(failed: number, total: number): string | null {
  if (failed <= 0) return null;
  return `Couldn't load ${failed} of ${total} ${total === 1 ? 'log' : 'logs'}.`;
}

/** The legs card's key line: how the legs were found, the marks placed from the tracks. */
export function legsKey(a: RaceAnalysis): KeyLine {
  const est = a.marks.filter((m) => m.estimated).map((m) => m.name);
  const chips: Chip[] = [{ text: plural(a.legs.length, 'leg') }];
  if (a.legSource === 'fleet') chips.push({ text: 'legs from the turns' });
  for (const m of [...new Set(est)]) chips.push({ text: `${m} est.`, swatch: 'est' });
  const bullets = [
    a.legSource === 'fleet'
      ? `Legs split where ${a.boats.length > 1 ? 'the boats' : 'the boat'} turned at the top and bottom of the course; the marks are placed there (est.).`
      : 'One leg, from the gun to the finish.',
    "The race ends at each boat's own finish: its Vakaros race timer stopped.",
    'VMG: distance made good up the wind on a beat, down it on a run, over the leg time. TWA is against the estimated wind.',
    'Tacks and gybes are counted from the track and heading.',
  ];
  if (a.hasHeel) bullets.push('Heel: mean heel to leeward; trim is in the telemetry chart.');
  return { chips, bullets };
}

/** The replay card's key line. */
export function mapKey(a: RaceAnalysis, mode: ReplayMode, lineShown: boolean): KeyLine {
  const chips: Chip[] = [{ text: mode === 'start' ? '3:00 before to 1:00 after the gun' : 'whole race' }, ...windChips(a)];
  if (a.marks.some((m) => m.estimated)) chips.push({ text: 'estimated mark', swatch: 'est' });
  const bullets = [
    'Wind at the top, from the estimated direction. Each track is that boat’s own Vakaros log.',
    mode === 'start' ? 'Start: the last three minutes before the gun and the first minute after, at the log’s full rate.' : 'Whole race: from 5 minutes before the gun to each boat’s finish.',
    ...(lineShown ? ["The start line is the boats' pinged ends."] : []),
    'Drag the slider or press play. The list under the map shows each boat at that moment.',
    'Trail: 30 s or 2 min behind each boat, or All for the whole track so far.',
  ];
  return { chips, bullets };
}

/** The start replay's window: START_PRE_MS before the gun to START_POST_MS after, inside the race's own. */
export function startWindow(a: Pick<RaceAnalysis, 'meta'>, race: { t0: number; t1: number }): { t0: number; t1: number } {
  const gun = a.meta.gunMs;
  return { t0: Math.max(race.t0, gun - START_PRE_MS), t1: Math.min(race.t1, gun + START_POST_MS) };
}

/**
 * The start replay's frame: every boat over the start replay's window and the line, padded, and widened to at least
 * `aspect` (width ÷ height) so it fills the card rather than the whole course's tall shape.
 */
export function startFrame(a: RaceAnalysis, win: { t0: number; t1: number }, line: boolean, aspect = 1): Box {
  const rot = rotator(a.wind.twdAtGunDeg);
  const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = ([x, y]: Vec): void => {
    box.x0 = Math.min(box.x0, x);
    box.x1 = Math.max(box.x1, x);
    box.y0 = Math.min(box.y0, y);
    box.y1 = Math.max(box.y1, y);
  };
  if (line) {
    grow(rot(a.line.left));
    grow(rot(a.line.right));
  }
  for (const d of a.drawings) {
    for (const g of legRanges(d, true)) {
      const [i0, i1] = timeRange(g.src.t, win.t0, win.t1, g.lo, g.hi);
      for (let i = i0; i < i1; i++) grow(rot([g.src.x[i], g.src.y[i]]));
    }
  }
  if (!Number.isFinite(box.x0)) return { x0: -100, y0: -100, x1: 100, y1: 100 };
  const pad = Math.max(30, 0.12 * Math.max(box.x1 - box.x0, box.y1 - box.y0));
  let w = box.x1 - box.x0 + 2 * pad;
  let h = box.y1 - box.y0 + 2 * pad;
  if (w / h < aspect) w = h * aspect;
  else if (w / h > aspect * 1.6) h = w / (aspect * 1.6);
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
}

/** One boat at the scrubber's moment. */
export interface ReadoutRow {
  id: string;
  /** The boat's whole label ("Rhumb Line (USA 833)"). */
  label: string;
  /** Knots. */
  sogKn: number;
  /** Degrees true, the Vakaros compass (else the course). */
  hdgDeg: number;
  /** Signed TWA against the estimated wind, + starboard. */
  twaDeg: number;
  /** Speed made good along the leg's direction (up the wind before the gun and on beats, down it on runs), kn. */
  vmgKn: number;
  /** Heel, + to starboard; null without the IMU. */
  heelDeg: number | null;
  /** Trim, + bow up; null without the IMU. */
  trimDeg: number | null;
  /** The bow's distance from the start line, m (unsigned: which side is never judged here); null without a pinged line. */
  lineM: number | null;
  /** The leg it is on ("Beat 1"), "Before the start", or "Finished". */
  leg: string;
}

const lerp = (a: number, b: number, f: number): number => a + (b - a) * f;
const angleLerp = (a: number, b: number, f: number): number => (a + wrap180(b - a) * f + 360) % 360;

/** The fix pair around `t` and the fraction between them (held at the ends). */
function around(t: ArrayLike<number>, at: number): [number, number, number] {
  const n = t.length;
  if (at <= t[0]) return [0, 0, 0];
  if (at >= t[n - 1]) return [n - 1, n - 1, 0];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (t[m] <= at) lo = m;
    else hi = m;
  }
  return [lo, hi, (at - t[lo]) / (t[hi] - t[lo] || 1)];
}

/** The leg boat `r` is on at `t`: its index (−1 before the gun, legs.length once finished). */
export function legAt(r: Pick<BoatResult, 'legs' | 'finishMs'>, gunMs: number, t: number): number {
  if (t < gunMs) return -1;
  if (r.finishMs != null && t >= r.finishMs) return r.legs.length;
  for (let i = r.legs.length - 1; i >= 0; i--) {
    const l = r.legs[i];
    if (l && t >= l.startMs) return i;
  }
  return 0;
}

/** Each racing boat at `t`, from the analysis input's tracks (the log thinned as the analysis reads it). */
export function readout(a: RaceAnalysis, data: Pick<RaceData, 'boats' | 'startLine'>, t: number, lineShown: boolean): ReadoutRow[] {
  const proj = raceProjection(data);
  const twdAt = makeTwdAt(windPoints(a.wind), a.wind.twdAtGunDeg);
  const twd = twdAt(t);
  const L = a.line.left;
  const along = sub(a.line.right, L);
  const lineLen = len(along) || 1;
  const u: Vec = [along[0] / lineLen, along[1] / lineLen];
  const rows: ReadoutRow[] = [];
  for (const r of a.boats) {
    const b = data.boats.find((x) => x.id === r.id);
    if (!b || !b.track.t.length) continue;
    const tr: Track = b.track;
    const [i, j, f] = around(tr.t, t);
    const pos: LatLon = { lat: lerp(tr.lat[i], tr.lat[j], f), lon: lerp(tr.lon[i], tr.lon[j], f) };
    const sog = lerp(tr.sog[i], tr.sog[j], f);
    const hdg = angleLerp(tr.heading[i], tr.heading[j], f);
    const imu = (s: Float32Array | undefined): number | null => {
      if (!s) return null;
      const v = lerp(s[i], s[j], f);
      return Number.isFinite(v) ? v : null;
    };
    // As the analysis: + starboard tack (the wind over the starboard side).
    const twa = wrap180(twd - hdg);
    const li = legAt(r, a.meta.gunMs, t);
    const kind: LegKind = li < 0 ? 'upwind' : (a.legs[Math.min(li, a.legs.length - 1)]?.kind ?? 'upwind');
    const legDir = kind === 'upwind' ? twd : kind === 'downwind' ? twd + 180 : courseOf(a, Math.max(0, Math.min(li, a.legs.length - 1)), twd);
    // Over the ground, as the full view's VMG: the course made good over COG_SPAN_MS either side.
    const [i0, j0, f0_] = around(tr.t, t - COG_SPAN_MS);
    const [i1, j1, f1_] = around(tr.t, t + COG_SPAN_MS);
    const p0 = proj.toXY(lerp(tr.lat[i0], tr.lat[j0], f0_), lerp(tr.lon[i0], tr.lon[j0], f0_));
    const p1 = proj.toXY(lerp(tr.lat[i1], tr.lat[j1], f1_), lerp(tr.lon[i1], tr.lon[j1], f1_));
    const moved = sub(p1, p0);
    const cog = len(moved) > 0.5 ? vecBearing(moved) : hdg;
    const vmg = sog * dot(bearingVec(cog), bearingVec(legDir));
    let lineM: number | null = null;
    if (lineShown) {
      const p = proj.toXY(pos.lat, pos.lon);
      const bow: Vec = [p[0] + b.bowOffsetM * Math.sin((hdg * Math.PI) / 180), p[1] + b.bowOffsetM * Math.cos((hdg * Math.PI) / 180)];
      // The distance to the line segment (past an end, to that end).
      const s = Math.max(0, Math.min(lineLen, dot(sub(bow, L), u)));
      lineM = len(sub(bow, [L[0] + u[0] * s, L[1] + u[1] * s]));
    }
    rows.push({
      id: r.id,
      label: boatLabel(r, r.id),
      sogKn: sog,
      hdgDeg: hdg,
      twaDeg: twa,
      vmgKn: vmg,
      heelDeg: imu(tr.roll),
      trimDeg: imu(tr.pitch),
      lineM,
      leg: li < 0 ? 'Before the start' : li >= a.legs.length ? 'Finished' : (a.legs[li]?.name ?? ''),
    });
  }
  return rows;
}

/** A reach's direction: from its start to its end point (legPts), else the wind's beam. */
function courseOf(a: RaceAnalysis, li: number, twd: number): number {
  const p = a.legPts;
  if (p && p[li] && p[li + 1]) {
    const d = sub(p[li + 1], p[li]);
    if (len(d) > 0) return (Math.atan2(d[0], d[1]) * 180) / Math.PI;
  }
  return twd + 90;
}
