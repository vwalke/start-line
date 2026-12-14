/**
 * The boat-log race view on synthetic logs (tests/logsRaceHelpers.ts): the adapter to the race model
 * (data/logs/race.ts), the full view's analysis run on it, the shared keys' and tables' log variants, and the
 * telemetry chart (analysis/logTelemetry.ts, ui/logs/telemetry.ts).
 */
import { describe, expect, it } from 'vitest';
import { analyzeRace } from '../src/analysis/analyze';
import { wrap180 } from '../src/analysis/geo';
import { MAP_PRE_MS } from '../src/analysis/types';
import { easternOffsetMs, finishPressMs, latestPing, logRaceData, pingedLine, standInLine, type LogBoatInput } from '../src/data/logs/race';
import { metresBetween } from '../src/data/logs/geo';
import { scrubWindow } from '../src/ui/scrub';
import { legsTable, startTable } from '../src/ui/table';
import { startSnapshot, trackMap } from '../src/ui/charts';
import { LOG_PRE_MS } from '../src/analysis/logRace';
import { legAt, readout, teleSeries } from '../src/analysis/logTelemetry';
import type { RaceAnalysis } from '../src/analysis/types';
import { mapKey, startKey } from '../src/ui/captions';
import { windChip } from '../src/ui/startLine';
import { windSource } from '../src/analysis/line';
import { legsTableKey } from '../src/ui/table';
import { teleChart, teleControls, teleKey } from '../src/ui/logs/telemetry';
import { GUN, LINE_M, lineEnds, synthLog } from './logsRaceHelpers';

const RACE = { gunMs: GUN, label: '1:15 PM start', fleet: null, place: 'Annapolis, MD' };
const boat = (id: string, o: Parameters<typeof synthLog>[0] = {}): LogBoatInput => ({ id, sail: o.sail ?? 'USA 1', boatClass: 'J/70', track: synthLog(o) });
/** Tacks on the beats, every boat together. */
const beatTacks = (a: RaceAnalysis): number => a.boats.reduce((n, b) => n + a.legs.reduce((m, l) => m + (l.kind === 'upwind' ? (b.legs[l.index]?.tacks ?? 0) : 0), 0), 0);

describe('the start line from the line pings', () => {
  it("takes each end's latest ping at the gun, never one from after it or an hour before", () => {
    const tr = synthLog({ stalePing: true });
    const pin = latestPing(tr, 0, GUN)!;
    expect(pin.t).toBe(GUN - 3 * 60_000);
    const ends = lineEnds(0);
    expect(metresBetween(pin.lat, pin.lon, ends.pin.lat, ends.pin.lon)).toBeLessThan(0.5);
    const line = pingedLine([tr], GUN)!;
    expect(line.boats).toBe(1);
    expect(line.spreadM).toBe(0);
    expect(metresBetween(line.line.left.lat, line.line.left.lon, line.line.right.lat, line.line.right.lon)).toBeCloseTo(LINE_M, 0);
  });

  it("with several boats, the middle of their ends, and how far apart they were", () => {
    const line = pingedLine([synthLog({ shiftM: 0 }), synthLog({ shiftM: 6 }), synthLog({ shiftM: 30 })], GUN)!;
    expect(line.boats).toBe(3);
    // The median boat (6 m up) sets each end; the outlier 30 m up is 24 m off it.
    const mid = lineEnds(0, 6);
    expect(metresBetween(line.line.left.lat, line.line.left.lon, mid.pin.lat, mid.pin.lon)).toBeLessThan(0.5);
    expect(line.spreadM).toBeCloseTo(24, 0);
  });

  it('no pings: no line, and the analysis gets a short stand-in across the fleet at the gun', () => {
    const tr = synthLog({ pings: false });
    expect(pingedLine([tr], GUN)).toBeNull();
    const s = standInLine([tr], GUN);
    expect(metresBetween(s.left.lat, s.left.lon, s.right.lat, s.right.lon)).toBeCloseTo(100, 0);
    const lr = logRaceData(RACE, [{ id: 'a', sail: 'USA 1', boatClass: null, track: tr }]);
    expect(lr.line).toBeNull();
    expect(trackMap(analyzeRace(lr.data), null, null, { noLine: true })).not.toContain('class="startline"');
  });
});

