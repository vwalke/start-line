/**
 * One start's replay at /regattas/logs/<day>/<race>: the full race view's analysis and charts, run on the boats' own
 * Vakaros logs. The logs become the app's race model (data/logs/race.ts: the line from their pings, each log a boat),
 * analysis/analyze.ts works out the wind, the legs, the start and the legs' figures as it does for a feed race, and
 * the full view's start chart, tables, speed-through-the-start chart and Race Viewer map draw them. Added here: the
 * telemetry chart (telemetry.ts) and each boat's readout at the scrubber's moment (raceView.ts). Boats are labeled by
 * name and sail number (boat.ts boatLabel, via race.ts).
 *
 * No places (a log has no results) and nothing that says a boat was early or over (a log has no race committee call).
 * Times are US Eastern.
 */
import { analyzeRace } from '../../analysis/analyze';
import { fullRateTracks, fullRateWants } from '../../analysis/fullRate';
import { startSogSeries, type StartSogSeries } from '../../analysis/startSog';
import type { RaceAnalysis } from '../../analysis/types';
import { decodePayload } from '../../data/vkx/compact';
import { fetchLog, type DayView } from '../../data/logs/api';
import { logRaceData, type LogBoatInput, type LogRace } from '../../data/logs/race';
import { fromGun } from '../../data/logs/replay';
import { easternClockSec, easternZone } from '../../data/logs/time';
import { boatColor, mapBox, scrubFrame, startSnapshot, trackMap, type TrackMapOptions } from '../charts';
import { esc, f0, f1 } from '../format';
import { renderKeyLine } from '../info';
import { mapScreenOf } from '../mapExtent';
import type { FullRateSet } from '../mapPieces';
import { fadingTrailMs, playStep, trailWindow, type Speed, type Trail } from '../scrub';
import { parseStartSogWindow, startSogChart, startSogControls, startSogKey } from '../startSog';
import type { StartSogWindow } from '../../analysis/startSog';
import { startTable, legsTable, toggleSort, type SortState } from '../table';
import { paintTrails } from '../trailLayer';
import { fitView, type Box, type View } from '../view';
import { paintWindArrow, windArrowOf } from '../windArrow';
import { logsPath } from './paths';
import { LOG_PRE_MS, gunCells, legsKey, loadNote, mapKey, readout, startKey, startFrame, startTableKey, startWindow, type ReplayMode } from './raceView';
import { teleChart, teleControls, teleCursorX, teleKey, teleLayout, teleSeries, type TeleMetric, type TeleSeries } from './telemetry';
import { crumbsHtml, footHtml } from './views';

export interface Replay {
  destroy(): void;
}

const SPEEDS: Record<ReplayMode, readonly Speed[]> = { start: [1, 4, 16], race: [1, 4, 16] };
const DEFAULT_SPEED: Record<ReplayMode, Speed> = { start: 1, race: 16 };
const TRAILS: readonly [Trail, string][] = [
  ['30', '30 s'],
  ['120', '2 min'],
  ['all', 'All'],
];

const deg3 = (d: number): string => `${String(Math.round(((d % 360) + 360) % 360) % 360).padStart(3, '0')}°`;
const signed = (d: number | null): string => (d == null ? '—' : `${Math.round(Math.abs(d))}° ${d < 0 ? 'P' : 'S'}`);

/** Heel as the map's tips say it: "12° to port". */
const heelText = (d: number | null): string => (d == null ? '—' : Math.round(Math.abs(d)) ? `${Math.round(Math.abs(d))}° ${d < 0 ? 'port' : 'stbd'}` : '0°');

