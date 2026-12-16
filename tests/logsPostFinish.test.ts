/**
 * A boat that sails on after its finish, back up the course, before pressing RACE_END (analysis/course.ts
 * turnAfterFinish): that turn is no rounding.
 *
 * The real case: Brevard County, FL, Sat Dec 12, 2026, three Melges 24 logs as stored (tests/fixtures/brevard_m24_1212_*.gz),
 * gun 1:05 PM EST. Two windward/leeward laps, downwind finish at about 1:46:45–1:47 PM; RACE_END pressed at about
 * 1:53:20 PM. Wah Gwan (865) sailed ~260 m back up the course in those 6 minutes, a turn the other two don't have, so
 * the fleet didn't agree on the turns and the race was one leg.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { analyzeLogRace } from '../src/analysis/logRace';
import { decodePayloadRaw } from '../src/data/vkx/compact';

/** 1:05:00.018 PM EST, Sat Dec 12, 2026. */
const GUN = 1797098700018;
const est = (hms: string): number => Date.parse(`2026-12-12T${hms}-05:00`);

const BOATS = [
  ['6kSCdH9159', '856'],
  ['WI74SCBIO8', '865'],
  ['pI4G3AvqRv', '852'],
].map(([id, sail]) => {
  const track = decodePayloadRaw(new Uint8Array(gunzipSync(readFileSync(fileURLToPath(new URL(`./fixtures/brevard_m24_1212_${sail}.gz`, import.meta.url))))));
  return { id, sail, name: track.header.name ?? null, boatClass: track.header.boatClass ?? null, track };
});

describe('Brevard Melges 24, Dec 12: Wah Gwan sailed back up the course after finishing', () => {
  const { analysis: a } = analyzeLogRace({ gunMs: GUN, label: '', fleet: 'Melges 24', place: 'Brevard County, FL' }, BOATS);

  it('splits two windward/leeward laps from the boats’ turns', () => {
    expect(a.legs.map((l) => l.name)).toEqual(['Beat 1', 'Run 1', 'Beat 2', 'Run 2']);
    expect(a.legSource).toBe('fleet');
  });

  it('rounds every boat within a minute of 1:16:50, 1:25:23 and 1:37:04 PM; each finishes at its RACE_END press', () => {
    const roundings = [est('13:16:50'), est('13:25:23'), est('13:37:04')];
    for (const b of a.boats) {
      expect(b.legs.every((l) => l)).toBe(true);
      const ends = b.legs.map((l) => l!.endMs);
      for (const [k, t] of roundings.entries()) expect(Math.abs(ends[k] - t)).toBeLessThan(60_000);
      expect(ends[3]).toBe(b.finishMs);
      expect(Math.abs(b.finishMs! - est('13:53:20'))).toBeLessThan(5_000);
    }
  });
});