describe('the logs as the race model', () => {
  const lr = logRaceData(RACE, [boat('f1')]);
  const b = lr.data.boats[0];

  it('one boat per log: sail number only, the log thinned with its full rate kept, heel and trim, never flagged over', () => {
    expect(lr.data.source.kind).toBe('vkx');
    expect([b.sail, b.name, b.labeled]).toEqual(['USA 1', 'USA 1', true]);
    expect(b.ocs).toBeUndefined();
    expect(b.track.roll).toBeDefined();
    expect(b.track.pitch).toBeDefined();
    expect(b.fullRate!.t.length).toBeGreaterThan(b.track.t.length * 3);
    // J/70 bow offset from the class.
    expect(b.bowOffsetM).toBeGreaterThan(0);
  });

  it("the finish is the boat's own RACE_END press, and a second log of the same sail says so", () => {
    expect(b.finishMs).toBe(finishPressMs(synthLog(), GUN));
    expect(b.finishMs! - GUN).toBeGreaterThan(10 * 60_000);
    const two = logRaceData(RACE, [boat('f1'), { ...boat('f2'), second: true }]);
    expect(two.data.boats.map((x) => x.name)).toEqual(['USA 1', 'USA 1 · second log']);
  });
});

describe('boat labels in the race view: name and sail number, a name alone, a sail number alone', () => {
  const lr = logRaceData(RACE, [
    { ...boat('both', { sail: 'USA 101', alongM: -40, seed: 3 }), name: 'Second Wind' },
    { ...boat('name', { sail: '', alongM: 40, behindM: 15, seed: 11, shiftM: 2 }), name: 'The Flying Dutchman II' },
    boat('sail', { sail: 'USA 7', alongM: 0, behindM: 30, seed: 7, shiftM: 4 }),
  ]);
  const a = analyzeRace(lr.data, { mapPreMs: LOG_PRE_MS });
  const LABELS = ['Second Wind (USA 101)', 'The Flying Dutchman II', 'USA 7'];

  it('passes the name and sail number through, and names each boat by its label', () => {
    expect(lr.data.boats.map((x) => [x.sail, x.name])).toEqual([
      ['USA 101', 'Second Wind (USA 101)'],
      ['', 'The Flying Dutchman II'],
      ['USA 7', 'USA 7'],
    ]);
    expect(a.boats.map((x) => x.name).sort()).toEqual([...LABELS].sort());
  });

  it('the tables and telemetry show each label once, never "#" or an empty boat', () => {
    const html = startTable(a, null, null, { places: false }) + legsTable(a, null, null, { places: false });
    for (const l of LABELS) expect(html).toContain(`<span class="act-key">${l}</span>`);
    expect(html).not.toMatch(/act-key">#|act-key"><\/span>|class="bname"/);
    const tele = teleSeries(a, lr.data, GUN - LOG_PRE_MS, scrubWindow(a).t1);
    expect(tele.boats).toHaveLength(3);
    const svg = teleChart(a, tele, 'sog', null, GUN, 720);
    for (const l of LABELS) expect(svg).toContain(`<title>${l}</title>`);
    expect(teleKey(a, 'sog', tele, 'name').chips[0].text).toMatch(/^The Flying Dutchman II: /);
  });

  it('beside a hull on the charts: the sail number, else the name cut short; the full label in the hover', () => {
    const svg = startSnapshot(a, null, undefined, 'boat', { names: 'all', unsigned: true });
    expect(svg).toContain('>USA 101<');
    expect(svg).toContain('>The Flying Du…<');
    expect(svg).toContain('<title>The Flying Dutchman II: ');
    expect(svg).toContain('<title>Second Wind (USA 101): ');
    expect(svg).not.toMatch(/<title>#|>#</);
    expect(trackMap(a, null, null, { noLine: true })).not.toMatch(/>#?<\/text>/);
  });
});

describe('the logs as the race model: finishes and times', () => {
  const lr = logRaceData(RACE, [boat('f1')]);

  it('a timer press minutes after the gun or none: no finish', () => {
    const tr = synthLog();
    tr.header.timers = tr.header.timers.filter((x) => x.type !== 4).concat({ t: GUN + 60_000, type: 4, value: 0 });
    expect(finishPressMs(tr, GUN)).toBeNull();
  });

  it('times in Eastern: the offset at the gun, standard and daylight', () => {
    expect(easternOffsetMs(GUN)).toBe(-5 * 3_600_000);
    expect(easternOffsetMs(Date.UTC(2026, 6, 4, 16))).toBe(-4 * 3_600_000);
    expect(lr.data.tzOffsetMs).toBe(-5 * 3_600_000);
  });
});

describe("the full view's analysis on one boat's log", () => {
  const lr = logRaceData(RACE, [boat('f1', { twd: 200 })]);
  const a = analyzeRace(lr.data, { mapPreMs: LOG_PRE_MS });
  const r = a.boats[0];

  it('wind from the tacks: the bisector of the port and starboard headings', () => {
    expect(a.wind.method).toBe('tacks');
    expect(Math.abs(wrap180(a.wind.twdAtGunDeg - 200))).toBeLessThan(3);
    expect(a.wind.estimates[0].tackAngleDeg).toBeGreaterThan(70);
    expect(a.wind.estimates[0].tackAngleDeg).toBeLessThan(90);
  });

  it("legs from the boat's own turns: beat, run, beat, run, with the marks placed (est.)", () => {
    expect(a.legSource).toBe('fleet');
    expect(a.legs.map((l) => l.kind)).toEqual(['upwind', 'downwind', 'upwind', 'downwind']);
    expect(a.marks.every((m) => m.estimated)).toBe(true);
    expect(r.legs.every((l) => l != null && l.vmgKn > 0)).toBe(true);
    expect(beatTacks(a)).toBeGreaterThanOrEqual(3);
    expect(r.legs[1]!.gybes).toBeGreaterThan(0);
  });

  it('the start: behind the line at the gun, in the middle, heel to leeward from the log, never called over', () => {
    const st = r.start!;
    expect(st.dtlM).toBeGreaterThan(4);
    expect(st.dtlM).toBeLessThan(12);
    expect(st.linePosPct).toBeGreaterThan(40);
    expect(st.linePosPct).toBeLessThan(60);
    expect(st.over).toBe(false);
    expect(st.ocs).toBe(false);
    expect(st.twaDeg).toBeGreaterThan(0);
    expect(st.heelAtGunDeg).toBeGreaterThan(5);
    expect(a.hasHeel).toBe(true);
  });

  it('the scrubber opens 5 minutes before the gun on a log (2 on the feed)', () => {
    expect(scrubWindow(a).t0).toBe(GUN - LOG_PRE_MS);
    expect(scrubWindow(analyzeRace(lr.data)).t0).toBe(GUN - MAP_PRE_MS);
    expect(a.drawings[0].pre!.t[0]).toBeLessThan(GUN - 4 * 60_000);
  });

  it('the tables without places: no Fin, no start place, no rounding places', () => {
    const st = startTable(a, null, null, { places: false });
    const lg = legsTable(a, null, null, { places: false });
    for (const html of [st, lg]) {
      expect(html).not.toContain('data-sort="s.fin"');
      expect(html).not.toContain('data-sort="fin"');
      expect(html).not.toMatch(/data-sort="(start|lstart)"/);
      expect(html).not.toMatch(/<small class="rk">\d+(st|nd|rd|th)<\/small>/);
    }
    expect(lg).toContain('data-sort="L0.vmg"');
    // The feed race's tables are unchanged.
    expect(startTable(a, null)).toContain('data-sort="s.fin"');
  });

  it('the keys: line, favored end, wind est., "to the line", and no feed or over-early words', () => {
    const k = startKey(a, { scale: { chip: null, info: '' }, log: { boats: 1, spreadM: 0 } });
    const texts = k.chips.map((c) => c.text);
    expect(texts[0]).toBe('Line 200 m');
    expect(texts).toContain('wind est.');
    expect(k.bullets).toContain('Bow numbers: meters to the line, from the log.');
    const all = [k, legsTableKey(a, { places: false }), mapKey(a, { colour: 'leg', log: true })].flatMap((x) => [...x.chips.map((c) => c.text), ...x.bullets]).join(' ');
    expect(all).not.toMatch(/\bfeed\b|\bover early\b|\bOCS\b|\bUTC\b|gibe|colour|favour|behind the line|\bplace\b|tracker/i);
  });
});

describe('the wind caveat', () => {
  // The regatta view's wind chip and its basis (startLine.ts windChip, line.ts windSource), the same on a log.
  it('few tacks on the beats: the wind chip says "est." and how sure, from the steady upwind headings, as on a regatta', () => {
    const lr = logRaceData(RACE, [boat('f1', { boardS: 400, beatM: 600, laps: 1 })]);
    const a = analyzeRace(lr.data, { mapPreMs: LOG_PRE_MS });
    expect(beatTacks(a)).toBeLessThan(3);
    const chip = windChip(a);
    expect(chip.text).toBe(chip.warn ? 'wind est. low' : 'wind est.');
    expect(chip.title).toMatch(new RegExp(`${windSource(a.wind).confidence === 'high' ? 'High' : 'Medium'} confidence\\.$`));
  });

  it('plenty of tacks: no caveat', () => {
    const a = analyzeRace(logRaceData(RACE, [boat('f1', { boardS: 60 })]).data, { mapPreMs: LOG_PRE_MS });
    expect(windChip(a).warn).toBeFalsy();
  });
});

describe('several boats in one start', () => {
  const lr = logRaceData(RACE, [boat('f1', { sail: 'USA 1', alongM: -40, seed: 3 }), boat('f2', { sail: 'USA 2', alongM: 40, behindM: 15, seed: 11, shiftM: 2 })]);
  const a = analyzeRace(lr.data, { mapPreMs: LOG_PRE_MS });

  it('show together: both boats analysed, the line from both their pings', () => {
    expect(a.boats.map((b) => b.sail).sort()).toEqual(['USA 1', 'USA 2']);
    expect(lr.line!.boats).toBe(2);
    const [p1, p2] = ['USA 1', 'USA 2'].map((s) => a.boats.find((b) => b.sail === s)!.start!.linePosPct);
    expect(p1).toBeLessThan(p2);
  });

  it("the telemetry's sampler at a moment: each boat on starboard, heeled, making way up the wind before the gun", () => {
    const rows = readout(a, lr.data, GUN - 1000);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.twaDeg).toBeGreaterThan(0);
      expect(row.heelDeg!).toBeLessThan(0);
      expect(row.vmgKn).toBeGreaterThan(0);
    }
    const r0 = a.boats[0];
    expect(legAt(r0, GUN, GUN - 1)).toBe(-1);
    expect(legAt(r0, GUN, GUN + 4 * 60_000)).toBe(0);
    expect(legAt(r0, GUN, r0.finishMs! + 1)).toBe(a.legs.length);
  });

  it('the telemetry chart: every boat, the legs, the tacks and gybes of the boat picked', () => {
    const s = teleSeries(a, lr.data, GUN - LOG_PRE_MS, scrubWindow(a).t1);
    expect(s.imu).toBe(true);
    expect(s.boats).toHaveLength(2);
    const svg = teleChart(a, s, 'twa', a.boats[0].id, GUN, 720);
    expect(svg).toContain('class="tl-line on"');
    expect(svg).toContain('class="tl-turn tack"');
    expect(svg).toContain('class="tl-turn gybe"');
    expect(svg.match(/class="tl-leg"/g)).toHaveLength(4);
    expect(teleControls('heel', true)).toContain('data-tele="trim"');
    expect(teleControls('sog', false)).not.toContain('data-tele="heel"');
    const tacks = s.boats[0].turns.filter((m) => m.kind === 'tack').length;
    const table = a.boats[0].legs.reduce((n, l) => n + (l?.tacks ?? 0), 0);
    expect(tacks).toBe(table);
    expect(teleKey(a, 'twa', s, a.boats[0].id).chips[0].text).toMatch(/^USA 1: \d+ tacks · \d+ gybes$/);
  });
});
