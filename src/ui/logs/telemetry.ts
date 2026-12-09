/**
 * The boat-log race page's telemetry chart: one figure over the race for every boat (speed, VMG, TWA, heel or trim,
 * from its Vakaros log), with its legs shaded, the gun, its tacks and gybes, and the scrubber's moment. Pure: the
 * series and the SVG (src/ui/logs/replay.ts puts it on screen and moves the cursor).
 *
 * The figures are readout()'s (raceView.ts), sampled every SAMPLE_MS and smoothed over SMOOTH_MS, so the chart and
 * the list under the map agree. The tacks and gybes are the full view's own (manoeuvres.ts detectManoeuvres on the
 * analysis's wind), the ones its tables count.
 */
import { detectManoeuvres, type Manoeuvre } from '../../analysis/manoeuvres';
import { projectTrack, raceProjection } from '../../analysis/prepare';
import { makeTwdAt, windPoints } from '../../analysis/wind';
import type { RaceAnalysis } from '../../analysis/types';
import type { RaceData } from '../../data/types';
import { boatColor } from '../charts';
import { boatLabel, esc } from '../format';
import type { KeyLine } from '../info';
import { readout, type ReadoutRow } from './raceView';

export type TeleMetric = 'sog' | 'vmg' | 'twa' | 'heel' | 'trim';

export const TELE_METRICS: readonly { id: TeleMetric; label: string; unit: string; imu?: boolean }[] = [
  { id: 'sog', label: 'Speed', unit: 'kn' },
  { id: 'vmg', label: 'VMG', unit: 'kn' },
  { id: 'twa', label: 'TWA', unit: '°' },
  { id: 'heel', label: 'Heel', unit: '°', imu: true },
  { id: 'trim', label: 'Trim', unit: '°', imu: true },
];

/** The chart samples each boat this often, ms… */
export const SAMPLE_MS = 2_000;
/** …and smooths over this many samples either side (speed, VMG, heel, trim; TWA is left sharp so tacks stay crisp). */
const SMOOTH_HALF = 2;

export interface TeleBoat {
  id: string;
  /** The boat's whole label ("Rhumb Line (USA 833)"). */
  label: string;
  /** One value per sample time; per metric. */
  v: Record<TeleMetric, Float32Array>;
  turns: Manoeuvre[];
}

export interface TeleSeries {
  t0: number;
  t1: number;
  t: Float64Array;
  boats: TeleBoat[];
  /** Some boat has heel and trim. */
  imu: boolean;
}

function smooth(v: Float32Array, half: number): Float32Array {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0;
    let n = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(v.length - 1, i + half); k++) {
      if (Number.isFinite(v[k])) {
        s += v[k];
        n++;
      }
    }
    out[i] = n ? s / n : NaN;
  }
  return out;
}

/** Every racing boat's figures from `t0` to `t1`. */
export function teleSeries(a: RaceAnalysis, data: Pick<RaceData, 'boats' | 'startLine'>, t0: number, t1: number): TeleSeries {
  const n = Math.max(2, Math.floor((t1 - t0) / SAMPLE_MS) + 1);
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) t[i] = Math.min(t1, t0 + i * SAMPLE_MS);
  const rows: ReadoutRow[][] = Array.from(t, (ms) => readout(a, data, ms, false));
  const proj = raceProjection(data);
  const twdAt = makeTwdAt(windPoints(a.wind), a.wind.twdAtGunDeg);
  let imu = false;
  const boats: TeleBoat[] = a.boats.map((r, bi) => {
    const pick = (f: (x: ReadoutRow) => number | null): Float32Array => Float32Array.from(rows, (rs) => {
      const x = rs.find((q) => q.id === r.id) ?? rs[bi];
      const v = x ? f(x) : null;
      return v == null ? NaN : v;
    });
    const heel = pick((x) => (x.heelDeg == null ? null : Math.abs(x.heelDeg)));
    if (heel.some(Number.isFinite)) imu = true;
    const b = data.boats.find((x) => x.id === r.id);
    const end = r.finishMs ?? (b?.track.t.length ? b.track.t[b.track.t.length - 1] : a.meta.gunMs);
    const tr = b ? projectTrack(b.track, proj) : null;
    const turns = tr && end > a.meta.gunMs ? detectManoeuvres(tr, twdAt, a.meta.gunMs, end, { headingSource: r.headingSource }) : [];
    return {
      id: r.id,
      label: boatLabel(r, r.id),
      v: {
        sog: smooth(pick((x) => x.sogKn), SMOOTH_HALF),
        vmg: smooth(pick((x) => x.vmgKn), SMOOTH_HALF),
        twa: pick((x) => x.twaDeg),
        heel: smooth(heel, SMOOTH_HALF),
        trim: smooth(pick((x) => x.trimDeg), SMOOTH_HALF),
      },
      turns,
    };
  });
  return { t0, t1, t, boats, imu };
}

