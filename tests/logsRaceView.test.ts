/**
 * A boat-log start in the regatta race view (ui/app.ts in its boat-log mode): the worker's place-free analysis
 * (analysis/logRace.ts), and what the shared cards, tables and charts show from it. On synthetic logs
 * (tests/logsRaceHelpers.ts): never a place, never over early, distances to the line unsigned, times in Eastern, and a
 * card a log can't fill left off rather than drawn empty.
 */
import { describe, expect, it } from 'vitest';
import { analyzeLogRace } from '../src/analysis/logRace';
import { logCrossings, startSogSeries } from '../src/analysis/startSog';
import type { PayloadTrack } from '../src/data/vkx/compact';
import type { LogBoatInput } from '../src/data/logs/race';
import { boatList } from '../src/ui/boats';
import { mapKey, raceNotesKey, startKey } from '../src/ui/captions';
import { boatColor, scrubFrame, scrubPoints, startSnapshot, trackMap } from '../src/ui/charts';
import { findingsList } from '../src/ui/boats';
import { gunReadoutHtml } from '../src/ui/gunReadout';
import { laneScrub } from '../src/ui/laneSnapshots';
import { laneScrubHtml } from '../src/ui/laneSnapshotsView';
import { mapTipLines } from '../src/ui/mapPoints';
import { logCards, logSummaryHtml, raceCrumbsHtml } from '../src/ui/logs/views';
import { createNav, onPath } from '../src/ui/nav';
import { scrubLabel } from '../src/ui/scrub';
import { colourControls } from '../src/ui/speed';
import { startSogKey } from '../src/ui/startSog';
import { startPngSvg } from '../src/ui/startPng';
import { legsNotesHtml, legsTable, startNotesHtml, startTable } from '../src/ui/table';
import { buildCoach, coachRaw, type CoachModel } from '../src/analysis/coach';
import { ladderReader } from '../src/analysis/coach/ladderNow';
import type { RaceAnalysis } from '../src/analysis/types';
import { coachRace, fixtureRace } from './helpers';
import { GUN, synthLog } from './logsRaceHelpers';

const RACE = { gunMs: GUN, label: '1:15 PM start', fleet: 'J/70', place: 'Annapolis, MD' };
const boat = (id: string, o: NonNullable<Parameters<typeof synthLog>[0]> & { sail: string; name?: string }): LogBoatInput => ({
  id,
  sail: o.sail,
  name: o.name ?? null,
  boatClass: 'J/70',
  track: synthLog(o),
});

/** A log cut off `ms` after the gun (its sailor stopped recording early), and with no RACE_END press. */
function cut(tr: PayloadTrack, ms: number): PayloadTrack {
  const n = tr.t.findIndex((t) => t > GUN + ms);
  const out = { ...tr, header: { ...tr.header, timers: tr.header.timers.filter((x) => x.type !== 4) } } as PayloadTrack;
  for (const [k, v] of Object.entries(tr)) if (ArrayBuffer.isView(v)) (out as unknown as Record<string, unknown>)[k] = (v as Float64Array).slice(0, n);
  return out;
}

// Three boats, one 5 m past the line at the gun, one by its name only.
const FLEET = [
  boat('a', { sail: 'USA 1', name: 'Wild Goose', alongM: -60, behindM: 8, seed: 3 }),
  boat('b', { sail: 'USA 2', alongM: 0, behindM: 15, seed: 5 }),
  boat('c', { sail: '', name: 'Sea Biscuit', alongM: 60, behindM: -5, seed: 9 }),
];
const { analysis: a, line } = analyzeLogRace(RACE, FLEET);
const over = a.boats.find((b) => b.name === 'Sea Biscuit')!;
const words = (k: { chips: { text: string }[]; bullets: string[] }): string => [...k.chips.map((c) => c.text), ...k.bullets].join(' ');
/** A table's body rows, each as its cells' text. */
const rows = (html: string): string[][] =>
  [...html.matchAll(/<tr data-id[^>]*>([^]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([^]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]+>/g, '').trim()));

