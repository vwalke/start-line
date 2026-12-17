/**
 * A Vakaros not set as fixed to the boat (the VKX 0x08 config row's "Device Fixed to Body Frame" flag off): its
 * heading, heel and pitch are kept and uploaded with `bodyFixed: false` in the payload header, carried onto the boat's
 * log (BoatLog.unfixed), and shown with a small ⚠ and a hover wherever the boat's heel shows. Payloads written before
 * (no flag; such a log's orientation columns dropped) read and analyze exactly as they did.
 *
 * The real case: Brevard County, FL, Sat Dec 12, 2026, Melges 24: 865's tracker had the flag off, so its stored payload
 * (tests/fixtures/brevard_m24_1212_865.gz) has no heel while 856's and 852's do.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { handleUpload, type LogsCtx, type LogsEnv } from '../functions/_logs';
import { resetGeocoder } from '../functions/_geocode';
import { analyzeLogRace } from '../src/analysis/logRace';
import { analyzeRace } from '../src/analysis/analyze';
import { teleSeries } from '../src/analysis/logTelemetry';
import type { BoatResult } from '../src/analysis/types';
import { LOG_PRE_MS } from '../src/analysis/logRace';
import { buildRaceData } from '../src/data/racesense/adapter';
import { detectRaces } from '../src/data/logs/detect';
import { logHeader, logPayloadFor, windowOf } from '../src/data/logs/payload';
import type { LogBoatInput } from '../src/data/logs/race';
import { decodePayload, decodePayloadRaw, encodePayload, payloadUnfixed, type PayloadTrack } from '../src/data/vkx/compact';
import { coveredRaces, type RaceWindow } from '../src/data/vkx/match';
import { logWarnings, mergeUploads } from '../src/data/vkx/merge';
import { ROW_SIZE, parseVkx, unfixedFlag, type VkxLog } from '../src/data/vkx/parse';
import { payloadFor } from '../src/data/vkx/plan';
import { UNFIXED_SHORT, UNFIXED_TIP } from '../src/data/vkx/unfixed';
import { logPayloadProblems, payloadProblems } from '../src/data/vkx/validate';
import { boatList } from '../src/ui/boats';
import { scrubFrame, scrubPoints } from '../src/ui/charts';
import { esc } from '../src/ui/format';
import { teleKey } from '../src/ui/logs/telemetry';
import { mapTipLines } from '../src/ui/mapPoints';
import { scrubWindow } from '../src/ui/scrub';
import { heelCell, legsNotesHtml, legsTable, legsTableKey, startTable, startTableKey } from '../src/ui/table';
import { isUnfixed, unfixedChip, unfixedHeel, unfixedLabel, unfixedMark } from '../src/ui/unfixed';
import { MemD1 } from './d1mem';
import { oneRaceLog, src, uploadReq } from './logsHelpers';
import { GUN, synthLog } from './logsRaceHelpers';
import { paywallEnv, signIn } from './paywallHelpers';
import { MemBucket } from './r2mem';
import { DIV, EVENT, R7_GUN, RO, Z, trimVkx, vkxFeed, vkxRegatta } from './vkxHelpers';

const TIP_ATTR = `title="${esc(UNFIXED_TIP)}"`;

/** The trimmed fixture with its 0x08 config row's "Device Fixed to Body Frame" bit cleared. */
function unfixedVkx(): ArrayBuffer {
  const buf = trimVkx().slice(0);
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; ) {
    const size = ROW_SIZE[b[i]];
    if (size === undefined) break;
    if (b[i] === 0x08) {
      // The flags are the u32 after the row's u64 time; bit 0 is "fixed to body frame".
      b[i + 1 + 8] &= ~1;
      return buf;
    }
    i += 1 + size;
  }
  throw new Error('no 0x08 row in the fixture');
}

/** A boat log with its config flag set as given (null: no 0x08 row at all). */
const withConfig = (log: VkxLog, bodyFixed: boolean | null): VkxLog => ({ ...log, config: bodyFixed == null ? null : { rateHz: log.config?.rateHz ?? 2, bodyFixed } });

const fixture = (sail: string): PayloadTrack =>
  decodePayloadRaw(new Uint8Array(gunzipSync(readFileSync(fileURLToPath(new URL(`./fixtures/brevard_m24_1212_${sail}.gz`, import.meta.url))))));

