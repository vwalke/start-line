/**
 * A leg's SOG, VMG, TWA, heel and trim leave out its first and last 30 s, the traffic at the marks
 * (analysis/legs.ts legTrimWindow); its time, distance and places stay mark to mark.
 */
import { describe, expect, it } from 'vitest';
import { analyzeRace } from '../src/analysis/analyze';
import { M_PER_NM } from '../src/analysis/distance';
import { LEG_TRIM_LEAD_MS, LEG_TRIM_MIN_MS, LEG_TRIM_TAIL_MS, legTrimWindow } from '../src/analysis/legs';
import { LOG_PRE_MS } from '../src/analysis/logRace';
import type { LegResult, RaceAnalysis } from '../src/analysis/types';
import { logRaceData } from '../src/data/logs/race';
import { legsTableKey } from '../src/ui/table';
import { GUN, synthLog } from './logsRaceHelpers';

const RACE = { gunMs: GUN, label: '1:15 PM start', fleet: null, place: 'Annapolis, MD' };
const race = (o: Parameters<typeof synthLog>[0]): RaceAnalysis =>
  analyzeRace(logRaceData(RACE, [{ id: 'a', sail: 'USA 1', boatClass: 'J/70', track: synthLog(o) }]).data, { mapPreMs: LOG_PRE_MS });
const legs = (a: RaceAnalysis): LegResult[] => a.boats[0].legs.map((l) => l!);
/** The whole leg's SOG: Dist ÷ leg time. */
const wholeSog = (l: LegResult): number => l.distM / M_PER_NM / (l.timeS / 3600);

describe('legTrimWindow', () => {
  it('30 s off each end; under 30 s left (a leg under 90 s), the whole leg', () => {
    expect([LEG_TRIM_LEAD_MS, LEG_TRIM_TAIL_MS, LEG_TRIM_MIN_MS]).toEqual([30_000, 30_000, 30_000]);
    expect(legTrimWindow(0, 600_000)).toEqual([30_000, 570_000]);
    expect(legTrimWindow(0, 90_000)).toEqual([30_000, 60_000]);
    expect(legTrimWindow(0, 89_999)).toEqual([0, 89_999]);
  });
});

describe('a boat slow only near the marks', () => {
  const steady = race({ seed: 3 });
  // 2 kn for 20 s after the gun or each rounding, and over the last 15 m to each mark and the finish (~20 s): all inside the trim.
  const slow = race({ seed: 3, markSlow: { kn: 2, s: 20, m: 15 } });

  it('splits the same legs either way', () => {
    expect(legs(slow).length).toBe(4);
    expect(legs(steady).length).toBe(4);
  });

  it('shows a higher SOG and VMG than over the whole leg, close to the boat that never slowed', () => {
    for (const [i, l] of legs(slow).entries()) {
      const whole = wholeSog(l);
      expect(l.sogKn, `leg ${i + 1} SOG`).toBeGreaterThan(whole + 0.3);
      expect(Math.abs(l.sogKn - legs(steady)[i].sogKn), `leg ${i + 1} SOG vs steady`).toBeLessThan(0.25);
      expect(Math.abs(l.vmgKn - legs(steady)[i].vmgKn), `leg ${i + 1} VMG vs steady`).toBeLessThan(0.25);
    }
    // The whole leg's VMG: its displacement along the wind (the progress line) is no more than Dist, over the leg time.
    const [b1] = legs(slow);
    expect(b1.vmgKn).toBeGreaterThan(wholeSog(b1) * b1.progress!);
  });

  it('keeps leg time and distance mark to mark: longer than the steady boat, as the slow ends cost', () => {
    for (const [i, l] of legs(slow).entries()) {
      expect(l.timeS).toBeCloseTo((l.endMs - l.startMs) / 1000, 9);
      expect(l.avgS).toBeCloseTo(l.timeS - 60, 9);
      expect(l.timeS, `leg ${i + 1}`).toBeGreaterThan(legs(steady)[i].timeS + 20);
    }
  });

  it('the legs table says so', () => {
    expect(legsTableKey(slow).bullets).toContain('Averages skip the first and last 30 seconds of each leg to leave out mark traffic.');
  });
});

describe('a leg under 90 s', () => {
  it('averages over the whole leg (SOG is Dist ÷ leg time); a longer one is still trimmed', () => {
    // A 250 m course: beats of ~108 s, runs of ~70 s.
    const ls = legs(race({ seed: 3, beatM: 250, boardS: 25 }));
    const short = ls.filter((l) => l.timeS < 90);
    expect(short.length).toBe(2);
    for (const l of short) {
      expect(l.avgS).toBe(l.timeS);
      expect(l.sogKn).toBeCloseTo(wholeSog(l), 9);
    }
    for (const l of ls.filter((x) => x.timeS >= 90)) expect(l.avgS).toBeCloseTo(l.timeS - 60, 9);
  });
});