const SECTIONS = `
<div class="logs-pick" data-logs="pick" hidden></div>
<section class="card" data-logs="start-card" hidden>
  <h3>Start</h3>
  <div class="logs-start-chart" data-logs="start"></div>
  <div class="capline" data-logs="start-cap"></div>
  <div class="gun-box" data-logs="gun" hidden></div>
</section>
<section class="card" data-logs="replay-card">
  <h3>Replay</h3>
  <div class="map-tools">
    <div class="seg" role="group" aria-label="Replay" data-logs="mode"><button type="button" data-mode="start" aria-pressed="true">Start</button><button type="button" data-mode="race" aria-pressed="false">Whole race</button></div>
  </div>
  <div class="map-wrap">
    <div class="logs-map" data-logs="map"></div>
    <div class="scrub" role="group" aria-label="Race time">
      <button type="button" class="scrub-play" data-logs="play" aria-pressed="false" aria-label="Play"><svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path class="i-play" d="M4 2.5v11l9-5.5z" /><path class="i-pause" d="M4 2.5h3v11H4zM9 2.5h3v11H9z" /></svg></button>
      <input type="range" class="scrub-range" data-logs="range" step="100" aria-label="Race time" />
      <output class="scrub-lbl" data-logs="time"></output>
      <div class="scrub-opts">
        <div class="seg" role="group" aria-label="Playback speed" data-logs="speed"></div>
        <div class="seg" role="group" aria-label="Trail length" data-logs="trail"></div>
      </div>
    </div>
  </div>
  <div class="tablewrap logs-now-wrap"><table class="metrics logs-now" data-logs="now"></table></div>
  <div class="capline" data-logs="map-cap"></div>
</section>
<section class="card" data-logs="sog-card" hidden>
  <h3>Speed through the start</h3>
  <div data-logs="sog-window" class="segs"></div>
  <div data-logs="sog"></div>
  <div class="capline" data-logs="sog-cap"></div>
</section>
<section class="card" data-logs="start-table-card" hidden>
  <h3>Start by boat</h3>
  <div class="tablewrap logs-table" data-logs="start-table"></div>
  <div class="capline table-notes" data-logs="start-table-cap"></div>
</section>
<section class="card" data-logs="tele-card">
  <h3>Telemetry</h3>
  <div data-logs="tele-tools" class="segs"></div>
  <div class="logs-tele-wrap" data-logs="tele"></div>
  <div class="capline" data-logs="tele-cap"></div>
</section>
<section class="card" data-logs="legs-card">
  <h3>Legs</h3>
  <div class="tablewrap logs-table" data-logs="legs-table"></div>
  <div class="capline table-notes" data-logs="legs-cap"></div>
</section>`;