const headerJson = async (gz: Uint8Array): Promise<string> => {
  const raw = gunzipSync(gz);
  const hl = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(5, true);
  return new TextDecoder().decode(raw.subarray(9, 9 + hl));
};

describe('parsing a .vkx whose Vakaros was not set as fixed to the boat', () => {
  const fixed = parseVkx(trimVkx());
  const unfixed = parseVkx(unfixedVkx());

  it('reads the flag off and still keeps heading, heel and pitch, the same as a fixed log reads them', () => {
    expect(fixed.config).toEqual({ bodyFixed: true, rateHz: 10 });
    expect(unfixed.config).toEqual({ bodyFixed: false, rateHz: 10 });
    expect(unfixed.pos.n).toBe(fixed.pos.n);
    let finite = 0;
    for (let i = 0; i < unfixed.pos.n; i++) {
      if (Number.isFinite(unfixed.pos.heel[i]) && Number.isFinite(unfixed.pos.heading[i]) && Number.isFinite(unfixed.pos.pitch[i])) finite++;
      expect(unfixed.pos.heading[i]).toBe(fixed.pos.heading[i]);
      expect(unfixed.pos.heel[i]).toBe(fixed.pos.heel[i]);
      expect(unfixed.pos.pitch[i]).toBe(fixed.pos.pitch[i]);
    }
    expect(finite).toBe(unfixed.pos.n);
  });

  it('flags only a log whose config says not fixed: fixed, or with no config row, nothing is added', () => {
    expect(unfixedFlag(unfixed)).toEqual({ bodyFixed: false });
    expect(unfixedFlag(fixed)).toEqual({});
    expect(unfixedFlag({ config: null })).toEqual({});
  });
});

describe('the boat-log payload (src/data/logs/payload.ts)', () => {
  const base = oneRaceLog(GUN, { endAfter: 45 });
  const race = detectRaces(base).races[0];

  it('keeps heading, heel and pitch and writes bodyFixed: false when the Vakaros was not set as fixed', async () => {
    const log = withConfig(base, false);
    const p = (await logPayloadFor(log, race, { sail: 'USA 865' }, src()))!;
    const tr = await decodePayload(p.bytes);
    expect(tr.header.bodyFixed).toBe(false);
    expect(payloadUnfixed(tr.header)).toBe(true);
    expect(tr.header.cols).toEqual(['t', 'lat', 'lon', 'sog', 'cog', 'hdg', 'heel', 'pitch']);
    const [i0] = windowOf(log, race);
    expect(tr.heel).not.toBeNull();
    expect(tr.heading).not.toBeNull();
    expect(tr.pitch).not.toBeNull();
    for (let k = 0; k < tr.t.length; k += 37) {
      expect(tr.heel![k]).toBeCloseTo(log.pos.heel[i0 + k], 1);
      expect(tr.heading![k]).toBeCloseTo(log.pos.heading[i0 + k], 1);
    }
    expect(logPayloadProblems(tr, GUN + 6 * 3_600_000)).toEqual([]);
  });

  it('a fixed log (or one with no config row) has no bodyFixed key at all: its payload is as it always was', async () => {
    for (const cfg of [true, null]) {
      const log = withConfig(base, cfg);
      const s = src(`fixed-${cfg}`);
      const p = (await logPayloadFor(log, race, { sail: 'USA 856' }, s))!;
      expect(await headerJson(p.bytes)).not.toContain('bodyFixed');
      const tr = await decodePayload(p.bytes);
      expect(payloadUnfixed(tr.header)).toBe(false);
      expect(tr.heel).not.toBeNull();
      // Byte for byte what the code before the flag wrote (its header as logHeader gives it, every column).
      const [i0, i1] = windowOf(log, race);
      const q = log.pos;
      const old = await encodePayload(logHeader(log, race, { sail: 'USA 856' }, s, q.t[i0], q.t[i1 - 1]), {
        t: q.t.subarray(i0, i1),
        latE7: q.latE7.subarray(i0, i1),
        lonE7: q.lonE7.subarray(i0, i1),
        sog: q.sog.subarray(i0, i1),
        cog: q.cog.subarray(i0, i1),
        heading: q.heading.subarray(i0, i1),
        heel: q.heel.subarray(i0, i1),
        pitch: q.pitch.subarray(i0, i1),
      });
      expect(gunzipSync(p.bytes)).toEqual(gunzipSync(old));
    }
  });

  it('an old payload (no flag, an unfixed log stored without orientation) reads as before: no heel, not flagged', async () => {
    const log = withConfig(base, false);
    const [i0, i1] = windowOf(log, race);
    const q = log.pos;
    const header = logHeader(withConfig(base, true), race, { sail: 'USA 865' }, src(), q.t[i0], q.t[i1 - 1]);
    const gz = await encodePayload(header, { t: q.t.subarray(i0, i1), latE7: q.latE7.subarray(i0, i1), lonE7: q.lonE7.subarray(i0, i1), sog: q.sog.subarray(i0, i1), cog: q.cog.subarray(i0, i1) });
    const tr = await decodePayload(gz);
    expect(tr.header.cols).toEqual(['t', 'lat', 'lon', 'sog', 'cog']);
    expect(tr.header.bodyFixed).toBeUndefined();
    expect(payloadUnfixed(tr.header)).toBe(false);
    expect([tr.heading, tr.heel, tr.pitch]).toEqual([null, null, null]);
    expect(logPayloadProblems(tr, GUN + 6 * 3_600_000)).toEqual([]);
  });

  it('the server refuses a bodyFixed that is anything but false (true is never written)', async () => {
    const [i0, i1] = windowOf(base, race);
    const q = base.pos;
    for (const bad of [true, 'false', 0, null]) {
      const header = { ...logHeader(base, race, { sail: 'USA 865' }, src(), q.t[i0], q.t[i1 - 1]), bodyFixed: bad } as unknown as Parameters<typeof encodePayload>[0];
      const tr = await decodePayload(await encodePayload(header, { t: q.t.subarray(i0, i1), latE7: q.latE7.subarray(i0, i1), lonE7: q.lonE7.subarray(i0, i1), sog: q.sog.subarray(i0, i1), cog: q.cog.subarray(i0, i1) }));
      expect(logPayloadProblems(tr, GUN + 6 * 3_600_000)).toContain('bad body-fixed flag');
    }
  });
});

