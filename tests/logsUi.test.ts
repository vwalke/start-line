import { describe, expect, it } from 'vitest';
import { logsPath, parseLogsPath, type LogsView } from '../src/ui/logs/paths';
import { dayHtml, dayLine, daysHtml, doneHtml, errorHtml, loadingHtml, MINE_EMPTY, mineHtml, mineLoadingHtml, noTimerHtml, pickHtml, progressHtml, readErrorText, reviewHtml, SHARE_LINE, signedOutHtml, SIGNED_OUT_TITLE, uploadedLine, uploaderLine, type ReviewModel } from '../src/ui/logs/views';
import type { MyFile } from '../src/data/logs/api';
import { classDims, kiteOf, CLASS_LIST } from '../src/data/classes';
import { LogsError, uploadErrorText } from '../src/data/logs/api';
import { UNREADABLE } from '../functions/_logs';
import { esc } from '../src/ui/format';
import { boatLabel, checkBoat, knownClass, normalizeSail, replacesBoat, sameBoat, validBoatName, validSail } from '../src/data/logs/boat';
import { areaOf, markArea } from '../src/areas';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
    const views: LogsView[] = [{ kind: 'days' }, { kind: 'upload' }, { kind: 'mine' }, { kind: 'day', dayId: 'AbCdEfGhIj' }, { kind: 'race', dayId: 'AbCdEfGhIj', raceId: 'KlMnOpQrSt' }];
    for (const v of views) expect(parseLogsPath(logsPath(v))).toEqual(v);
    expect(logsPath({ kind: 'mine' })).toBe('/regattas/logs/mine');
    expect(parseLogsPath('/regattas/logs/mine/')).toEqual({ kind: 'mine' });
    expect(parseLogsPath('/regattas/logs/nope')).toEqual({ kind: 'days' });
    expect(parseLogsPath('/regattas/logs/AbCdEfGhIj/')).toEqual({ kind: 'day', dayId: 'AbCdEfGhIj' });
  });

  it('page views store the paths without ids', () => {
    const point = (p: string) =>
      trackPoints({ sid: SID, dev: 'mobile', th: 'light', auth: 'yes', ev: [{ n: 'theme', p, s: 1, t: 0 }] })?.[0]?.blobs[1];
    expect(TRACK_PATHS).toContain('/regattas/logs');
    expect(point('/regattas/logs')).toBe('/regattas/logs');
    expect(point('/regattas/logs/upload')).toBe('/regattas/logs/upload');
    expect(point('/regattas/logs/mine')).toBe('/regattas/logs/mine');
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
    expect(sameBoat({ sail: 'USA 833' }, { sail: 'usa-833' })).toBe(true);
    expect(sameBoat({ sail: 'USA 833' }, { sail: '833' })).toBe(false);
  });
  it('a boat with no sail number is its name, whatever the case or spacing; with one, the sail number decides', () => {
    expect(sameBoat({ sail: '', name: 'Rhumb  Line' }, { sail: '', name: 'rhumb line' })).toBe(true);
    expect(sameBoat({ sail: '', name: 'Kestrel' }, { sail: '', name: 'Rhumb Line' })).toBe(false);
    expect(sameBoat({ sail: 'USA 833', name: 'Kestrel' }, { sail: 'USA 833', name: 'Rhumb Line' })).toBe(true);
    expect(sameBoat({ sail: 'USA 833', name: 'Kestrel' }, { sail: '', name: 'Kestrel' })).toBe(false);
  });
  it('a later log of a name-only boat with the same name and a sail number replaces it; another name never does', () => {
    expect(replacesBoat({ sail: '', name: 'Rhumb  Line' }, { sail: 'USA 833', name: 'rhumb line' })).toBe(true);
    expect(replacesBoat({ sail: '', name: 'Rhumb Line' }, { sail: 'USA 833', name: 'Kestrel' })).toBe(false);
    expect(replacesBoat({ sail: '', name: 'Rhumb Line' }, { sail: 'USA 833', name: null })).toBe(false);
    expect(replacesBoat({ sail: 'USA 101', name: 'Rhumb Line' }, { sail: 'USA 833', name: 'Rhumb Line' })).toBe(false);
    expect(replacesBoat({ sail: 'USA 833', name: null }, { sail: 'USA 833', name: 'Rhumb Line' })).toBe(true);
  });
  it('labels a boat "Name (Sail)", else whichever there is', () => {
    expect(boatLabel({ sail: 'USA 833', name: 'Rhumb Line' })).toBe('Rhumb Line (USA 833)');
    expect(boatLabel({ sail: 'USA 833', name: null })).toBe('USA 833');
    expect(boatLabel({ sail: 'USA 833' })).toBe('USA 833');
    expect(boatLabel({ sail: '', name: 'Kestrel' })).toBe('Kestrel');
  });
  it('checks the boat fields: one of the two, a plain name, a sail number with a digit', () => {
    expect(checkBoat('', '  ')).toEqual({ field: 'both', message: "Add the boat's name or its sail number." });
    expect(checkBoat('<b>x</b>', '')).toMatchObject({ field: 'name' });
    expect(checkBoat('', 'NONE')).toMatchObject({ field: 'sail', message: 'A sail number needs at least one digit, like USA 833.' });
    expect(checkBoat(' Rhumb   Line ', '')).toEqual({ name: 'Rhumb Line', sail: '' });
    expect(checkBoat('', 'usa833')).toEqual({ name: null, sail: 'USA 833' });
    expect(checkBoat("Can't Touch This", 'USA 833')).toEqual({ name: "Can't Touch This", sail: 'USA 833' });
    expect(validBoatName('x'.repeat(41))).toBeNull();
    expect(validBoatName('Rhumb Line (II): Too')).toBe('Rhumb Line (II): Too');
    expect(validBoatName('Say "Hi"')).toBeNull();
    expect(validBoatName('a<b')).toBeNull();
  });
  it("takes the class list's own spelling", () => {
    expect(knownClass('j70')).toBe('J/70');
    expect(knownClass('Optimist')).toBeNull();
  });
  it('knows the ClubSwan 28 by its name and the names it goes by', () => {
    for (const n of ['clubswan 28', 'ClubSwan 28', 'CS28', 'cs 28', 'ClubSwan28']) {
      expect(knownClass(n), n).toBe('ClubSwan 28');
      expect(classDims(n), n).toEqual({ loaM: 10.7, beamM: 2.5 });
      expect(kiteOf([n]), n).toBe('asym');
    }
    // The S&S Swan 28 is another boat: not the ClubSwan 28.
    expect(knownClass('Swan 28')).toBeNull();
    expect(classDims('Swan 28')).toBeNull();
    expect(kiteOf(['Swan 28'])).toBeNull();
    expect(CLASS_LIST.indexOf('ClubSwan 28')).toBe(CLASS_LIST.indexOf('Cape 31') + 1);
    // The list stays alphabetical, as the class writes its name.
    const sorted = [...CLASS_LIST].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
    expect(CLASS_LIST).toEqual(sorted);
  });
});

