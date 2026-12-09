/**
 * One start's replay at /regattas/logs/<day>/<race>: every boat's track on an equal-area plot, north up, labeled by
 * name and sail number (boat.ts boatLabel) in the app's boat colors, with a scrubber from 5 minutes before the gun to the end showing each boat's
 * position, speed and heading. No Coach, ranks or start-line verdicts: these logs carry no course or line.
 */
import { decodePayload, type PayloadTrack } from '../../data/vkx/compact';
import { fetchLog, type DayBoat, type DayView } from '../../data/logs/api';
import { fromGun, projection, stateAt, thinned, type Projection } from '../../data/logs/replay';
import { easternClockSec, easternZone } from '../../data/logs/time';
import { boatLabel } from '../../data/logs/boat';
import { esc } from '../format';
import { infoHtml } from '../info';
import { logsPath } from './paths';
import { boatColor, crumbsHtml, footHtml } from './views';

const PRE_GUN_MS = 5 * 60_000;
const PLAY_RATE = 20;

const REPLAY_BULLETS = [
  "Each track is that boat's own Vakaros log, north up, from 5 minutes before the gun to the end of the race.",
  'Drag the slider or press Play (20 times real speed). The table shows each boat at that moment.',
  'Speed is over the ground. Heading is where the bow points, from the Vakaros compass.',
  'These logs carry no course or start line, so there are no places or line calls here.',
];

interface Loaded {
  boat: DayBoat;
  track: PayloadTrack;
  color: string;
}

export interface Replay {
  destroy(): void;
}