describe('the analysis a log start is shown from: no places, never over', () => {
  it('no finish, start or rounding places, and nobody called over, though one boat is past the line by its track', () => {
    expect(over.start!.dtlM).toBeLessThan(-2);
    for (const b of a.boats) {
      expect(b.finishPos).toBeNull();
      expect(b.start!.startPlace).toBeNull();
      expect(b.start!.over).toBe(false);
      expect(b.start!.ocs).toBe(false);
      expect(b.legs.every((l) => l == null || l.rankAtEnd == null)).toBe(true);
    }
    expect(a.meta.results).toBeUndefined();
  });

  it('findings without a winner, a best or worst start, places gained, or over-early words', () => {
    const text = a.findings.map((f) => f.text).join(' ');
    expect(a.findings.some((f) => f.compare)).toBe(false);
    expect(text).not.toMatch(/winner|places? after|\bOCS\b|over early|best start|worst start|\d(st|nd|rd|th)\b/i);
    // The line's favored end, with a pinged line; the wind.
    expect(a.findings.some((f) => f.kind === 'line')).toBe(true);
    expect(a.findings.some((f) => f.kind === 'wind')).toBe(true);
    expect(findingsList(a.findings, null)).not.toContain('start-cmp');
  });

  it('notes in a log’s words: legs from the turns, never a feed, tracker or committee-boat finish', () => {
    const k = raceNotesKey(a);
    expect(k.chips.map((c) => c.text)).toContain('legs from the turns');
    expect(words(k) + a.notes.map((n) => n.text).join(' ')).not.toMatch(/\bfeed\b|tracker|committee boat|not racing/i);
    expect(k.chips.some((c) => c.text === 'legs from the turns' && c.warn)).toBe(false);
  });

  it('no pinged line: nothing about the line in the findings, and the stand-in line not drawn', () => {
    const r = analyzeLogRace(RACE, [{ ...FLEET[0], track: synthLog({ sail: 'USA 1', pings: false, seed: 3 }) }]);
    expect(r.line).toBeNull();
    expect(r.analysis.findings.some((f) => f.kind === 'line')).toBe(false);
    expect(trackMap(r.analysis, null, null, { noLine: true })).not.toContain('class="startline"');
  });
});

describe('which cards a log start shows', () => {
  it('a pinged line and timed legs: the start chart, Start Playback, both tables; never Rounding & Finish Positions', () => {
    expect(logCards(a, !!line)).toEqual({ start: true, playback: true, startTable: true, legs: true, places: false });
  });

  it('no line: the start chart, Start Playback and the start table are left off', () => {
    const c = logCards(a, false);
    expect([c.start, c.playback, c.startTable]).toEqual([false, false, false]);
  });

  it('logs cut short with no leg completed (the demo day): no legs table, rather than one of "—"', () => {
    const r = analyzeLogRace(RACE, FLEET.map((b) => ({ ...b, track: cut(b.track, 3 * 60_000) })));
    expect(r.analysis.boats.every((b) => b.legs.every((l) => l == null))).toBe(true);
    expect(logCards(r.analysis, !!r.line).legs).toBe(false);
  });

  it('the tables it does show: no Fin, start place or Rank, To line unsigned, and no row of only "—"', () => {
    const st = startTable(a, null, null, { places: false });
    const lg = legsTable(a, null, null, { places: false });
    for (const html of [st, lg]) {
      expect(html).not.toMatch(/data-sort="(s\.)?fin"|>Rank<|aria-label="best"|aria-label="worst"/);
      for (const r of rows(html)) expect(r.slice(1).some((c) => c !== '—' && c !== '')).toBe(true);
    }
    const overRow = rows(st).find((r) => r[0] === 'Sea Biscuit')!;
    expect(Number(overRow[1])).toBeGreaterThan(0);
    const notes = startNotesHtml(a, false, { places: false }) + legsNotesHtml(a, false, { places: false });
    expect(notes).not.toMatch(/place|Rank:|behind|\bfeed\b/i);
  });
});