const MINE: MyFile[] = [
  {
    fileId: 'f000000002',
    sail: '',
    name: 'Wild Goose',
    boatClass: null,
    uploadedAt: Date.parse('2026-12-07T21:12:00Z'),
    day: { id: 'AbCdEfGhIj', name: 'Off Fort Lauderdale, FL', date: '2026-12-06', dateLabel: 'Sun Dec 6' },
    starts: [{ id: 'KlMnOpQrSt', dayId: 'AbCdEfGhIj', gunMs: GUN, label: '1:55 PM start' }],
  },
  {
    fileId: 'f000000001',
    sail: 'USA 833',
    name: 'Rhumb Line',
    boatClass: 'J/70',
    uploadedAt: Date.parse('2026-12-06T22:05:00Z'),
    day: { id: 'ZyXwVuTsRq', name: 'Annapolis, MD', date: '2026-12-06', dateLabel: 'Sun Dec 6' },
    starts: [
      { id: 'KlMnOpQrSt', dayId: 'ZyXwVuTsRq', gunMs: GUN, label: '1:05 PM start' },
      { id: 'MnOpQrStUv', dayId: 'ZyXwVuTsRq', gunMs: GUN + 3_000_000, label: '1:55 PM start' },
    ],
  },
];

describe('Your logs', () => {
  it('the days page links to Your logs beside the upload', () => {
    const html = daysHtml({ days: [], next: null, q: '' });
    expect(html).toContain('<a class="logs-btn-quiet" href="/regattas/logs/mine" data-logs-nav>Your logs</a>');
    expect(html.indexOf('Your logs')).toBeLessThan(html.indexOf('Upload a boat log'));
  });

  it('a row a log, newest first as given: the boat by its label, the class, the day, the starts, the upload time in Eastern, and Remove', () => {
    const html = mineHtml({ files: MINE });
    const t = text(html).replace(/\s/g, ' ');
    expect(t).toContain('Boat logs › Your logs');
    expect(t).toContain('Every boat log you’ve uploaded, newest first.');
    expect(html.match(/class="logs-mine-text"/g)).toHaveLength(2);
    expect(t.indexOf('Wild Goose')).toBeLessThan(t.indexOf('Rhumb Line (USA 833)'));
    expect(t).toMatch(/\bWild Goose\b(?! \()/);
    expect(t).toContain('Rhumb Line (USA 833) J/70');
    expect(t).toContain('Off Fort Lauderdale, FL · Sun Dec 6 · 1 start');
    expect(t).toContain('Annapolis, MD · Sun Dec 6 · 2 starts');
    expect(t).toContain('Uploaded Mon Dec 7, 4:12 PM EST');
    expect(html).toContain('href="/regattas/logs/AbCdEfGhIj" data-logs-nav>Off Fort Lauderdale, FL</a>');
    expect(html).toContain('href="/regattas/logs/ZyXwVuTsRq/MnOpQrStUv" data-logs-nav>1:55 PM start</a>');
    expect(html.match(/data-logs="remove"/g)).toHaveLength(2);
    expect(html).toContain('data-file="f000000001" data-boat="Rhumb Line (USA 833)"');
    expect(html).toContain('Upload a boat log');
    expect(t).toContain('Place names © OpenStreetMap contributors');
  });

  it('while a log is removed its button says so; a failure shows above the list', () => {
    const html = mineHtml({ files: MINE, removing: 'f000000001', error: 'Only the sailor who uploaded a log can remove it.' });
    expect(html).toMatch(/data-file="f000000001"[^>]* disabled>Removing…<\/button>/);
    expect(html).toMatch(/data-file="f000000002"[^>]*>Remove<\/button>/);
    expect(html).toContain('<p class="logs-error" role="alert">Only the sailor who uploaded a log can remove it.</p>');
  });

  it('a list cut at its limit says so in one short line; a full list says nothing', () => {
    const html = mineHtml({ files: MINE, capped: 500 });
    expect(html).toContain('<p class="logs-mine-capped">Showing your 500 most recent logs.</p>');
    expect(mineHtml({ files: MINE, capped: null })).not.toContain('logs-mine-capped');
    expect(mineHtml({ files: MINE })).not.toContain('logs-mine-capped');
  });

  it("no logs: one plain line, with the upload button", () => {
    const html = mineHtml({ files: [] });
    expect(MINE_EMPTY).toBe("You haven't uploaded any logs yet.");
    expect(html).toContain(`<p class="logs-empty">You haven&#39;t uploaded any logs yet.</p>`);
    expect(html).toContain('Upload a boat log');
    expect(html).not.toContain('logs-mine"');
  });

  it('upload time in US Eastern, with its zone', () => {
    expect(uploadedLine(Date.parse('2026-07-04T16:30:00Z')).replace(/\s/g, ' ')).toBe('Uploaded Sat Jul 4, 12:30 PM EDT');
    // 11:30 PM Eastern is the next day in UTC.
    expect(uploadedLine(Date.parse('2026-12-07T04:30:00Z')).replace(/\s/g, ' ')).toBe('Uploaded Sun Dec 6, 11:30 PM EST');
  });

  it('never shows an email or an owner: the boat and its day only', () => {
    const t = text(mineHtml({ files: MINE }));
    expect(t).not.toMatch(/@|uploaded by/i);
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
          { fileId: 'f000000001', sail: 'USA 833', name: 'Rhumb Line', boatClass: 'J/70', by: 'gmail.com', mine: true, second: false, rateHz: 10, gunMs: GUN, t0: GUN, t1: GUN, estimatedEnd: false, url: '/x' },
          { fileId: 'f000000002', sail: 'USA 833', name: null, boatClass: 'J/70', by: 'yahoo.com', mine: false, second: true, rateHz: 10, gunMs: GUN, t0: GUN, t1: GUN, estimatedEnd: false, url: '/y' },
          { fileId: 'f000000003', sail: '', name: 'Kestrel', boatClass: null, by: '', mine: false, second: false, rateHz: 10, gunMs: GUN, t0: GUN, t1: GUN, estimatedEnd: true, url: '/z' },
        ],
      },
    ],
  };
  const review: ReviewModel = {
    fileName: 'usa833.vkx',
    over: 0,
    name: '',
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
    // Name (Sail) with both, else whichever was given.
    expect(t).toContain('Rhumb Line (USA 833)');
    expect(t).toMatch(/\bKestrel\b(?! \()/);
    expect(html).toContain('data-boat="Rhumb Line (USA 833)"');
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
    expect(html).toContain('name="boatName" value=""');
    expect(html).toContain('<label for="logs-boat-name">Boat name</label>');
    expect(html).toContain('<label for="logs-sail">Sail number</label>');
    // Never a field a browser fills with the sailor's own name, which would then show publicly.
    expect(html).not.toMatch(/name="name"/);
    for (const id of ['logs-boat-name', 'logs-sail']) {
      const input = new RegExp(`<input id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
      expect(input).toContain('autocomplete="off"');
      expect(input).toContain('spellcheck="false"');
    }
    expect(html).toMatch(/<option value="J\/70" selected>/);
    expect(html).toContain('<option value="ClubSwan 28">ClubSwan 28</option>');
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
      reviewHtml({ ...review, over: 2, boatError: { field: 'both', message: "Add the boat's name or its sail number." }, error: 'x' }),
      pickHtml(),
      pickHtml({ busy: 'Reading the log…', error: 'y' }),
      noTimerHtml('a.vkx'),
      progressHtml([{ gunMs: GUN, state: 'uploading' }, { gunMs: GUN, state: 'failed', message: 'z' }]),
      doneHtml({ boat: 'USA 833', done: [], failed: [] }),
      signedOutHtml(true),
      signedOutHtml(false),
      doneHtml({ boat: 'USA 833', done: [], failed: [{ gunMs: GUN, state: 'failed', message: UNREADABLE }] }),
      errorHtml('Boat logs are unavailable right now. Try again in a minute.'),
      loadingHtml(),
      mineHtml({ files: MINE }),
      mineHtml({ files: [] }),
      mineHtml({ files: MINE, removing: 'f000000001', error: 'x' }),
      mineHtml({ files: MINE, capped: 500 }),
    ].map(text);
    for (const t of all) expect(t).not.toMatch(FORBIDDEN);
  });

  const pages = (): [string, string][] => [
    ['mine', mineHtml({ files: MINE })],
    ['mine empty', mineHtml({ files: [] })],
    ['mine loading', mineLoadingHtml()],
    ['days', daysHtml({ days: [], next: null, q: '' })],
    ['day', dayHtml(day)],
    ['pick', pickHtml()],
    ['review', reviewHtml(review)],
    ['no timer', noTimerHtml('a.vkx')],
    ['progress', progressHtml([{ gunMs: GUN, state: 'uploading' }])],
    ['done', doneHtml({ boat: 'USA 833', done: [], failed: [] })],
    ['signed out', signedOutHtml(true)],
    ['error', errorHtml('x')],
    ['loading', loadingHtml()],
  ];

  it('the tabs lead back to the regattas, so no page repeats a Regattas link; inside a day or the upload, a crumb back to Boat logs', () => {
    for (const [name, html] of pages()) {
      expect(html, name).not.toContain('href="/regattas"');
      expect(html, name).not.toContain('logs-crumb-home');
    }
    for (const name of ['day', 'pick', 'review', 'no timer', 'progress', 'done', 'mine', 'mine empty', 'mine loading']) {
      const html = pages().find(([n]) => n === name)![1].trimStart();
      expect(html, name).toMatch(/^<nav class="logs-crumbs" aria-label="Breadcrumb"><ol><li><a href="\/regattas\/logs" data-logs-nav>Boat logs<\/a><\/li>/);
    }
    for (const name of ['days', 'signed out', 'error', 'loading']) expect(pages().find(([n]) => n === name)![1], name).not.toContain('logs-crumbs');
    expect(text(dayHtml(day))).toContain('Boat logs › Annapolis, MD');
  });

  it('review: the boat problem sits in its own wrapper under both fields, never inside a label', () => {
    const html = reviewHtml({ ...review, sail: '', boatError: { field: 'both', message: "Add the boat's name or its sail number." } });
    expect(html).toMatch(/<div id="logs-boat-err" class="logs-field-err" aria-live="polite"><p class="logs-error">Add the boat&#39;s name or its sail number\.<\/p><\/div>/);
    for (const m of html.matchAll(/<label[\s\S]*?<\/label>/g)) expect(m[0]).not.toContain('logs-error');
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
    expect(html).toContain('aria-describedby="logs-boat-hint logs-boat-err"');
    const sailOnly = reviewHtml({ ...review, sail: 'NONE', boatError: { field: 'sail', message: 'A sail number needs at least one digit, like USA 833.' } });
    expect(sailOnly.match(/aria-invalid="true"/g)).toHaveLength(1);
    expect(sailOnly).toMatch(/name="sail"[^>]*aria-invalid="true"/);
    expect(reviewHtml(review)).not.toContain('aria-invalid');
  });

  it('done: the boat by its label', () => {
    expect(text(doneHtml({ boat: 'Rhumb Line (USA 833)', done: [{ dayId: 'AbCdEfGhIj', raceId: 'KlMnOpQrSt', fileId: 'f000000001', day: { name: 'Annapolis, MD', date: '2026-12-06', dateLabel: 'Sun Dec 6' }, race: { label: '1:55 PM start' }, replaced: 0 }], failed: [] }))).toContain('Rhumb Line (USA 833) is up');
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
    const done = doneHtml({ boat: 'USA 833', done: [], failed: [{ gunMs: GUN, state: 'failed', message: UNREADABLE }] });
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

describe('Regattas | Boat logs', () => {
  const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
  const css = readFileSync(fileURLToPath(new URL('../src/style.css', import.meta.url)), 'utf8');
  const header = html.slice(html.indexOf('<header class="masthead">'), html.indexOf('</header>'));

  it('a tab bar under the masthead: Regattas and Boat logs, in that order, as plain links', () => {
    const nav = /<nav class="areas" aria-label="Recall areas">([\s\S]*?)<\/nav>/.exec(header)?.[1] ?? '';
    const tabs = [...nav.matchAll(/<a class="area-tab" href="([^"]+)" data-area="(\w+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2], m[3]]);
    expect(tabs).toEqual([
      ['/regattas', 'regattas', 'Regattas'],
      ['/regattas/logs', 'logs', 'Boat logs'],
    ]);
    expect(header.indexOf('class="masthead-inner"')).toBeLessThan(header.indexOf('class="areas"'));
  });

  it('the masthead names the area, with its own one-line caption', () => {
    expect(header).toContain('<h1 class="wordmark">Recall<span class="masthead-area" data-area="regattas"><span class="masthead-sep"> · </span>Regattas</span><span class="masthead-area" data-area="logs"><span class="masthead-sep"> · </span>Boat logs</span></h1>');
    const captions = [...header.matchAll(/<p class="tag"(?: data-area="(\w+)")?>([^<]+)<\/p>/g)].map((m) => [m[1] ?? 'regattas', m[2]]);
    expect(captions.map((c) => c[0])).toEqual(['regattas', 'logs']);
    expect(css).toContain("html[data-route='logs'] .masthead .tag:not([data-area]) { display: none; }");
    for (const [, c] of captions) expect(c.length).toBeLessThanOrEqual(52);
    // Each area's accent, and the current tab marked by route before any script runs.
    expect(css).toMatch(/html\[data-route='logs'\] \.masthead \{ --area: var\(--area-logs\); \}/);
    expect(css).toContain("html[data-route='app'] .area-tab[data-area='regattas'], html[data-route='logs'] .area-tab[data-area='logs'], .area-tab[aria-current]");
    expect(css).toContain("html[data-route='landing'] .areas { display: none; }");
  });

  it('the old ways across are gone: no Boat logs button by the race picker', () => {
    expect(html).not.toContain('id="logs-link"');
    expect(css).not.toContain('.logs-link');
  });

  it('marks the current area with aria-current, and none on the landing page', () => {
    expect(areaOf('app')).toBe('regattas');
    expect(areaOf('logs')).toBe('logs');
    expect(areaOf('landing')).toBeNull();
    const tabs = [
      { dataset: { area: 'regattas' }, attrs: new Map<string, string>() },
      { dataset: { area: 'logs' }, attrs: new Map<string, string>() },
    ].map((t) => ({ ...t, setAttribute: (k: string, v: string) => t.attrs.set(k, v), removeAttribute: (k: string) => t.attrs.delete(k) }));
    const doc = { querySelectorAll: () => tabs } as unknown as Document;
    const current = () => tabs.map((t) => t.attrs.get('aria-current') ?? null);
    markArea('logs', doc);
    expect(current()).toEqual([null, 'page']);
    markArea('app', doc);
    expect(current()).toEqual(['page', null]);
    markArea('landing', doc);
    expect(current()).toEqual([null, null]);
  });

  it('page views: both tabs and every boat-log path are on the allowlist', () => {
    for (const p of ['/regattas', '/regattas/logs', '/regattas/logs/upload', '/regattas/logs/mine', '/regattas/logs/day', '/regattas/logs/race']) expect(TRACK_PATHS).toContain(p);
  });
});