const fmtSog = (kn: number): string => `${kn.toFixed(1)} kn`;
const fmtHdg = (deg: number): string => `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
const fmtPos = (lat: number, lon: number): string => `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? 'E' : 'W'}`;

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
<div class="logs-tools">${infoHtml(REPLAY_BULLETS)}</div>
<section class="card logs-replay-card">
  <div class="logs-plot" data-logs="plot"><p class="logs-muted" role="status">Loading the tracks…</p></div>
  <div class="logs-scrub" hidden>
    <button type="button" class="logs-play act-chip" data-logs="play" aria-pressed="false">Play</button>
    <input type="range" class="logs-range" data-logs="range" aria-label="Time" step="1000" />
    <p class="logs-time" aria-live="off"></p>
  </div>
  <ul class="logs-readout" aria-label="Boats at this time"></ul>
</section>
${footHtml()}`;
  const plotEl = root.querySelector<HTMLElement>('[data-logs="plot"]')!;
  const scrubEl = root.querySelector<HTMLElement>('.logs-scrub')!;
  const range = root.querySelector<HTMLInputElement>('[data-logs="range"]')!;
  const timeEl = root.querySelector<HTMLElement>('.logs-time')!;
  const readout = root.querySelector<HTMLElement>('.logs-readout')!;
  const playBtn = root.querySelector<HTMLButtonElement>('[data-logs="play"]')!;

  let loaded: Loaded[] = [];
  let proj: Projection | null = null;
  const t0 = gun - PRE_GUN_MS;
  let t1 = gun;
  let t = gun;

  const draw = (): void => {
    if (!proj) return;
    const w = proj.width;
    const h = proj.height;
    const tracks = loaded
      .map((l) => {
        const pts = thinned(l.track.t.length, 1500)
          .map((i) => proj!.xy(l.track.lat[i], l.track.lon[i]))
          .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
          .join(' ');
        return `<polyline class="logs-trk" points="${pts}" stroke="${l.color}" />`;
      })
      .join('');
    plotEl.innerHTML = `<svg class="logs-svg" viewBox="0 0 ${w} ${h.toFixed(0)}" role="img" aria-label="Tracks of ${loaded.length} boats, north up">
  <g class="logs-north" transform="translate(${w - 22}, 26)" aria-hidden="true"><path d="M0,-14 L6,4 L0,0 L-6,4 Z" /><text y="18" text-anchor="middle">N</text></g>
  ${tracks}<g class="logs-boats-g"></g></svg>`;
    place();
  };

  const place = (): void => {
    if (!proj) return;
    const g = plotEl.querySelector('.logs-boats-g');
    const rows: string[] = [];
    const marks: string[] = [];
    for (const l of loaded) {
      const s = stateAt(l.track, t);
      const [x, y] = proj.xy(s.lat, s.lon);
      marks.push(
        `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})"><path class="logs-hull" d="M0,-9 L5,6 L0,3 L-5,6 Z" fill="${l.color}" transform="rotate(${s.hdg.toFixed(0)})" /><text class="logs-label" x="9" y="4">${esc(boatLabel(l.boat))}</text></g>`,
      );
      rows.push(
        `<li><span class="logs-sw" style="background:${l.color}" aria-hidden="true"></span><strong>${esc(boatLabel(l.boat))}</strong><span class="logs-num">${fmtSog(s.sog)}</span><span class="logs-num">${fmtHdg(s.hdg)}</span><span class="logs-pos">${fmtPos(s.lat, s.lon)}</span></li>`,
      );
    }
    if (g) g.innerHTML = marks.join('');
    readout.innerHTML = `<li class="logs-readout-head" aria-hidden="true"><span></span><span>Boat</span><span class="logs-num">Speed</span><span class="logs-num">Heading</span><span class="logs-pos">Position</span></li>${rows.join('')}`;
    timeEl.textContent = `${easternClockSec(t)} ${zone} · ${fromGun(t, gun)}`;
    range.value = String(t);
    range.setAttribute('aria-valuetext', `${easternClockSec(t)} ${zone}, ${fromGun(t, gun)}`);
  };

  const stop = (): void => {
    if (timer !== null) cancelAnimationFrame(timer);
    timer = null;
    playBtn.setAttribute('aria-pressed', 'false');
    playBtn.textContent = 'Play';
  };
  const play = (): void => {
    if (t >= t1) t = t0;
    playBtn.setAttribute('aria-pressed', 'true');
    playBtn.textContent = 'Pause';
    let last = performance.now();
    const step = (now: number): void => {
      if (!alive) return;
      t = Math.min(t1, t + (now - last) * PLAY_RATE);
      last = now;
      place();
      if (t >= t1) return stop();
      timer = requestAnimationFrame(step);
    };
    timer = requestAnimationFrame(step);
  };

  range.addEventListener('input', () => {
    stop();
    t = Number(range.value);
    place();
  });
  playBtn.addEventListener('click', () => (timer === null ? play() : stop()));

  const fit = (): void => {
    const width = Math.max(300, Math.round(plotEl.clientWidth || 360));
    proj = projection(
      loaded.map((l) => l.track),
      { width, maxHeight: Math.max(320, Math.round(Math.min(window.innerHeight * 0.62, width * 0.9))), minHeight: 240, pad: 34 },
    );
    draw();
  };
  const onResize = (): void => {
    if (loaded.length) fit();
  };

  void (async () => {
    const got = await Promise.all(
      race.boats.map(async (boat, i) => {
        try {
          const track = await decodePayload(new Uint8Array(await fetchLog(boat.url)));
          return track.t.length ? { boat, track, color: boatColor(i) } : null;
        } catch {
          return null;
        }
      }),
    );
    if (!alive) return;
    loaded = got.filter((x): x is Loaded => !!x);
    if (!loaded.length) {
      plotEl.innerHTML = `<p class="logs-error" role="alert">Couldn't load the tracks. Try again in a minute.</p>`;
      return;
    }
    const ends = loaded.map((l) => l.track.header.endMs ?? l.track.t[l.track.t.length - 1]);
    t1 = Math.max(gun + 60_000, ...ends);
    range.min = String(t0);
    range.max = String(t1);
    t = gun;
    scrubEl.hidden = false;
    fit();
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
