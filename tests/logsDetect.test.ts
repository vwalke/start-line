import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseVkx } from '../src/data/vkx/parse';
import { DEFAULT_RACE_MS, detectRaces, fixAt, MAX_RACES_PER_FILE } from '../src/data/logs/detect';
import { END, iso, oneRaceLog, START, synthLog } from './logsHelpers';

const GUN = iso('2026-06-06T17:55:00Z');
const MIN = 60_000;

describe('race detection by the start timer', () => {
  it('takes each RACE_START as a gun, at its time, with the fix there', () => {
    const log = oneRaceLog(GUN, { endAfter: 45 });
    const d = detectRaces(log);
    expect(d.noTimer).toBe(false);
    expect(d.races).toHaveLength(1);
    const r = d.races[0];
    expect(r.gunMs).toBe(GUN);
    expect(r.endMs).toBe(GUN + 45 * MIN);
    expect(r.estimatedEnd).toBe(false);
    expect(r.skip).toBeNull();
    const at = fixAt(log.pos, GUN);
    expect(r.lat).toBeCloseTo(at.lat, 9);
    expect(r.lon).toBeCloseTo(at.lon, 9);
    expect(r.fromMs).toBe(GUN - 5 * MIN);
    expect(r.toMs).toBe(r.endMs + 2 * MIN);
  });

  it('counts a second gun within 30 min with no RACE_END between as a restart: the later gun stands', () => {
    const log = synthLog({ t0: GUN - 15 * MIN, minutes: 120, timers: [{ t: GUN, type: START }, { t: GUN + 12 * MIN, type: START }, { t: GUN + 70 * MIN, type: END }] });
    const d = detectRaces(log);
    expect(d.races.map((r) => r.gunMs)).toEqual([GUN + 12 * MIN]);
    expect(d.races[0].restarts).toBe(1);
    expect(d.races[0].endMs).toBe(GUN + 70 * MIN);
  });

  it('keeps two races when a RACE_END comes between the guns, or the second is over 30 min later', () => {
    const ended = synthLog({ t0: GUN - 15 * MIN, minutes: 90, timers: [{ t: GUN, type: START }, { t: GUN + 20 * MIN, type: END }, { t: GUN + 25 * MIN, type: START }] });
    expect(detectRaces(ended).races.map((r) => r.gunMs)).toEqual([GUN, GUN + 25 * MIN]);
    const later = synthLog({ t0: GUN - 15 * MIN, minutes: 150, timers: [{ t: GUN, type: START }, { t: GUN + 50 * MIN, type: START }] });
    const d = detectRaces(later);
    expect(d.races.map((r) => r.gunMs)).toEqual([GUN, GUN + 50 * MIN]);
    // No RACE_END: the first ends 5 min before the next gun (sooner than gun + 2 h), estimated.
    expect(d.races[0].endMs).toBe(GUN + 45 * MIN);
    expect(d.races[0].estimatedEnd).toBe(true);
  });

  it('without a RACE_END, ends at gun + 2 h, clipped to the last fix', () => {
    const long = synthLog({ t0: GUN - 15 * MIN, minutes: 200, timers: [{ t: GUN, type: START }] });
    expect(detectRaces(long).races[0]).toMatchObject({ endMs: GUN + DEFAULT_RACE_MS, estimatedEnd: true });
    const short = oneRaceLog(GUN, { after: 40 });
    const r = detectRaces(short).races[0];
    expect(r.endMs).toBe(short.pos.t[short.pos.n - 1]);
    expect(r.estimatedEnd).toBe(true);
  });

  it('clips a RACE_END after the last fix to the last fix', () => {
    const log = oneRaceLog(GUN, { after: 30, endAfter: 90 });
    expect(detectRaces(log).races[0].endMs).toBe(log.pos.t[log.pos.n - 1]);
  });

  it('skips a gun with under 10 min logged after it, or under 1 km sailed, unless included', () => {
    const short = oneRaceLog(GUN, { after: 8 });
    expect(detectRaces(short).races[0].skip).toBe('short');
    const still = oneRaceLog(GUN, { after: 40, speed: 0.2 });
    expect(detectRaces(still).races[0].skip).toBe('still');
    // A pause in the fixes doesn't count as logged time.
    const paused = oneRaceLog(GUN, { after: 40, pauses: [[GUN + 2 * MIN, GUN + 39 * MIN]] });
    expect(detectRaces(paused).races[0].skip).toBe('short');
  });

  it('a file with no RACE_START at all has no races and says so', () => {
    const d = detectRaces(synthLog({ t0: GUN, minutes: 30, timers: [{ t: GUN + 5 * MIN, type: END }] }));
    expect(d).toEqual({ races: [], noTimer: true, over: 0 });
  });

  it('caps a file at 12 races', () => {
    const timers = Array.from({ length: 15 }, (_, i) => [
      { t: GUN + i * 40 * MIN, type: START },
      { t: GUN + i * 40 * MIN + 30 * MIN, type: END },
    ]).flat();
    const d = detectRaces(synthLog({ t0: GUN - 10 * MIN, minutes: 15 * 40 + 20, rateHz: 1, timers }));
    expect(d.races).toHaveLength(MAX_RACES_PER_FILE);
    expect(d.over).toBe(3);
  });

  it('finds both starts in the trimmed fixture, both short (the fixture keeps only minutes around each gun)', () => {
    const buf = readFileSync(fileURLToPath(new URL('./fixtures/vkx/ro-trim.vkx', import.meta.url)));
    const d = detectRaces(parseVkx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    expect(d.races.map((r) => new Date(r.gunMs).toISOString())).toEqual(['2026-09-11T12:05:00.000Z', '2026-09-11T13:55:00.000Z']);
    expect(d.races.every((r) => r.skip === 'short')).toBe(true);
    expect(d.races[0].lat).toBeCloseTo(38.66, 1);
  });
});