describe('the feed-matched payload (src/data/vkx/plan.ts)', () => {
  const W: RaceWindow = { id: '7', label: 'R7', gunMs: R7_GUN, endMs: Z('12:07:50'), endKnown: false };

  it('keeps orientation and flags the unfixed log; a fixed one carries no flag', async () => {
    const unfixed = parseVkx(unfixedVkx());
    const [c] = coveredRaces(unfixed.pos.t, [W]);
    const p = await payloadFor(unfixed, c, { event: EVENT, div: DIV }, RO, { sha256: 'b'.repeat(64), bytes: 1 });
    expect(p.header.bodyFixed).toBe(false);
    const tr = await decodePayload(p.bytes);
    expect(tr.header.bodyFixed).toBe(false);
    expect(tr.heel).not.toBeNull();
    expect(tr.heading).not.toBeNull();
    expect(tr.pitch).not.toBeNull();
    expect(payloadProblems(tr, Z('23:00:00'))).toEqual([]);

    const fixed = parseVkx(trimVkx());
    const q = await payloadFor(fixed, coveredRaces(fixed.pos.t, [W])[0], { event: EVENT, div: DIV }, RO, { sha256: 'b'.repeat(64), bytes: 1 });
    expect('bodyFixed' in q.header).toBe(false);
    expect(await headerJson(q.bytes)).not.toContain('bodyFixed');
  });

  it('merged into the feed race: the boat log is flagged and its warnings say heel may be off', async () => {
    const unfixed = parseVkx(unfixedVkx());
    const [c] = coveredRaces(unfixed.pos.t, [W]);
    const p = await payloadFor(unfixed, c, { event: EVENT, div: DIV }, RO, { sha256: 'b'.repeat(64), bytes: 1 });
    const data = buildRaceData(vkxRegatta(), { division: DIV, raceNumber: 7 }, [vkxFeed()], { eventId: EVENT, kind: 'fixture' });
    const merged = mergeUploads(data, [{ track: await decodePayload(p.bytes) }]);
    const boat = merged.boats.find((b) => b.log)!;
    expect(boat.log!.unfixed).toBe(true);
    expect(logWarnings(boat.log!)).toContainEqual({ text: UNFIXED_SHORT, why: UNFIXED_TIP });
    const a = analyzeRace(merged, { allCompetitors: true });
    const r = a.boats.find((b) => b.log)!;
    expect(r.log!.unfixed).toBe(true);
    const list = boatList(a, null);
    expect(list.match(/class="unfixed-mark"/g)).toHaveLength(1);
    expect(list).toContain(`#${r.sail} ${r.name}, `);
    expect(list).toMatch(new RegExp(`from boat log · 10 Hz, ${UNFIXED_SHORT}"`));

    const fixedLog = parseVkx(trimVkx());
    const q = await payloadFor(fixedLog, coveredRaces(fixedLog.pos.t, [W])[0], { event: EVENT, div: DIV }, RO, { sha256: 'b'.repeat(64), bytes: 1 });
    const plain = mergeUploads(data, [{ track: await decodePayload(q.bytes) }]).boats.find((b) => b.log)!;
    expect(plain.log!.unfixed).toBeUndefined();
    expect(logWarnings(plain.log!).map((w) => w.text)).not.toContain(UNFIXED_SHORT);
  });
});

