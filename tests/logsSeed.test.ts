import { describe, expect, it } from 'vitest';
import { handleDay, handleDays, handleMine, type LogsEnv } from '../functions/_logs';
import { boatLabel } from '../src/data/logs/boat';
import { MemD1 } from './d1mem';
import { MemBucket } from './r2mem';
import { ORIGIN, paywallEnv, signIn } from './paywallHelpers';
import { getReq } from './logsHelpers';
import { seedLogs } from './logsSeed';

const NOW = Date.parse('2026-12-09T15:00:00Z');

describe('the dev demo days (npm run dev:vkx -- --seed-logs)', () => {
  it('seeds through the real handler, with boats by sail number, by name and sail number, and by name alone', async () => {
    const db = new MemD1();
    const env: LogsEnv = { ...paywallEnv(db), VKX_BUCKET: new MemBucket() };
    const centers: [number, number][] = [];
    const deps = { now: () => NOW, place: async (lat: number, lon: number) => (centers.push([lat, lon]), lat < 30 ? 'Off Fort Lauderdale, FL' : 'Annapolis, MD') };
    await seedLogs({ db, env, deps, devEmail: 'sailor@gmail.com', now: NOW, origin: ORIGIN });
    const { cookie } = await signIn(db, 'viewer@gmail.com', NOW);
    const days = (await (await handleDays({ request: getReq('/days', cookie), env }, deps)).json()) as { days: { id: string; name: string; starts: number; boats: number }[] };
    expect(days.days).toHaveLength(2);
    // The offshore day sits on the place fixture's offshore point (tests/nominatimFixture.ts OFFSHORE).
    expect(centers).toContainEqual([26.07, -80.1]);
    expect(days.days[0]).toMatchObject({ name: 'Annapolis, MD', starts: 3, boats: 6 });
    expect(days.days[1]).toMatchObject({ name: 'Off Fort Lauderdale, FL', starts: 2, boats: 2 });
    const id = days.days[0].id;
    const day = (await (await handleDay({ request: getReq(`/day/${id}`, cookie), env, params: { id } }, deps)).json()) as {
      races: { boats: { sail: string; name: string | null }[] }[];
    };
    expect(day.races[0].boats.map(boatLabel)).toEqual(['USA 833', 'Second Wind (USA 101)', 'USA 42', 'Kestrel (USA 1290)', 'Wild Goose']);
    // The dev user's own logs, newest first: the name-only ClubSwan 28 offshore, Kittiwake, and USA 833 in all three starts.
    const dev = await signIn(db, 'sailor@gmail.com', NOW);
    const mine = (await (await handleMine({ request: getReq('/mine', dev.cookie), env }, deps)).json()) as { files: { sail: string; name: string | null; boatClass: string | null; starts: unknown[] }[] };
    expect(mine.files.map((f) => [boatLabel(f), f.boatClass, f.starts.length])).toEqual([
      ['Sea Biscuit', 'ClubSwan 28', 2],
      ['Kittiwake (USA 2112)', 'J/70', 1],
      ['USA 833', 'J/70', 3],
    ]);
  });
});
