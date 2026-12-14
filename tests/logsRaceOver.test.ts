/**
 * The boat-log race view never reads as early or over (a log has no race committee call), and the review follow-ups
 * around it: a boat 5 m past the line at the gun among three (tests/logsRaceHelpers.ts), unsigned distances, Late only
 * for a boat short of the line, no best/worst marks or Rank without places, the load note, and no no-data copy.
 */
import { describe, expect, it } from 'vitest';
import { analyzeRace } from '../src/analysis/analyze';
import { startSogSeries } from '../src/analysis/startSog';
import { logRaceData, type LogBoatInput } from '../src/data/logs/race';
import { startSnapshot } from '../src/ui/charts';
import { startKey } from '../src/ui/captions';
import { gunReadoutHtml } from '../src/ui/gunReadout';
import { loadNote } from '../src/ui/logs/views';
import { startSogChart } from '../src/ui/startSog';
import { sortTable, startTable, startTableKey, legsTable, toggleSort } from '../src/ui/table';
import { GUN, synthLog } from './logsRaceHelpers';

const RACE = { gunMs: GUN, label: '1:15 PM start', fleet: null, place: 'Annapolis, MD' };
const boat = (id: string, o: NonNullable<Parameters<typeof synthLog>[0]> & { sail: string }): LogBoatInput => ({ id, sail: o.sail, boatClass: 'J/70', track: synthLog(o) });

const lr = logRaceData(RACE, [
  boat('a', { sail: 'USA 1', alongM: -60, behindM: 8, seed: 3 }),
  boat('b', { sail: 'USA 2', alongM: 0, behindM: 15, seed: 5 }),
  boat('c', { sail: 'USA 3', alongM: 60, behindM: -5, seed: 9 }),
]);
const a = analyzeRace(lr.data);
const over = a.boats.find((b) => b.sail === 'USA 3')!;
const titleOf = (svg: string, sail: string): string => svg.match(new RegExp(`<title>#?${sail}:[^<]*</title>`))?.[0] ?? '';
const rowOf = (html: string, id: string): string => html.match(new RegExp(`<tr data-id="${id}"[^]*?</tr>`))?.[0] ?? '';

describe('a boat past the line at the gun, on the boat-log path', () => {
  it('is past the line by its track, and never called over', () => {
    expect(over.start!.dtlM).toBeLessThan(-2);
    expect(over.start!.over).toBe(false);
  });

  it('the start chart: unsigned meters to the line, never "behind" or "late" for it', () => {
    const svg = startSnapshot(a, null, undefined, 'boat', { unsigned: true });
    expect(svg).not.toMatch(/behind/);
    const t = titleOf(svg, 'USA 3');
    expect(t).toMatch(/m to the line/);
    expect(t).not.toMatch(/late/);
    expect(svg).not.toMatch(/>\s*[-−]\d+(\.\d)? m</);
    // A boat short of the line still has its Late.
    expect(titleOf(svg, 'USA 2')).toMatch(/s late/);
  });

  it('the gun readout (the regatta view\'s, its log variant): the distance unsigned as "To line", no Late', () => {
    const html = gunReadoutHtml(a, over.id, { log: { line: true } });
    const to = html.match(/<dt>To line<\/dt><dd>([^<]*)<\/dd>/)!;
    expect(Number(to[1].replace(' m', ''))).toBeGreaterThan(0);
    expect(html).not.toMatch(/Dist\. to line|<dt>Late<\/dt>|−/);
    expect(html).toContain('USA 3 at the gun');
    expect(html).not.toContain('#USA 3');
    const b2 = a.boats.find((b) => b.sail === 'USA 2')!;
    expect(gunReadoutHtml(a, b2.id, { log: { line: true } })).toMatch(/<dt>Late<\/dt><dd>\d+\.\d s<\/dd>/);
    // No pinged line: no distance or Late at all, the rest stays.
    const none = gunReadoutHtml(a, b2.id, { log: { line: false } });
    expect(none).toContain('<dt>SOG</dt>');
    expect(none).not.toMatch(/To line|Late|Dist\./);
    // The regatta view's own readout is unchanged.
    expect(gunReadoutHtml(a, over.id)).toMatch(/<dt>Dist\. to line<\/dt><dd>-\d/);
  });

  it('the start table: To line unsigned, Late empty for it, no ▲ / ▼ and no Rank however sorted', () => {
    for (const key of [null, 'late', 'ours', 'speed']) {
      const sort = key ? toggleSort(a, null, key, { places: false }) : null;
      const html = startTable(a, null, sort, { places: false });
      expect(html).not.toMatch(/▲|▼|aria-label="best"|aria-label="worst"/);
      expect(html).not.toMatch(/>Rank</);
      expect(html).not.toMatch(/behind|−\d|>-\d/);
      const cells = [...rowOf(html, over.id).matchAll(/<td[^>]*>([^]*?)<\/td>/g)].map((m) => m[1]);
      // Boat, To line, Late, …
      expect(Number(cells[1])).toBeGreaterThan(0);
      expect(cells[2]).toBe('');
    }
    const legs = legsTable(a, null, toggleSort(a, null, 'L0.vmg', { places: false }), { places: false });
    expect(legs).not.toMatch(/▲|▼|>Rank</);
  });

  it('the start keys say "to the line", never "behind"', () => {
    const words = [startKey(a, { scale: { chip: null, info: '' }, log: { boats: 3, spreadM: 0 } }), startTableKey(a, { places: false })].flatMap((k) => [...k.chips.map((c) => c.text), ...k.bullets]).join(' ');
    expect(words).not.toMatch(/behind/);
  });

  it('sorting knows the log variant’s columns', () => {
    expect(sortTable(a, 'ours', { places: false })).toBe('start');
    expect(sortTable(a, 's.fin', { places: false })).toBeNull();
    expect(sortTable(a, 's.fin')).toBe('start');
  });
});

describe('the full view is unchanged', () => {
  it('signed DTL, "behind", Late for every boat, and the best / worst marks', () => {
    const svg = startSnapshot(a, null);
    expect(titleOf(svg, 'USA 3')).toMatch(/m behind/);
    const html = startTable(a, null);
    expect(html).toContain('data-sort="s.fin"');
    expect(rowOf(html, over.id)).toMatch(/>−?-?\d+\.\d</);
    expect(startTable(a, null, toggleSort(a, null, 'speed'))).toMatch(/>Rank</);
  });
});

describe('logs that fail to load', () => {
  it('one plain line, with the count', () => {
    expect(loadNote(0, 4)).toBeNull();
    expect(loadNote(1, 4)).toBe("Couldn't load 1 of 4 logs.");
    expect(loadNote(2, 3)).toBe("Couldn't load 2 of 3 logs.");
    for (const n of [1, 2, 3]) expect(loadNote(n, 4)).not.toMatch(/gap|hole|no data|missing/i);
  });
});

describe('speed through the start on the log page', () => {
  it('never shows the no-data copy: the log page passes an empty state', () => {
    const series = startSogSeries(a, 60);
    expect(startSogChart(a, null, 60, { empty: '' }, { ...series, boats: [] })).toBe('');
    expect(startSogChart(a, null, 60, { empty: '' }, series)).not.toMatch(/no (speed )?data/i);
    // The full view keeps its own line.
    expect(startSogChart(a, null, 60, {}, { ...series, boats: [] })).toMatch(/No speed data/);
  });
});