describe('/api/logs/upload stores the flag as sent', () => {
  it('an unfixed log is accepted and stored byte for byte, its heel and flag intact', async () => {
    resetGeocoder();
    const NOW = GUN + 6 * 3_600_000;
    const db = new MemD1();
    const bucket = new MemBucket();
    const env: LogsEnv = { ...paywallEnv(db), VKX_BUCKET: bucket };
    const ctx = (request: Request): LogsCtx => ({ request, env });
    const { cookie } = await signIn(db, 'sailor@gmail.com', NOW);
    const log = withConfig(oneRaceLog(GUN, { endAfter: 45 }), false);
    const gz = (await logPayloadFor(log, detectRaces(log).races[0], { sail: 'USA 865', name: 'Wah Gwan' }, src()))!.bytes;
    const res = await handleUpload(ctx(uploadReq(gz, cookie)), { now: () => NOW, place: async () => 'Melbourne, FL' });
    expect(res.status).toBe(200);
    const stored = [...bucket.objects.values()];
    expect(stored).toHaveLength(1);
    expect(stored[0].bytes).toEqual(gz);
    const tr = await decodePayload(stored[0].bytes);
    expect(tr.header.bodyFixed).toBe(false);
    expect(tr.heel).not.toBeNull();
  });
});

describe('analyzeLogRace carries the flag onto the boat', () => {
  const RACE = { gunMs: GUN, label: '1:15 PM start', fleet: 'J/70', place: 'Annapolis, MD' };
  const unfix = (tr: PayloadTrack): PayloadTrack => ({ ...tr, header: { ...tr.header, bodyFixed: false } });
  const FLEET: LogBoatInput[] = [
    { id: 'a', sail: 'USA 1', name: 'Wild Goose', boatClass: 'J/70', track: unfix(synthLog({ sail: 'USA 1', alongM: -60, seed: 3 })) },
    { id: 'b', sail: 'USA 2', name: null, boatClass: 'J/70', track: synthLog({ sail: 'USA 2', alongM: 0, seed: 5 }) },
    { id: 'c', sail: '', name: 'Sea Biscuit', boatClass: 'J/70', track: synthLog({ sail: '', alongM: 60, seed: 9 }) },
  ];
  const { analysis: a, data } = analyzeLogRace(RACE, FLEET);
  const off = a.boats.find((b) => b.id === 'a')!;
  const on = a.boats.filter((b) => b.id !== 'a');

  it('the unfixed boat’s log is flagged and keeps its heel; the others are untouched', () => {
    expect(off.log!.unfixed).toBe(true);
    for (const b of on) expect(b.log!.unfixed).toBeUndefined();
    expect(data.boats.find((b) => b.id === 'a')!.log!.unfixed).toBe(true);
    expect(a.hasHeel).toBe(true);
    expect(off.legs.some((l) => l?.heelDeg != null)).toBe(true);
    expect(off.start?.heelAtGunDeg).not.toBeNull();
  });

  it('the boat list: a small ⚠ by the unfixed boat with the hover, its label saying so; none by the others', () => {
    const html = boatList(a, null, false, { places: false });
    expect(html.match(/class="unfixed-mark"/g)).toHaveLength(1);
    expect(html).toContain(`<b class="sail act-key">Wild Goose (USA 1)</b><span class="unfixed-mark" ${TIP_ATTR} aria-hidden="true">⚠</span>`);
    expect(html).toContain(`aria-label="Wild Goose (USA 1), ${UNFIXED_SHORT}" title="Wild Goose (USA 1), ${UNFIXED_SHORT}"`);
    expect(html).toContain('aria-label="USA 2" title="USA 2"');
    expect(html).toContain('aria-label="Sea Biscuit" title="Sea Biscuit"');
  });

  it('the start and legs tables: the ⚠ by its name, its heel figures marked, a ⚠ chip naming it', () => {
    const st = startTable(a, null, null, { places: false });
    const lg = legsTable(a, null, null, { places: false });
    for (const html of [st, lg]) {
      expect(html.match(/class="unfixed-mark"/g)).toHaveLength(1);
      expect(html).toContain(`<span class="unfixed-heel" ${TIP_ATTR}><span class="heel">`);
    }
    // Every heel figure of the unfixed boat is marked, and no other boat's.
    const rowOf = (html: string, id: string): string => html.match(new RegExp(`<tr data-id="${id}"[^]*?</tr>`))![0];
    const lgA = rowOf(lg, 'a');
    expect(lgA.match(/class="heel"/g)!.length).toBe(lgA.match(/class="unfixed-heel"/g)!.length);
    for (const id of ['b', 'c']) {
      expect(rowOf(lg, id)).toContain('class="heel"');
      expect(rowOf(lg, id)).not.toContain('unfixed');
      expect(rowOf(st, id)).not.toContain('unfixed');
    }
    for (const k of [startTableKey(a, { places: false }), legsTableKey(a, { places: false })]) {
      expect(k.chips).toContainEqual({ text: `Wild Goose (USA 1) ${UNFIXED_SHORT}`, warn: true, title: UNFIXED_TIP });
    }
    expect(startTableKey(a, { places: false }).notes.join(' ')).toContain("Wild Goose (USA 1) — heel may be off (its Vakaros wasn't set as fixed to the boat).");
    expect(legsNotesHtml(a, false, { places: false })).toContain(`⚠ </span><span class="vh">Warning: </span>Wild Goose (USA 1) ${UNFIXED_SHORT}`);
  });

  it('the map tip: the unfixed boat’s heel says it may be off; the others’ as before', () => {
    const f = scrubFrame(a, null, null, { colour: 'boat' }, { t: GUN + 60_000, win: [GUN, GUN + 60_000], trailMs: 120_000 });
    const p = scrubPoints(f);
    const ids = p.dots.map((d) => d.id);
    for (let d = 0; d < p.dots.length; d++) {
      const heel = mapTipLines(a, p, { kind: 'dot', d }).find((l) => /° heel/.test(l))!;
      if (ids[d] === 'a') expect(heel).toMatch(/^\d+° heel to (port|starboard) \(may be off\)$/);
      else expect(heel).toMatch(/^\d+° heel to (port|starboard)$/);
    }
  });

  it('the telemetry chart: a ⚠ chip on heel and trim, none on speed', () => {
    const tele = teleSeries(a, data, GUN - LOG_PRE_MS, scrubWindow(a).t1);
    for (const m of ['heel', 'trim'] as const) expect(teleKey(a, m, tele, null).chips).toContainEqual({ text: `Wild Goose (USA 1) ${UNFIXED_SHORT}`, warn: true, title: UNFIXED_TIP });
    expect(teleKey(a, 'sog', tele, null).chips.some((c) => c.text.includes(UNFIXED_SHORT))).toBe(false);
  });
});

