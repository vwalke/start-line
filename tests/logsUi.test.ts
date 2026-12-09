import { describe, expect, it } from 'vitest';
import { logsPath, parseLogsPath, type LogsView } from '../src/ui/logs/paths';
import { dayHtml, dayLine, daysHtml, doneHtml, errorHtml, loadingHtml, noTimerHtml, pickHtml, progressHtml, readErrorText, reviewHtml, SHARE_LINE, signedOutHtml, SIGNED_OUT_TITLE, uploaderLine, type ReviewModel } from '../src/ui/logs/views';
import { LogsError, uploadErrorText } from '../src/data/logs/api';
import { UNREADABLE } from '../functions/_logs';
import { esc } from '../src/ui/format';
import { knownClass, normalizeSail, sameBoat, validSail } from '../src/data/logs/boat';
import { fromGun, projection, stateAt, thinned } from '../src/data/logs/replay';
import type { DayView } from '../src/data/logs/api';
import type { PayloadTrack } from '../src/data/vkx/compact';
import { trackPoints } from '../functions/_track';
import { TRACK_PATHS } from '../functions/_trackSchema';

const GUN = Date.parse('2026-12-06T18:55:00Z');
const SID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const text = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** Wording the boat-log pages must never use: OCS verdicts, "jibe", gaps or missing data. */
const FORBIDDEN = /\bjibe|\bOCS\b|\bover early|\bearly\b|\bno data\b|\bgaps?\b|\bmissing\b|\bholes?\b|\bcolour|\bcentre/i;

describe('boat-log paths', () => {
  it('parse and format round trip', () => {
    const views: LogsView[] = [{ kind: 'days' }, { kind: 'upload' }, { kind: 'day', dayId: 'AbCdEfGhIj' }, { kind: 'race', dayId: 'AbCdEfGhIj', raceId: 'KlMnOpQrSt' }];
    for (const v of views) expect(parseLogsPath(logsPath(v))).toEqual(v);
    expect(parseLogsPath('/regattas/logs/nope')).toEqual({ kind: 'days' });
    expect(parseLogsPath('/regattas/logs/AbCdEfGhIj/')).toEqual({ kind: 'day', dayId: 'AbCdEfGhIj' });
  });

  it('page views store the paths without ids', () => {
    const point = (p: string) =>
      trackPoints({ sid: SID, dev: 'mobile', th: 'light', auth: 'yes', ev: [{ n: 'theme', p, s: 1, t: 0 }] })?.[0]?.blobs[1];
    expect(TRACK_PATHS).toContain('/regattas/logs');
    expect(point('/regattas/logs')).toBe('/regattas/logs');
    expect(point('/regattas/logs/upload')).toBe('/regattas/logs/upload');
    expect(point('/regattas/logs/AbCdEfGhIj')).toBe('/regattas/logs/day');
    expect(point('/regattas/logs/AbCdEfGhIj/KlMnOpQrSt')).toBe('/regattas/logs/race');
    expect(point('/regattas/logs/AbCdEfGhIj/x')).toBe('other');
  });
});

describe('sail numbers and classes', () => {
  it('tidies a sail number one way everywhere', () => {
    expect(normalizeSail('  usa833 ')).toBe('USA 833');
    expect(normalizeSail('ita   1474')).toBe('ITA 1474');
    expect(validSail('USA 833')).toBe('USA 833');
    expect(validSail('NONE')).toBeNull();
    expect(validSail('<script>1')).toBeNull();
  });
  it('one boat whatever the punctuation; a bare number is a different boat', () => {
    expect(sameBoat('USA 833', 'usa-833')).toBe(true);
    expect(sameBoat('USA 833', '833')).toBe(false);
  });
  it("takes the class list's own spelling", () => {
    expect(knownClass('j70')).toBe('J/70');
    expect(knownClass('Optimist')).toBeNull();
  });
});