export interface TeleLayout {
  W: number;
  H: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  x(t: number): number;
  /** The time at chart x (css px within the SVG's width). */
  tAt(x: number): number;
}

export function teleLayout(s: Pick<TeleSeries, 't0' | 't1'>, widthPx = 720): TeleLayout {
  const W = Math.max(300, Math.round(widthPx));
  const H = W < 520 ? 190 : 220;
  const padL = 40;
  const padR = 12;
  const padT = 22;
  const padB = 26;
  const span = Math.max(1, s.t1 - s.t0);
  const iw = W - padL - padR;
  return {
    W,
    H,
    padL,
    padR,
    padT,
    padB,
    x: (t) => padL + ((t - s.t0) / span) * iw,
    tAt: (x) => s.t0 + Math.min(1, Math.max(0, (x - padL) / iw)) * span,
  };
}

/** A tick step giving about `want` gridlines over `range`. */
function niceStep(range: number, want: number): number {
  const raw = range / Math.max(1, want);
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

const r1 = (v: number): string => v.toFixed(1);

/** The y range for a metric's values (TWA fixed at ±180°, speeds from 0). */
function yRange(metric: TeleMetric, boats: readonly TeleBoat[]): [number, number] {
  if (metric === 'twa') return [-180, 180];
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of boats)
    for (const v of b.v[metric]) {
      if (!Number.isFinite(v)) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  if (!Number.isFinite(lo)) return [0, 1];
  if (metric === 'sog' || metric === 'heel') lo = Math.min(0, lo);
  if (hi - lo < 1) hi = lo + 1;
  const step = niceStep(hi - lo, 4);
  return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
}

/** The time axis's steps, minutes. */
const TIME_TICKS_MIN = [1, 2, 5, 10, 15, 30, 60];

/** "−3:00", "0:00", "+12:00": minutes from the gun. */
const fromGunLabel = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return `${m > 0 ? '+' : m < 0 ? '−' : ''}${Math.abs(m)}:00`;
};

/** Short leg tags for the bands: "B1", "R1", "Re1". */
const legTag = (name: string): string => {
  const m = /^(Beat|Run|Reach)\s+(\d+)$/i.exec(name);
  return m ? `${m[1].toLowerCase() === 'reach' ? 'Re' : m[1][0]}${m[2]}` : name;
};