describe('the stored Brevard logs (written before the flag was kept)', () => {
  const tracks = ['856', '865', '852'].map((sail) => ({ sail, track: fixture(sail) }));

  it('decode as before: 865 has no heel and no flag, 856 and 852 have heel', () => {
    for (const { sail, track } of tracks) {
      expect(track.header.bodyFixed).toBeUndefined();
      expect(payloadUnfixed(track.header)).toBe(false);
      if (sail === '865') expect([track.heading, track.heel, track.pitch]).toEqual([null, null, null]);
      else expect(track.heel).not.toBeNull();
    }
  });

  it('analyze as before: no boat flagged, no ⚠ anywhere, 865 shows no heel', () => {
    const boats = tracks.map(({ sail, track }) => ({ id: sail, sail, name: track.header.name ?? null, boatClass: track.header.boatClass ?? null, track }));
    const { analysis: a } = analyzeLogRace({ gunMs: 1797098700018, label: '', fleet: 'Melges 24', place: 'Brevard County, FL' }, boats);
    for (const b of a.boats) expect(b.log!.unfixed).toBeUndefined();
    const b865 = a.boats.find((b) => b.sail === '865')!;
    expect(b865.legs.every((l) => l == null || l.heelDeg == null)).toBe(true);
    expect(a.boats.find((b) => b.sail === '856')!.legs.some((l) => l?.heelDeg != null)).toBe(true);
    const html = boatList(a, null, false, { places: false }) + startTable(a, null, null, { places: false }) + legsTable(a, null, null, { places: false });
    expect(html).not.toContain('unfixed');
    expect(unfixedChip(a)).toBeNull();
  });
});