export function startReplay(root: HTMLElement, view: DayView, raceId: string): Replay {
  const race = view.races.find((r) => r.id === raceId);
  let alive = true;
  let timer: number | null = null;
  const crumbs = crumbsHtml([
    { text: 'Boat logs', href: logsPath({ kind: 'days' }) },
    { text: `${view.day.name} · ${view.day.dateLabel}`, href: logsPath({ kind: 'day', dayId: view.day.id }) },
    { text: race ? race.label : 'Start' },
  ]);
  if (!race) {
    root.innerHTML = `${crumbs}<section class="card logs-card"><h2>That start isn't here anymore</h2><p class="logs-caption">Its logs may have been removed.</p><div class="logs-actions logs-actions-start"><a class="logs-btn-quiet" href="${esc(logsPath({ kind: 'day', dayId: view.day.id }))}" data-logs-nav>See the day</a></div></section>`;
    return { destroy() {} };
  }
  const gun = race.gunMs;
  const zone = easternZone(gun);
  root.innerHTML = `${crumbs}
<section class="logs-head">
  <div class="logs-head-text">
    <h2>${esc(race.label)}${race.fleet ? ` <span class="chip">${esc(race.fleet)}</span>` : ''}</h2>
    <p>${race.boats.length === 1 ? '1 boat' : `${race.boats.length} boats`} · ${esc(view.day.name)} · ${esc(view.day.dateLabel)} · times ${zone}</p>
  </div>
</section>
<div class="logs-race-view" data-logs="body"><p class="logs-muted logs-loading" role="status">Loading the logs…</p></div>
${footHtml()}`;
  const body = root.querySelector<HTMLElement>('[data-logs="body"]')!;
  const q = <T extends HTMLElement>(name: string): T => body.querySelector<T>(`[data-logs="${name}"]`)!;

  let a: RaceAnalysis | null = null;
  let lr: LogRace | null = null;
  let full: FullRateSet | null = null;
  let highlight: string | null = null;
  let mode: ReplayMode = 'start';
  let speed: Speed = DEFAULT_SPEED.start;
  let trail: Trail = '120';
  let t = gun;
  let raceWin = { t0: gun - LOG_PRE_MS, t1: gun + 60_000 };
  let startSort: SortState | null = null;
  let legsSort: SortState | null = null;
  let sogWindow: StartSogWindow = parseStartSogWindow(null);
  let metric: TeleMetric = 'sog';
  let tele: TeleSeries | null = null;
  let fit: Box | null = null;
  let mapView: View | null = null;

  const lineShown = (): boolean => !!lr?.line;
  const win = (): { t0: number; t1: number } => (mode === 'start' && a ? startWindow(a, raceWin) : raceWin);
  const mapOpts = (): TrackMapOptions => ({ view: mapView ?? undefined, fit: fit ?? undefined, noLine: !lineShown() });

  // ---- the map (the full view's Race Viewer, scrubbing): the static map once per mode or selection, its moving layers each frame.
  const drawMap = (): void => {
    if (!a) return;
    const el = q('map');
    // The start replay frames the start alone, about as wide as the card allows; the whole race, the race's box.
    const aspect = Math.max(0.9, Math.min(1.6, (el.clientWidth || 360) / Math.max(320, innerHeight * 0.62)));
    fit = mode === 'start' ? startFrame(a, startWindow(a, raceWin), lineShown(), aspect) : mapBox(a);
    mapView = fitView(fit);
    el.innerHTML = trackMap(a, highlight, null, { ...mapOpts(), scrub: true, screen: mapScreenOf(el.getBoundingClientRect()) });
    drawFrame();
  };
  const drawFrame = (): void => {
    if (!a) return;
    const svg = q('map').querySelector('svg');
    if (!svg) return;
    const w = win();
    const tw = trailWindow(t, trail, w);
    const f = scrubFrame(a, highlight, null, mapOpts(), {
      t,
      win: tw,
      full: mode === 'start' ? full : null,
      trailMs: fadingTrailMs(trail),
      ladder: null,
      screen: mapScreenOf(svg.getBoundingClientRect()),
    });
    const trk = svg.querySelector('g.scrub-trk');
    const trails = svg.querySelector('g.scrub-trails');
    const dots = svg.querySelector('g.scrub-dots');
    if (trk && trk.innerHTML !== f.tracks) trk.innerHTML = f.tracks;
    if (trails) paintTrails(trails, f.trails);
    if (dots) dots.innerHTML = f.dots;
    const arrow = windArrowOf(svg);
    if (arrow) paintWindArrow(arrow, a.wind.twdAtGunDeg, a.wind.twdAtGunDeg);
    syncScrub();
  };

  const syncScrub = (): void => {
    if (!a || !lr) return;
    const range = q<HTMLInputElement>('range');
    const label = `${easternClockSec(t)} ${zone} · ${fromGun(t, gun)}`;
    range.value = String(t);
    range.setAttribute('aria-valuetext', label);
    q('time').textContent = label;
    renderNow();
    const svg = q('tele').querySelector('svg');
    const cur = svg?.querySelector('.tl-cursor');
    if (cur && tele) {
      const x = teleCursorX(tele, Number(svg!.getAttribute('width')), t).toFixed(1);
      cur.setAttribute('x1', x);
      cur.setAttribute('x2', x);
    }
  };

  /** Each boat at the scrubber's moment: the figures a Vakaros display shows, from the log. */
  const renderNow = (): void => {
    if (!a || !lr) return;
    const rows = readout(a, lr.data, t, lineShown());
    const start = mode === 'start';
    const imu = rows.some((r) => r.heelDeg != null);
    const head = `<thead><tr><th class="boat" scope="col">Boat</th>${start ? '' : '<th scope="col">Leg</th>'}<th scope="col">SOG<br><small>kn</small></th><th scope="col">VMG<br><small>est. kn</small></th><th scope="col">HDG<br><small>°</small></th><th scope="col">TWA<br><small>est.</small></th>${imu ? '<th scope="col">Heel</th><th scope="col">Trim<br><small>°</small></th>' : ''}${start && lineShown() ? '<th scope="col">To line<br><small>m</small></th>' : ''}</tr></thead>`;
    const byId = new Map(a.boats.map((b) => [b.id, b]));
    const tr = rows
      .map((r) => {
        const b = byId.get(r.id)!;
        return `<tr data-id="${esc(r.id)}" class="act-row${highlight === r.id ? ' sel' : ''}" tabindex="0"><td class="boat"><i class="sw" style="background:${boatColor(b, a!.boats.length)}"></i>${esc(r.sail)}</td>${start ? '' : `<td class="muted">${esc(r.leg)}</td>`}<td class="num">${f1(r.sogKn)}</td><td class="num">${f1(r.vmgKn)}</td><td class="num">${deg3(r.hdgDeg)}</td><td class="num muted">${signed(r.twaDeg)}</td>${imu ? `<td class="num">${heelText(r.heelDeg)}</td><td class="num muted">${r.trimDeg == null ? '—' : f0(r.trimDeg)}</td>` : ''}${start && lineShown() ? `<td class="num">${r.lineM == null ? '—' : f0(r.lineM)}</td>` : ''}</tr>`;
      })
      .join('');
    const el = q('now');
    const html = `${head}<tbody>${tr}</tbody>`;
    if (el.innerHTML !== html) el.innerHTML = html;
  };

  // ---- the start: the full view's start chart, its gun readout and its table; the speed-through-the-start chart.
  const renderStart = (): void => {
    if (!a || !lr) return;
    const has = lineShown();
    q('start-card').hidden = !has;
    q('start-table-card').hidden = !has;
    if (has) {
      const el = q('start');
      el.innerHTML = startSnapshot(a, highlight, undefined, 'boat', { widthPx: el.clientWidth || undefined, names: 'all', unsigned: true });
      renderKeyLine(q('start-cap'), startKey(a, lr));
      const gunEl = q('gun');
      const b = a.boats.find((x) => x.id === (highlight ?? (a!.boats.length === 1 ? a!.boats[0].id : '')));
      const cells = b ? gunCells(b) : [];
      gunEl.hidden = !b || !cells.length;
      gunEl.innerHTML = b && cells.length
        ? `<p class="gr-head">${esc(b.sail)} at the gun</p><dl class="gun-readout" aria-label="${esc(`${b.sail} at the gun`)}">${cells.map((c) => `<div class="gr-cell" title="${esc(c.title)}"><dt>${esc(c.label)}</dt><dd>${esc(c.value)}</dd></div>`).join('')}</dl>`
        : '';
      q('start-table').innerHTML = startTable(a, highlight, startSort, { places: false });
      renderKeyLine(q('start-table-cap'), startTableKey(a));
    }
    renderSog();
  };
  const renderSog = (): void => {
    if (!a) return;
    const series: StartSogSeries = startSogSeries(a, sogWindow);
    // The dot marks a crossing after the gun only (a log carries no race committee call), and none without a line.
    const shown: StartSogSeries = { ...series, boats: series.boats.map((b) => (b.cross && (!lineShown() || b.cross.tS < 0) ? { ...b, cross: null } : b)) };
    q('sog-card').hidden = !shown.boats.some((b) => b.runs.length);
    q('sog-window').innerHTML = startSogControls(sogWindow);
    const el = q('sog');
    el.innerHTML = startSogChart(a, highlight, sogWindow, { widthPx: el.clientWidth || undefined, empty: '' }, shown);
    const key = startSogKey(shown, sogWindow);
    if (!shown.boats.some((b) => b.cross)) key.chips = key.chips.filter((c) => c.swatch !== 'dot');
    renderKeyLine(q('sog-cap'), { chips: key.chips, bullets: key.bullets.filter((x) => lineShown() || !/^Dot:/.test(x)) });
  };

  const renderTele = (): void => {
    if (!a || !tele) return;
    q('tele-tools').innerHTML = teleControls(metric, tele.imu);
    const el = q('tele');
    el.innerHTML = teleChart(a, tele, metric, highlight, t, el.clientWidth || undefined);
    renderKeyLine(q('tele-cap'), teleKey(metric, tele, highlight));
  };

  const renderLegs = (): void => {
    if (!a) return;
    q('legs-table').innerHTML = legsTable(a, highlight, legsSort, { places: false });
    renderKeyLine(q('legs-cap'), legsKey(a));
  };

  const renderPick = (): void => {
    if (!a) return;
    const el = q('pick');
    el.hidden = a.boats.length < 2;
    if (el.hidden) return;
    const chips = a.boats
      .map((b) => `<button type="button" class="act-chip logs-pick-boat" data-pick="${esc(b.id)}" aria-pressed="${highlight === b.id}"><i class="sw" style="background:${boatColor(b, a!.boats.length)}"></i>${esc(b.sail)}${b.name !== `#${b.sail}` ? ` <span class="bname">${esc(b.name)}</span>` : ''}</button>`)
      .join('');
    el.innerHTML = `<div class="logs-pick-row" role="group" aria-label="Pick a boat"><button type="button" class="act-chip logs-pick-boat" data-pick="" aria-pressed="${highlight == null}">All boats</button>${chips}</div>`;
  };

  const renderControls = (): void => {
    for (const btn of q('mode').querySelectorAll<HTMLButtonElement>('button')) btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
    q('speed').innerHTML = `<span class="seg-lbl" aria-hidden="true">Speed</span>${SPEEDS[mode].map((s) => `<button type="button" data-speed="${s}" aria-pressed="${s === speed}">${s}×</button>`).join('')}`;
    q('trail').innerHTML = `<span class="seg-lbl" aria-hidden="true">Trail</span>${TRAILS.map(([v, l]) => `<button type="button" data-trail="${v}" aria-pressed="${v === trail}">${l}</button>`).join('')}`;
    const w = win();
    const range = q<HTMLInputElement>('range');
    range.min = String(w.t0);
    range.max = String(w.t1);
    if (a) renderKeyLine(q('map-cap'), mapKey(a, mode, lineShown()));
  };

  const renderAll = (): void => {
    renderPick();
    renderStart();
    renderControls();
    drawMap();
    renderTele();
    renderLegs();
  };

  // ---- playing and scrubbing.
  const stop = (): void => {
    if (timer !== null) cancelAnimationFrame(timer);
    timer = null;
    q('play').setAttribute('aria-pressed', 'false');
    q('play').setAttribute('aria-label', 'Play');
  };
  const play = (): void => {
    const w = win();
    if (t >= w.t1) t = w.t0;
    q('play').setAttribute('aria-pressed', 'true');
    q('play').setAttribute('aria-label', 'Pause');
    let last = performance.now();
    const step = (now: number): void => {
      if (!alive) return;
      const next = playStep(t, now - last, speed, { t0: w.t0, t1: w.t1 });
      last = now;
      t = next.t;
      drawFrame();
      if (next.done) return stop();
      timer = requestAnimationFrame(step);
    };
    timer = requestAnimationFrame(step);
  };
  const setMode = (m: ReplayMode, at?: number): void => {
    stop();
    mode = m;
    speed = DEFAULT_SPEED[m];
    const w = win();
    t = Math.min(w.t1, Math.max(w.t0, at ?? (m === 'start' ? w.t0 : gun)));
    renderControls();
    drawMap();
  };
  const select = (id: string | null): void => {
    // One boat is always the one picked.
    if (!a || a.boats.length < 2) return;
    highlight = id;
    renderPick();
    renderStart();
    drawMap();
    renderTele();
    renderLegs();
  };

  body.addEventListener('click', (ev) => {
    const el = ev.target as Element;
    const btn = el.closest<HTMLElement>('button');
    if (btn?.dataset.mode) return setMode(btn.dataset.mode as ReplayMode);
    if (btn?.dataset.speed) {
      speed = Number(btn.dataset.speed) as Speed;
      return renderControls();
    }
    if (btn?.dataset.trail) {
      trail = btn.dataset.trail as Trail;
      renderControls();
      return drawMap();
    }
    if (btn?.dataset.logs === 'play') return timer === null ? play() : stop();
    if (btn?.dataset.tele) {
      metric = btn.dataset.tele as TeleMetric;
      return renderTele();
    }
    if (btn?.dataset.sogWindow) {
      sogWindow = parseStartSogWindow(btn.dataset.sogWindow);
      return renderSog();
    }
    if (btn && btn.dataset.pick != null) return select(btn.dataset.pick || null);
    if (btn?.dataset.sort && a) {
      const inStart = !!btn.closest('[data-logs="start-table"]');
      if (inStart) startSort = toggleSort(a, startSort, btn.dataset.sort, { places: false });
      else legsSort = toggleSort(a, legsSort, btn.dataset.sort, { places: false });
      return inStart ? renderStart() : renderLegs();
    }
    // The telemetry chart: tap a moment to replay it (the whole race when it's outside the start's window).
    const svg = el.closest('svg.logs-tele');
    if (svg && tele && a && ev instanceof MouseEvent) {
      const rect = svg.getBoundingClientRect();
      const w = Number(svg.getAttribute('width')) || rect.width;
      const at = Math.round(teleLayout(tele, w).tAt(((ev.clientX - rect.left) / (rect.width || 1)) * w) / 100) * 100;
      const sw = startWindow(a, raceWin);
      if (mode === 'start' && (at < sw.t0 || at > sw.t1)) return setMode('race', at);
      stop();
      t = Math.min(win().t1, Math.max(win().t0, at));
      return drawFrame();
    }
    // A boat: its row in a table, its hull or dot on a chart, its line on a chart.
    const pick = el.closest<HTMLElement>('[data-id]');
    if (pick && body.contains(pick)) select(highlight === pick.dataset.id ? null : (pick.dataset.id ?? null));
  });
  body.addEventListener('keydown', (ev) => {
    const row = (ev.target as Element).closest<HTMLElement>('tr[data-id]');
    if (row && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      select(highlight === row.dataset.id ? null : (row.dataset.id ?? null));
    }
  });
  body.addEventListener('input', (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.dataset.logs !== 'range') return;
    stop();
    t = Number(el.value);
    drawFrame();
  });

  let lastW = 0;
  const onResize = (): void => {
    if (!a) return;
    const w = body.clientWidth;
    if (Math.abs(w - lastW) < 8) return;
    lastW = w;
    renderStart();
    drawMap();
    renderTele();
  };

  void (async () => {
    const got = await Promise.all(
      race.boats.map(async (boat): Promise<LogBoatInput | null> => {
        try {
          const track = await decodePayload(new Uint8Array(await fetchLog(boat.url)));
          return track.t.length > 1 ? { id: boat.fileId, sail: boat.sail, name: boat.name, boatClass: boat.boatClass, track, second: boat.second } : null;
        } catch {
          return null;
        }
      }),
    );
    if (!alive) return;
    const inputs = got.filter((x): x is LogBoatInput => !!x);
    const note = loadNote(got.length - inputs.length, got.length);
    try {
      if (!inputs.length) throw new Error('no logs');
      lr = logRaceData({ gunMs: gun, label: race.label, fleet: race.fleet, place: view.day.name }, inputs);
      a = analyzeRace(lr.data, { mapPreMs: LOG_PRE_MS });
      if (!a.boats.length) throw new Error('no boats');
      full = new Map(fullRateTracks(lr.data, fullRateWants(a), LOG_PRE_MS).map((tk) => [tk.id, tk]));
    } catch {
      body.innerHTML = `<p class="logs-error" role="alert">Couldn't load the tracks. Try again in a minute.</p>`;
      return;
    }
    const ends = a.drawings.map((d) => d.segments.at(-1)?.t.at(-1) ?? gun);
    raceWin = { t0: gun - LOG_PRE_MS, t1: Math.max(gun + 60_000, ...ends) };
    highlight = a.boats.length === 1 ? a.boats[0].id : null;
    body.innerHTML = `${note ? `<p class="logs-muted logs-load-note" role="status">${esc(note)}</p>` : ''}${SECTIONS}`;
    tele = teleSeries(a, lr.data, raceWin.t0, raceWin.t1);
    t = startWindow(a, raceWin).t0;
    lastW = body.clientWidth;
    renderAll();
    addEventListener('resize', onResize);
  })();

  return {
    destroy() {
      alive = false;
      stop();
      removeEventListener('resize', onResize);
    },
  };
}