/** The chart as SVG, with a cursor at `t` (moved later by teleCursor). The legs shaded are `highlight`'s, else the first boat's. */
export function teleChart(a: RaceAnalysis, s: TeleSeries, metric: TeleMetric, highlight: string | null, t: number, widthPx?: number): string {
  const L = teleLayout(s, widthPx);
  const fs = L.W < 520 ? 11 : 12;
  const [lo, hi] = yRange(metric, s.boats);
  const y = (v: number): number => L.padT + (1 - (v - lo) / (hi - lo)) * (L.H - L.padT - L.padB);
  const parts: string[] = [];
  // Legs: alternate bands, tagged along the top.
  const legOf = a.boats.find((b) => b.id === highlight) ?? a.boats[0];
  if (legOf) {
    legOf.legs.forEach((l, i) => {
      if (!l) return;
      const x0 = L.x(Math.max(s.t0, l.startMs));
      const x1 = L.x(Math.min(s.t1, l.endMs));
      if (x1 <= x0) return;
      if (i % 2 === 0) parts.push(`<rect class="tl-band" x="${r1(x0)}" y="${L.padT}" width="${r1(x1 - x0)}" height="${L.H - L.padT - L.padB}"/>`);
      if (x1 - x0 > 22) parts.push(`<text class="tl-leg" x="${r1((x0 + x1) / 2)}" y="${L.padT - 7}" font-size="${fs - 1}" text-anchor="middle">${esc(legTag(a.legs[i]?.name ?? ''))}</text>`);
    });
  }
  const step = metric === 'twa' ? 90 : niceStep(hi - lo, 4);
  for (let v = lo; v <= hi + 1e-9; v += step) {
    parts.push(`<line class="tl-grid${Math.abs(v) < 1e-9 && lo < 0 ? ' zero' : ''}" x1="${L.padL}" x2="${L.W - L.padR}" y1="${r1(y(v))}" y2="${r1(y(v))}"/>`);
    parts.push(`<text class="tl-axis" x="${L.padL - 5}" y="${r1(y(v) + fs * 0.35)}" font-size="${fs}" text-anchor="end">${Number.isInteger(v) ? v : v.toFixed(1)}</text>`);
  }
  const span = s.t1 - s.t0;
  // The shortest whole-minute step whose labels ("−5:00") stay apart at this width.
  const pxPerMs = (L.W - L.padL - L.padR) / (span || 1);
  const tick = (TIME_TICKS_MIN.find((m) => m * 60_000 * pxPerMs >= fs * 4.5) ?? TIME_TICKS_MIN[TIME_TICKS_MIN.length - 1]) * 60_000;
  const gun = a.meta.gunMs;
  for (let k = Math.ceil((s.t0 - gun) / tick); gun + k * tick <= s.t1; k++) {
    const x = r1(L.x(gun + k * tick));
    parts.push(`<text class="tl-axis" x="${x}" y="${L.H - L.padB + fs + 5}" font-size="${fs}" text-anchor="middle">${fromGunLabel(k * tick)}</text>`);
  }
  const gx = r1(L.x(gun));
  parts.push(`<line class="tl-gun" x1="${gx}" x2="${gx}" y1="${L.padT}" y2="${L.H - L.padB}"/>`);
  const unit = TELE_METRICS.find((m) => m.id === metric)!.unit;
  parts.push(`<text class="tl-unit" x="${L.padL - 5}" y="${L.padT - 7}" font-size="${fs - 1}" text-anchor="end">${unit}</text>`);
  if (metric === 'twa') {
    parts.push(`<text class="tl-unit" x="${L.W - L.padR - 2}" y="${r1(y(170))}" font-size="${fs - 1}" text-anchor="end">starboard</text>`);
    parts.push(`<text class="tl-unit" x="${L.W - L.padR - 2}" y="${r1(y(-170) + fs * 0.7)}" font-size="${fs - 1}" text-anchor="end">port</text>`);
  }
  const sel = s.boats.some((b) => b.id === highlight) ? highlight : null;
  const order = [...s.boats].sort((p, q) => Number(p.id === sel) - Number(q.id === sel));
  const fleet = a.boats.length;
  for (const b of order) {
    const r = a.boats.find((x) => x.id === b.id);
    if (!r) continue;
    const col = boatColor(r, fleet);
    const v = b.v[metric];
    let d = '';
    let pen = false;
    for (let i = 0; i < v.length; i++) {
      if (!Number.isFinite(v[i])) continue;
      // TWA across ±180° (a gybe): lift the pen rather than draw across the chart.
      const jump = metric === 'twa' && pen && i > 0 && Math.abs(v[i] - v[i - 1]) > 180;
      d += `${pen && !jump ? 'L' : 'M'}${r1(L.x(s.t[i]))} ${r1(y(v[i]))}`;
      pen = true;
    }
    const on = sel === b.id;
    const cls = `tl-line${sel ? (on ? ' on' : ' dim') : ''}`;
    parts.push(`<path class="${cls}" d="${d}" stroke="${col}" stroke-width="${on ? 2.4 : 1.5}" data-id="${esc(b.id)}"><title>${esc(b.label)}</title></path>`);
  }
  // The picked (or only) boat's tacks and gybes along the foot.
  const turnsOf = s.boats.find((b) => b.id === sel) ?? (s.boats.length === 1 ? s.boats[0] : null);
  if (turnsOf) {
    for (const m of turnsOf.turns) {
      const x = r1(L.x(m.tMs));
      parts.push(`<line class="tl-turn ${m.kind}" x1="${x}" x2="${x}" y1="${L.H - L.padB - 7}" y2="${L.H - L.padB}"><title>${m.kind === 'tack' ? 'Tack' : 'Gybe'}</title></line>`);
    }
  }
  const cx = r1(L.x(Math.min(s.t1, Math.max(s.t0, t))));
  parts.push(`<line class="tl-cursor" x1="${cx}" x2="${cx}" y1="${L.padT - 2}" y2="${L.H - L.padB}"/>`);
  const label = TELE_METRICS.find((m) => m.id === metric)!.label;
  const aria = `${label} of ${s.boats.length === 1 ? s.boats[0].label : `${s.boats.length} boats`} over the race, from the boat logs`;
  return `<svg viewBox="0 0 ${L.W} ${L.H}" width="${L.W}" height="${L.H}" class="chart logs-tele" role="img" aria-label="${esc(aria)}">${parts.join('')}</svg>`;
}