describe('the shared controls and keys on a log start', () => {
  it('the boat list: each boat by its label, no place, DNF or not-racing group', () => {
    const html = boatList(a, null, false, { places: false });
    for (const l of ['Wild Goose (USA 1)', 'USA 2', 'Sea Biscuit']) expect(html).toContain(`>${l}</b>`);
    expect(html).not.toMatch(/class="pos"|DNF|not racing|Not racing|#/);
    // The regatta view's list is unchanged.
    expect(boatList(a, null)).toContain('class="pos"');
  });

  it('track colors: no Gain/loss (places), and Rank only when a leg was timed', () => {
    const log = colourControls('leg', 'leg', null, 'all', 'leg', ['leg', 'rank', 'sog', 'vmg']);
    expect(log).not.toContain('data-colour="gain"');
    expect(log).toContain('data-colour="vmg"');
    expect(colourControls('leg', 'leg', null)).toContain('data-colour="gain"');
  });

  it('the map key: every track a Vakaros log, no per-boat "from boat log" chips, no place in the hover', () => {
    const k = mapKey(a, { colour: 'leg', log: true });
    expect(words(k)).toContain("Each track is that boat's own Vakaros log");
    expect(words(k)).not.toMatch(/from boat log|\bplaces?\b|tracker|\bfeed\b/i);
    expect(words(mapKey(a, { colour: 'leg' }))).toMatch(/\bplace\b/);
  });

  it('the start key: "to the line", and the line from the boats’ pings with a caveat when they disagree', () => {
    const k = startKey(a, { scale: { chip: null, info: '' }, log: { boats: 3, spreadM: 24 } });
    expect(k.chips.map((c) => c.text)).toEqual(expect.arrayContaining(["line from 3 boats' pings", 'pinged ends 24 m apart']));
    expect(words(k)).not.toMatch(/behind/);
  });

  it('Start Speed Control: a crossing dot only after the gun and only across a pinged line; no dot, no dot legend', () => {
    const s = startSogSeries(a, 60);
    const shown = logCrossings(s, true);
    expect(shown.boats.find((b) => b.id === over.id)!.cross).toBeNull();
    expect(shown.boats.filter((b) => b.cross).every((b) => b.cross!.tS >= 0)).toBe(true);
    const none = logCrossings(s, false);
    expect(none.boats.every((b) => b.cross == null)).toBe(true);
    expect(words(startSogKey(none, 60))).not.toMatch(/crossed the line|Dot:/);
  });

  it('Start Playback: no place to windward under the map', () => {
    const me = a.boats[1].id;
    const log = laneScrub(a, { me, places: false });
    for (const s of [-60, 0, 60]) expect(log.frame(s).caption).not.toMatch(/≈|\bof \d/);
    expect(laneScrub(a, { me }).frame(0).caption).toMatch(/≈ \d of \d/);
  });

  it('the start picture: distances unsigned, the boat by its label', () => {
    const { svg } = startPngSvg(a, over.id, 'boat', { event: 'Annapolis, MD · Sun Nov 15', division: 'J/70', race: '1:15 PM start', unsigned: true }, '');
    expect(svg).toContain('Sea Biscuit at the gun');
    expect(svg).not.toMatch(/#Sea|behind|>\s*[-−]\d+(\.\d)? m</);
  });
});

describe('never a signed distance to the line on a log start', () => {
  // A distance in meters with a sign in front ("-5.0 m", "−5 m", "+3 m"), which would read as over (or not) the line.
  const SIGNED_M = /(^|[^\w.])[-−+]\s?\d+(\.\d+)?\s?m\b/;
  /** A cell's text, a lone signed number ("-5.0"). */
  const SIGNED_CELL = /^[-−+]\d/;

  it('the start table: every cell unsigned, however it is sorted', () => {
    for (const key of [null, 'ours', 'late', 'pos']) {
      const html = startTable(a, null, key ? { key, dir: 'asc' } : null, { places: false });
      for (const r of rows(html)) for (const c of r) expect(c).not.toMatch(SIGNED_CELL);
      expect(html).not.toMatch(SIGNED_M);
    }
  });

  it('the gun readout of every boat, the boat past the line too', () => {
    for (const b of a.boats) {
      const html = gunReadoutHtml(a, b.id, { log: { line: true } });
      expect(html).not.toMatch(/<dd>[-−+]/);
      expect(html).not.toMatch(SIGNED_M);
    }
  });

  it('the start chart, the start picture and the start keys', () => {
    const svg = startSnapshot(a, over.id, undefined, 'boat', { names: 'all', unsigned: true });
    expect(svg).not.toMatch(SIGNED_M);
    expect(svg).not.toMatch(/behind|over early|\bOCS\b/i);
    const png = startPngSvg(a, over.id, 'boat', { event: 'x', division: '', race: 'y', unsigned: true }, '').svg;
    expect(png).not.toMatch(SIGNED_M);
    const k = startKey(a, { scale: { chip: null, info: '' }, log: { boats: 3, spreadM: 0 } });
    expect(words(k)).not.toMatch(SIGNED_M);
    expect(words(k)).not.toMatch(/behind/);
  });

  it('Start Playback, at every moment around the gun', () => {
    const L = laneScrub(a, { me: over.id, places: false });
    for (const s of [-60, -10, 0, 10, 60]) {
      // What reads on screen: the text and the hover titles (not the markup's class names).
      const text = laneScrubHtml(a, L, s).replace(/<[^>]+>/g, ' ');
      expect(text).not.toMatch(SIGNED_M);
      expect(text).not.toMatch(/over early|\bOCS\b|cleared/i);
    }
    // Every boat named, the name-only one by its name.
    expect(laneScrubHtml(a, L, 0)).toContain('<title>Sea Biscuit');
    expect(laneScrubHtml(a, L, 0)).not.toContain('<title></title>');
  });

  it('the map tips at the gun: time, speed, course, heel, leg; nothing about the line', () => {
    const f = scrubFrame(a, null, null, { colour: 'boat' }, { t: GUN, win: [GUN - 60_000, GUN], trailMs: 120_000 });
    const p = scrubPoints(f);
    expect(p.dots.length).toBe(3);
    for (let d = 0; d < p.dots.length; d++) {
      const lines = mapTipLines(a, p, { kind: 'dot', d }).join(' ');
      expect(lines).not.toMatch(SIGNED_M);
      expect(lines).not.toMatch(/\bline\b|place/i);
    }
  });
});

describe('the map on a log start: each boat told apart', () => {
  it('Color: Boat draws each track, trail and hull in that boat’s list color', () => {
    const f = scrubFrame(a, null, null, { colour: 'boat' }, { t: GUN, win: [GUN - 60_000, GUN], trailMs: 120_000 });
    const cols = a.boats.map((b) => boatColor(b, a.boats.length));
    expect(new Set(cols).size).toBe(3);
    for (const c of cols) expect(f.dots).toContain(c);
    expect(new Set(f.trails.map((t) => t.stroke))).toEqual(new Set(cols));
    const map = trackMap(a, null, null, { colour: 'boat' });
    for (const c of cols) expect(map).toContain(`stroke="${c}"`);
  });

  it('each hull labeled with its boat at the scrubber’s time', () => {
    const f = scrubFrame(a, null, null, { colour: 'boat' }, { t: GUN, win: [GUN - 60_000, GUN], trailMs: 120_000 });
    for (const l of ['USA 1', 'USA 2', 'Sea Biscuit']) expect(f.dots).toContain(`>${l}<`);
  });

  it('Boat is the logs’ alone: the regatta view’s Color control never offers it', () => {
    expect(colourControls('leg', 'leg', null)).not.toContain('data-colour="boat"');
    expect(colourControls('boat', 'leg', null, 'all', 'leg', ['boat', 'leg', 'sog', 'vmg'])).toMatch(/data-colour="boat" aria-pressed="true"/);
  });

  it('the key: no "one leg" chip; legs from the turns when there are several', () => {
    const cut3 = analyzeLogRace(RACE, FLEET.map((b) => ({ ...b, track: cut(b.track, 3 * 60_000) }))).analysis;
    if (cut3.legs.length === 1) expect(mapKey(cut3, { colour: 'boat', log: true }).chips.map((c) => c.text)).not.toContain('one leg');
    expect(mapKey(a, { colour: 'boat', log: true }).chips.map((c) => c.text)).toContain('legs from the turns');
  });
});

describe('the wind ladder on the Race Viewer: a log start draws it as a regatta does', () => {
  /**
   * The rungs' labels every 20 s from the gun, each boat selected in turn (the app's ladderAt: coach/ladderNow.ts),
   * until both a "Leader" and a "… behind" have been drawn.
   */
  function labels(ra: RaceAnalysis, m: CoachModel): string[] {
    const read = ladderReader(ra, m);
    const out: string[] = [];
    const done = () => out.includes('Leader') && out.some((x) => / behind$/.test(x));
    for (let t = ra.meta.gunMs + 30_000; t < m.endMs && !done(); t += 20_000) {
      for (const b of ra.boats) {
        const f = scrubFrame(ra, b.id, null, {}, { t, win: [t - 120_000, t], trailMs: 120_000, ladder: read(t) });
        for (const d of f.rungs) if (d.label) out.push(d.label.text);
      }
    }
    return out;
  }

  it('a log start: the leader’s rung and the selected boat’s distance behind it', () => {
    const r = analyzeLogRace(RACE, FLEET);
    const raw = coachRaw(r.analysis, r.data);
    const m = buildCoach(r.analysis, raw.wind, raw.crossMs, raw.zones ?? null, raw.heel ?? null, raw.turns ?? null, raw.overStart ?? null)!;
    expect(m).toBeTruthy();
    const l = labels(r.analysis, m);
    expect(l).toContain('Leader');
    expect(l.some((x) => / behind$/.test(x))).toBe(true);
    // Never over early on the ladder either.
    expect(l.join(' ')).not.toMatch(/over early|\bOCS\b/i);
  });

  it('the regatta view: the same rungs, unchanged', () => {
    const { a: ra, m } = coachRace(fixtureRace());
    const l = labels(ra, m);
    expect(l).toContain('Leader');
    expect(l.some((x) => / behind$/.test(x))).toBe(true);
  });
});

describe('the page around it', () => {
  it('the title line: the gun in Eastern time with its zone, never UTC', () => {
    const html = logSummaryHtml(RACE, { name: 'Annapolis, MD', dateLabel: 'Sun Nov 15' }, 3, a.legs.length);
    expect(html).toContain('gun 1:15:00 PM EST');
    expect(html).toContain('3 boats · 4 legs');
    expect(html).not.toMatch(/UTC|GMT|\dZ\b|\(local\)/);
    // The scrubber's clock is Eastern too (the race's offset at the gun).
    expect(scrubLabel(GUN + 90_000, a)).toBe('13:16:30 · gun +1:30');
  });

  it('the breadcrumb back to the day: plain links (the lists are another page)', () => {
    const html = raceCrumbsHtml({ day: { id: 'AbCdEfGhIj', name: 'Annapolis, MD', date: '2026-11-15', dateLabel: 'Sun Nov 15' } }, '1:15 PM start');
    expect(html).toContain('href="/regattas/logs/AbCdEfGhIj">Annapolis, MD · Sun Nov 15</a>');
    expect(html).not.toContain('data-logs-nav');
  });

  it('links keep the start’s own path: tab, boat and moment in the query and hash, never /regattas/start', () => {
    const path = '/regattas/logs/AbCdEfGhIj/KlMnOpQrSt';
    expect(onPath('https://x.invalid/regattas/start?boat=a&t=-30#race', path)).toBe(`${path}?boat=a&t=-30#race`);
    const written: string[] = [];
    let href = `https://recall.test${path}`;
    const h = { state: null, pushState: (_: unknown, __: string, u?: string | null) => written.push(`push ${u}`), replaceState: (_: unknown, __: string, u?: string | null) => written.push(`replace ${u}`) };
    const nav = createNav({ history: h, href: () => href, path });
    href = `https://recall.test${path}?t=12#race`;
    nav.write(href);
    expect(written).toEqual([`replace ${path}?t=12#race`]);
  });
});
