import { describe, expect, it } from 'vitest';
import { handleDay, handleDays, type LogsEnv } from '../functions/_logs';
import { boatLabel } from '../src/data/logs/boat';
import { MemD1 } from './d1mem';
import { MemBucket } from './r2mem';
import { ORIGIN, paywallEnv, signIn } from './paywallHelpers';
import { getReq } from './logsHelpers';
import { seedLogs } from './logsSeed';

const NOW = Date.parse('2026-12-09T15:00:00Z');

describe('the dev demo day (npm run dev:vkx -- --seed-logs)', () => {
  it('seeds through the real handler, with boats by sail number, by name and sail number, and by name alone', async () => {
    const db = new MemD1();
    const env: LogsEnv = { ...paywallEnv(db), VKX_BUCKET: new MemBucket() };
    const deps = { now: () => NOW, place: async () => 'Annapolis, MD' };
    await seedLogs({ db, env, deps, devEmail: 'sailor@gmail.com', now: NOW, origin: ORIGIN });
    const { cookie } = await signIn(db, 'viewer@gmail.com', NOW);
    const days = (await (await handleDays({ request: getReq('/days', cookie), env }, deps)).json()) as { days: { id: string; starts: number; boats: number }[] };
    expect(days.days).toHaveLength(1);
    expect(days.days[0]).toMatchObject({ starts: 3, boats: 5 });
    const id = days.days[0].id;
    const day = (await (await handleDay({ request: getReq(`/day/${id}`, cookie), env, params: { id } }, deps)).json()) as {
      races: { boats: { sail: string; name: string | null }[] }[];
    };
    expect(day.races[0].boats.map(boatLabel)).toEqual(['USA 833', 'Second Wind (USA 101)', 'USA 42', 'Kestrel (USA 1290)', 'Wild Goose']);
  });
});