describe('boat-log copy', () => {
  const day: DayView = {
    day: { id: 'AbCdEfGhIj', name: 'Annapolis, MD', date: '2026-12-06', dateLabel: 'Sun Dec 6' },
    races: [
      {
        id: 'KlMnOpQrSt',
        gunMs: GUN,
        label: '1:55 PM start',
        fleet: 'J/70',
        boats: [
          { fileId: 'f000000001', sail: 'USA 833', boatClass: 'J/70', by: 'gmail.com', mine: true, second: false, rateHz: 10, gunMs: GUN, t0: GUN, t1: GUN, estimatedEnd: false, url: '/x' },
          { fileId: 'f000000002', sail: 'USA 833', boatClass: 'J/70', by: 'yahoo.com', mine: false, second: true, rateHz: 10, gunMs: GUN, t0: GUN, t1: GUN, estimatedEnd: false, url: '/y' },
          { fileId: 'f000000003', sail: 'USA 101', boatClass: null, by: '', mine: false, second: false, rateHz: 10, gunMs: GUN, t0: GUN, t1: GUN, estimatedEnd: true, url: '/z' },
        ],
      },
    ],
  };
  const review: ReviewModel = {
    fileName: 'usa833.vkx',
    over: 0,
    sail: 'USA 833',
    boatClass: 'J/70',
    races: [
      { gunMs: GUN, endMs: GUN + 3_600_000, estimatedEnd: true, skip: null, include: false, resolved: { gunMs: GUN, date: '2026-12-06', dateLabel: 'Sun Dec 6', day: null, race: null } },
      { gunMs: GUN + 7_200_000, endMs: GUN + 7_500_000, estimatedEnd: false, skip: 'short', include: false, resolved: null },
    ],
  };

  it('days list: "Annapolis, MD · Sun Dec 6 · 3 starts · 5 boats"', () => {
    const item = { id: 'AbCdEfGhIj', name: 'Annapolis, MD', date: '2026-12-06', dateLabel: 'Sun Dec 6', starts: 3, boats: 5 };
    expect(dayLine(item)).toBe('Annapolis, MD · Sun Dec 6 · 3 starts · 5 boats');
    const html = daysHtml({ days: [item], next: null, q: '' });
    expect(text(html)).toContain('Annapolis, MD · Sun Dec 6 · 3 starts · 5 boats');
    expect(html).toContain('Upload a boat log');
    expect(text(html)).toContain('Place names © OpenStreetMap contributors');
  });

  it('day page: "1:55 PM start · 3 boats", the fleet, sail numbers with class and domain, second log, remove on your own', () => {
    const html = dayHtml(day);
    const t = text(html);
    expect(t).toContain('1:55 PM start · 3 boats');
    expect(t).toContain('J/70');
    expect(t).toContain('uploaded by you');
    expect(t).toContain('uploaded by a yahoo.com sailor');
    expect(t).toContain('uploaded by a Recall sailor');
    expect(t).toContain('second log');
    expect(html.match(/data-logs="remove"/g)).toHaveLength(1);
    expect(t).toContain('times EST');
  });

  it("uploader line names a domain only", () => {
    expect(uploaderLine({ mine: false, by: 'gmail.com' })).toBe('uploaded by a gmail.com sailor');
    expect(uploaderLine({ mine: false, by: 'annapolisyc.org' })).toBe('uploaded by an annapolisyc.org sailor');
  });

  it('review: Eastern start times, estimated end, skipped with a switch, the new place, sail and class, and the sharing line', () => {
    const html = reviewHtml(review);
    const t = text(html).replace(/\s/g, ' ');
    expect(t).toContain('1:55 PM EST start');
    expect(t).toContain('estimated end');
    expect(t).toContain('a new place, named after upload');
    expect(t).toContain('Skipped: under 10 minutes logged after the start.');
    expect(html).toMatch(/role="switch"[^>]*data-gun="\d+"/);
    expect(t).toContain('Include anyway');
    expect(html).toContain('name="sail" value="USA 833"');
    expect(html).toMatch(/<option value="J\/70" selected>/);
    expect(t).toContain(SHARE_LINE);
    expect(SHARE_LINE).toBe('Shared with signed-in Recall users. Shown with your email domain only.');
    expect(t).toContain('Upload 1 start');
  });

  it('signed out: the short card, with sign-in when it is on', () => {
    expect(signedOutHtml(true)).toContain(SIGNED_OUT_TITLE);
    expect(SIGNED_OUT_TITLE).toBe('Boat logs are for signed-in sailors');
    expect(signedOutHtml(true)).toContain('data-logs="signin"');
    expect(signedOutHtml(false)).not.toContain('data-logs="signin"');
  });

  it('never uses OCS, "early", "jibe", gap or missing-data wording, or British spelling, anywhere', () => {
    const all = [
      daysHtml({ days: [], next: null, q: '' }),
      daysHtml({ days: [{ id: 'AbCdEfGhIj', name: 'Annapolis, MD', date: '2026-12-06', dateLabel: 'Sun Dec 6', starts: 1, boats: 1 }], next: '2026-12-01', q: 'ann' }),
      dayHtml(day),
      dayHtml({ ...day, races: [] }),
      reviewHtml({ ...review, over: 2, sailError: "Type the boat's sail number, like USA 833.", error: 'x' }),
      pickHtml(),
      pickHtml({ busy: 'Reading the log…', error: 'y' }),
      noTimerHtml('a.vkx'),
      progressHtml([{ gunMs: GUN, state: 'uploading' }, { gunMs: GUN, state: 'failed', message: 'z' }]),
      doneHtml({ sail: 'USA 833', done: [], failed: [] }),
      signedOutHtml(true),
      signedOutHtml(false),
      doneHtml({ sail: 'USA 833', done: [], failed: [{ gunMs: GUN, state: 'failed', message: UNREADABLE }] }),
      errorHtml('Boat logs are unavailable right now. Try again in a minute.'),
      loadingHtml(),
    ].map(text);
    for (const t of all) expect(t).not.toMatch(FORBIDDEN);
  });

  const pages = (): [string, string][] => [
    ['days', daysHtml({ days: [], next: null, q: '' })],
    ['day', dayHtml(day)],
    ['pick', pickHtml()],
    ['review', reviewHtml(review)],
    ['no timer', noTimerHtml('a.vkx')],
    ['progress', progressHtml([{ gunMs: GUN, state: 'uploading' }])],
    ['done', doneHtml({ sail: 'USA 833', done: [], failed: [] })],
    ['signed out', signedOutHtml(true)],
    ['error', errorHtml('x')],
    ['loading', loadingHtml()],
  ];

  it('every page starts with the way back to the regattas', () => {
    for (const [name, html] of pages()) {
      const crumbs = html.trimStart();
      expect(crumbs.startsWith('<nav class="logs-crumbs" aria-label="Breadcrumb">'), name).toBe(true);
      expect(crumbs, name).toMatch(/^<nav[^>]*><ol><li><a href="\/regattas" class="logs-crumb-home">.*?Regattas<\/a><\/li>/);
      // Leaving for the regattas is a real page load, not a boat-log move.
      expect(crumbs.match(/<a href="\/regattas" class="logs-crumb-home">/)?.[0], name).not.toContain('data-logs-nav');
    }
    expect(text(dayHtml(day))).toContain('Regattas › Boat logs › Annapolis, MD');
  });

  it('captions are one short line; the explaining sits in a closed "How to read this"', () => {
    for (const html of [daysHtml({ days: [], next: null, q: '' }), pickHtml(), noTimerHtml('a.vkx')]) {
      expect(html).toContain('<details class="info"><summary>');
      expect(html).not.toContain('<details class="info" open');
      for (const m of html.matchAll(/<section class="logs-head">[\s\S]*?<p>([\s\S]*?)<\/p>/g)) expect(text(m[1]).length).toBeLessThanOrEqual(60);
    }
  });

  it('failures read as plain English, never an internal reason', () => {
    expect(readErrorText('a.vkx', 'not-vkx')).toBe("“a.vkx” isn't a Vakaros .vkx log.");
    expect(readErrorText('a.vkx', 'empty')).toMatch(/no GPS positions/);
    expect(readErrorText('a.vkx')).toMatch(/^Couldn't read “a.vkx”\./);
    expect(uploadErrorText(new LogsError(UNREADABLE, 422, 'unreadable'))).toBe(UNREADABLE);
    expect(uploadErrorText(new LogsError('Recall answered 502.', 502, 'error'))).not.toMatch(/502/);
    expect(uploadErrorText(new Error('Bad header length'))).not.toMatch(/header/i);
    const done = doneHtml({ sail: 'USA 833', done: [], failed: [{ gunMs: GUN, state: 'failed', message: UNREADABLE }] });
    expect(text(done)).toContain('Nothing was uploaded');
    expect(done).toContain(esc(UNREADABLE));
  });

  it('a file with no start timer says so calmly', () => {
    const t = text(noTimerHtml('a.vkx'));
    expect(t).toContain("doesn't have a start from the Vakaros timer, so Recall can't sort it into races yet");
  });
});

describe('replay math', () => {
  const tr = {
    header: {} as PayloadTrack['header'],
    t: Float64Array.from([0, 1000, 2000]),
    lat: Float64Array.from([10, 10.001, 10.002]),
    lon: Float64Array.from([20, 20, 20.001]),
    sog: Float32Array.from([4, 6, 8]),
    cog: Float32Array.from([350, 10, 90]),
    heading: null,
    heel: null,
    pitch: null,
  } satisfies PayloadTrack;

  it('interpolates between fixes and holds at the ends, so every boat always shows', () => {
    const mid = stateAt(tr, 500);
    expect(mid.lat).toBeCloseTo(10.0005, 6);
    expect(mid.sog).toBeCloseTo(5, 6);
    expect(mid.hdg).toBeCloseTo(0, 6);
    expect(stateAt(tr, -60_000)).toMatchObject({ lat: 10, sog: 4, hdg: 350 });
    expect(stateAt(tr, 60_000)).toMatchObject({ lat: 10.002, sog: 8, hdg: 90 });
  });

  it('projects north up and fits the box', () => {
    const p = projection([tr], { width: 400, maxHeight: 400, pad: 20 });
    const [, ySouth] = p.xy(10, 20);
    const [, yNorth] = p.xy(10.002, 20);
    expect(yNorth).toBeLessThan(ySouth);
    for (let i = 0; i < 3; i++) {
      const [x, y] = p.xy(tr.lat[i], tr.lon[i]);
      expect(x).toBeGreaterThanOrEqual(19.9);
      expect(x).toBeLessThanOrEqual(380.1);
      expect(y).toBeGreaterThanOrEqual(19.9);
      expect(y).toBeLessThanOrEqual(p.height - 19.9);
    }
  });

  it('thins long tracks keeping both ends', () => {
    const idx = thinned(10_001, 1_000);
    expect(idx[0]).toBe(0);
    expect(idx.at(-1)).toBe(10_000);
    expect(idx.length).toBeLessThanOrEqual(1_002);
  });

  it('says the time from the gun', () => {
    expect(fromGun(GUN - 270_000, GUN)).toBe('4:30 before the start');
    expect(fromGun(GUN + 3_725_000, GUN)).toBe('1:02:05 after the start');
    expect(fromGun(GUN, GUN)).toBe('At the start');
  });
});