/** The cursor's x for `t` (the SVG's own units). */
export function teleCursorX(s: Pick<TeleSeries, 't0' | 't1'>, widthPx: number | undefined, t: number): number {
  return teleLayout(s, widthPx).x(Math.min(s.t1, Math.max(s.t0, t)));
}

/** The metric buttons, with the IMU's only when some log has it. */
export function teleControls(metric: TeleMetric, imu: boolean): string {
  const btns = TELE_METRICS.filter((m) => imu || !m.imu)
    .map((m) => `<button type="button" data-tele="${m.id}" aria-pressed="${m.id === metric}">${m.label}</button>`)
    .join('');
  return `<div class="seg" role="group" aria-label="Figure"><span class="seg-lbl" aria-hidden="true">Show</span>${btns}</div>`;
}

/** The chart's key line for a metric. */
export function teleKey(metric: TeleMetric, s: Pick<TeleSeries, 'boats'>, highlight: string | null): KeyLine {
  const one = s.boats.length === 1 ? s.boats[0] : (s.boats.find((b) => b.id === highlight) ?? null);
  const tacks = one ? one.turns.filter((m) => m.kind === 'tack').length : 0;
  const gybes = one ? one.turns.filter((m) => m.kind === 'gybe').length : 0;
  const chips = one ? [{ text: `${one.label}: ${tacks} ${tacks === 1 ? 'tack' : 'tacks'} · ${gybes} ${gybes === 1 ? 'gybe' : 'gybes'}` }] : [];
  const what: Record<TeleMetric, string> = {
    sog: 'Speed over ground from the log, a 10 s mean.',
    vmg: 'VMG: speed made good up the wind before the start and on beats, down it on runs, toward the next mark on a reach; against the estimated wind.',
    twa: 'TWA: heading against the estimated wind, starboard tack up, port down. Each crossing of the middle is a tack; a jump between the top and bottom is a gybe.',
    heel: 'Heel from the Vakaros, either side, a 10 s mean.',
    trim: 'Trim (pitch) from the Vakaros: above 0 the bow is up.',
  };
  return {
    chips,
    bullets: [
      what[metric],
      'Shaded bands are the legs; the line at 0:00 is the gun. Ticks along the foot mark the tacks and gybes of the boat picked.',
      'Tap the chart to move the replay to that moment.',
    ],
  };
}