describe('ui/unfixed.ts', () => {
  const off = { log: { unfixed: true as const } } as unknown as Pick<BoatResult, 'log'>;
  const fixed = { log: {} } as unknown as Pick<BoatResult, 'log'>;

  it('the copy: short and plain, American spelling, the hover saying why', () => {
    expect(UNFIXED_SHORT).toBe('heel may be off');
    expect(UNFIXED_TIP).toBe("Heel may be off: this boat's Vakaros wasn't set as fixed to the boat, so its heel, trim and heading may not be accurate.");
    expect(UNFIXED_TIP).not.toMatch(/jibe|colour|metre/i);
  });

  it('marks only an unfixed boat', () => {
    expect(isUnfixed(off)).toBe(true);
    expect(isUnfixed(fixed)).toBe(false);
    expect(isUnfixed(undefined)).toBe(false);
    expect(unfixedMark(off)).toBe(`<span class="unfixed-mark" ${TIP_ATTR} aria-hidden="true">⚠</span>`);
    expect(unfixedMark(fixed)).toBe('');
    expect(unfixedLabel('USA 865', off)).toBe('USA 865, heel may be off');
    expect(unfixedLabel('USA 865', fixed)).toBe('USA 865');
    expect(unfixedHeel('<b>9°</b>', fixed)).toBe('<b>9°</b>');
    expect(unfixedHeel('<b>9°</b>', off)).toBe(`<span class="unfixed-heel" ${TIP_ATTR}><b>9°</b><span class="vh"> (heel may be off)</span></span>`);
    expect(heelCell(12.34, off)).toContain('class="unfixed-heel"');
    expect(heelCell(12.34)).toBe('<span class="heel">12.3°</span>');
    expect(heelCell(null, off)).toBe('—');
  });

  it('the chip names one boat, or counts several and names them in the hover', () => {
    const b = (name: string, unfixed: boolean) => ({ id: name, sail: name, name, labeled: true, log: unfixed ? { unfixed: true } : {} }) as unknown as Parameters<typeof unfixedChip>[0]['boats'][number];
    expect(unfixedChip({ boats: [b('Wah Gwan', false)] })).toBeNull();
    expect(unfixedChip({ boats: [b('Wah Gwan', true), b('Rumbleboat', false)] })).toEqual({ text: 'Wah Gwan heel may be off', warn: true, title: UNFIXED_TIP });
    expect(unfixedChip({ boats: [b('Wah Gwan', true), b('Rumbleboat', true), b('Sea Biscuit', true)] })).toEqual({
      text: "3 boats' heel may be off",
      warn: true,
      title: "Heel may be off for Wah Gwan, Rumbleboat and Sea Biscuit: their Vakaros units weren't set as fixed to the boat, so their heel, trim and heading may not be accurate.",
    });
  });
});
