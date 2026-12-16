/**
 * The boat-log pages' markup (pure; src/ui/logs/page.ts and upload.ts put it on screen, and ui/app.ts the chrome of a
 * start's race page: its breadcrumb, title line and foot). Boats by name and
 * sail number ("Rhumb Line (USA 833)"), never an owner or crew; an uploader only as their email domain; times US
 * Eastern. The masthead's "Regattas | Boat logs" tabs (index.html) lead back to the regattas; a page inside a day
 * starts with its breadcrumb under Boat logs. Captions are one line, and the explaining sits in a closed "How to read
 * this" (ui/info.ts).
 */
import type { DayListItem, DayView, MyFile, Resolved, Uploaded } from '../../data/logs/api';
import type { RaceAnalysis } from '../../analysis/types';
import { dayLabel, easternClock, easternClockSec, easternDay, easternZone, startLabel } from '../../data/logs/time';
import { CLASS_LIST } from '../../data/classes';
import { boatLabel } from '../../data/logs/boat';
import { esc } from '../format';
import { infoHtml } from '../info';
import { logsPath } from './paths';

export const ATTRIBUTION = 'Place names © OpenStreetMap contributors';
export const SHARE_LINE = 'Shared with signed-in Recall users. Shown with your email domain only.';
export const SIGNED_OUT_TITLE = 'Boat logs are for signed-in sailors';

/** The app's boat colors, in turn. */
export const boatColor = (i: number): string => `var(--s${(i % 8) + 1})`;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const svg = (body: string, cls = 'logs-ic'): string => `<svg class="${cls}" viewBox="0 0 20 20" aria-hidden="true" focusable="false">${body}</svg>`;
const ICON = {
  next: svg('<path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />', 'logs-ic logs-chev'),
  upload: svg('<path d="M10 13V3.5M6 7.5l4-4 4 4M3.5 12.5v3a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />'),
  file: svg(
    '<path d="M11.5 2.5H6a1.5 1.5 0 0 0-1.5 1.5v12A1.5 1.5 0 0 0 6 17.5h8a1.5 1.5 0 0 0 1.5-1.5V6.5z M11.5 2.5v4h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /><path d="M7.5 12.5c1.2-2.2 2.6-2.2 3.4-.4.7 1.6 1.6 1.4 2.1.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />',
    'logs-ic logs-drop-ic',
  ),
  lock: svg('<rect x="4.5" y="9" width="11" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" fill="none" stroke="currentColor" stroke-width="1.6" />'),
  done: svg('<path d="M4.5 10.5 8 14l7.5-8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />', 'logs-ic logs-ok'),
  failed: svg('<path d="M6 6l8 8M14 6l-8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />', 'logs-ic logs-x'),
};

type Crumb = { text: string; href?: string };

/** Where you are inside Boat logs: "Boat logs › Annapolis, MD › …". The tabs above lead back to the regattas. */
export const crumbsHtml = (parts: Crumb[]): string => {
  if (parts.length < 2) return '';
  return `<nav class="logs-crumbs" aria-label="Breadcrumb"><ol>${parts
    .map((p, i) => {
      const inner = p.href ? `<a href="${esc(p.href)}" data-logs-nav>${esc(p.text)}</a>` : `<span aria-current="page">${esc(p.text)}</span>`;
      return `<li>${i ? '<span class="logs-crumb-sep" aria-hidden="true">›</span>' : ''}${inner}</li>`;
    })
    .join('')}</ol></nav>`;
};

const LOGS_CRUMB: Crumb = { text: 'Boat logs', href: logsPath({ kind: 'days' }) };

// ---- a start's race page (ui/app.ts in its boat-log mode): the regatta race view, with this chrome

/** A start's breadcrumb: "Boat logs › Annapolis, MD · Sun Dec 13 › 1:05 PM start". Plain links: the lists are another page. */
export const raceCrumbsHtml = (v: Pick<DayView, 'day'>, label: string): string =>
  crumbsHtml([LOGS_CRUMB, { text: `${v.day.name} · ${v.day.dateLabel}`, href: logsPath({ kind: 'day', dayId: v.day.id }) }, { text: label }]).replace(/ data-logs-nav/g, '');

/**
 * The race title and its one line, in the regatta view's `#summary`: "1:05 PM start [J/70]" over "Annapolis, MD · Sun
 * Dec 13 · gun 1:05:00 PM EST · 5 boats · 3 legs · Vakaros boat logs". The gun in Eastern time with its zone.
 */
export function logSummaryHtml(r: { label: string; fleet: string | null; gunMs: number }, day: Pick<DayView['day'], 'name' | 'dateLabel'>, boats: number, legs: number): string {
  const line = [day.name, day.dateLabel, `gun ${easternClockSec(r.gunMs)} ${easternZone(r.gunMs)}`, plural(boats, 'boat'), plural(legs, 'leg')].map(esc).join(' · ');
  return `<h2>${esc(r.label)}${r.fleet ? ` <span class="chip">${esc(r.fleet)}</span>` : ''}</h2>
      <p>${line} · <span class="muted">Vakaros boat logs</span></p>`;
}

/** The one plain line when some logs of a start couldn't be read ("Couldn't load 1 of 4 logs."); null when all loaded. */
export function loadNote(failed: number, total: number): string | null {
  if (failed <= 0) return null;
  return `Couldn't load ${failed} of ${total} ${total === 1 ? 'log' : 'logs'}.`;
}

/**
 * Which of the race view's cards a log start shows: what it can't fill is left off, never drawn empty. The start chart,
 * Start Playback and the start table need a pinged line (the analysis's stand-in is no line); the legs table a boat that
 * completed a leg; Rounding & Finish Positions places, which a log never has.
 */
export function logCards(a: Pick<RaceAnalysis, 'boats'>, line: boolean): { start: boolean; playback: boolean; startTable: boolean; legs: boolean; places: false } {
  return { start: line, playback: line, startTable: line, legs: a.boats.some((b) => b.legs.some(Boolean)), places: false };
}

/** A start isn't in its day any more (its logs removed). */
export const GONE_TEXT = "That start isn't here anymore. Its logs may have been removed.";
const UPLOAD_CRUMBS = crumbsHtml([LOGS_CRUMB, { text: 'Upload' }]);

export const footHtml = (): string => `<p class="logs-foot">${esc(ATTRIBUTION)}. Times are US Eastern.</p>`;

/** The days page's own crumbs (also its loading and error states): none, the Boat logs tab says where you are. */
export const homeCrumbsHtml = (): string => '';

export const loadingHtml = (crumbs = homeCrumbsHtml()): string => `${crumbs}<p class="logs-muted logs-loading" role="status">Loading…</p>`;

/** A page heading: the title, one short line under it, and an action at the right (below on a phone). */
const headHtml = (title: string, line: string, action = ''): string => `<section class="logs-head">
  <div class="logs-head-text">
    <h2>${title}</h2>
    ${line ? `<p>${line}</p>` : ''}
  </div>
  ${action}
</section>`;

const uploadBtn = (): string => `<a class="logs-btn" href="${logsPath({ kind: 'upload' })}" data-logs-nav>${ICON.upload}Upload a boat log</a>`;
const mineBtn = (): string => `<a class="logs-btn-quiet" href="${logsPath({ kind: 'mine' })}" data-logs-nav>Your logs</a>`;

const ABOUT_BULLETS = [
  "Each start comes from the race timer on a boat's Vakaros, so a day fills in as more boats upload.",
  'Guns within 30 seconds and 2 km of each other are one start. Starts on the same date within 25 km are one day.',
  "Boats show by name and sail number, never an owner or crew. Other sailors see an uploader's email domain only.",
];

export function signedOutHtml(canSignIn: boolean): string {
  return `${homeCrumbsHtml()}
<section class="card logs-card logs-signedout">
  <h2>${esc(SIGNED_OUT_TITLE)}</h2>
  <p class="logs-caption">Upload your Vakaros logs and see the boats that raced with you.</p>
  ${canSignIn ? '<button type="button" class="logs-btn" data-logs="signin">Sign in</button>' : "<p class=\"logs-muted\">Sign-in isn't open here yet.</p>"}
</section>`;
}

export function errorHtml(message: string, crumbs = homeCrumbsHtml()): string {
  return `${crumbs}
<section class="card logs-card">
  <h2>Couldn't load boat logs</h2>
  <p class="logs-caption">${esc(message)}</p>
  <div class="logs-actions logs-actions-start"><a class="logs-btn-quiet" href="${logsPath({ kind: 'days' })}" data-logs-nav>Back to boat logs</a></div>
</section>`;
}

/** "Annapolis, MD · Sun Dec 6 · 3 starts · 5 boats" */
export const dayLine = (d: Pick<DayListItem, 'name' | 'dateLabel' | 'starts' | 'boats'>): string => `${d.name} · ${d.dateLabel} · ${plural(d.starts, 'start')} · ${plural(d.boats, 'boat')}`;

export function daysHtml(o: { days: DayListItem[]; next: string | null; q: string; loadingMore?: boolean }): string {
  const list = o.days.length
    ? `<ul class="logs-days">${o.days
        .map(
          (d) =>
            `<li><a href="${esc(logsPath({ kind: 'day', dayId: d.id }))}" data-logs-nav aria-label="${esc(dayLine(d))}"><span class="logs-day-text"><strong>${esc(d.name)}</strong><span class="logs-day-sub"><span class="logs-day-dot"> · </span>${esc(d.dateLabel)} · ${plural(d.starts, 'start')} · ${plural(d.boats, 'boat')}</span></span>${ICON.next}</a></li>`,
        )
        .join('')}</ul>`
    : `<p class="logs-empty">${o.q ? `Nothing matches “${esc(o.q)}”.` : 'No boat logs yet. Upload yours and it starts the first day.'}</p>`;
  return `${homeCrumbsHtml()}
${headHtml('Boat logs', 'Races sorted by day from sailors’ own Vakaros logs.', `<div class="logs-head-acts">${mineBtn()}${uploadBtn()}</div>`)}
<div class="logs-tools">
  <form class="logs-search" role="search" data-logs="search">
    <label><span class="vh">Search places</span><input type="search" name="q" value="${esc(o.q)}" placeholder="Search places" autocomplete="off" spellcheck="false" /></label>
  </form>
  ${infoHtml(ABOUT_BULLETS)}
</div>
${list}
${o.next ? `<p class="logs-more"><button type="button" class="logs-btn-quiet" data-logs="more" data-before="${esc(o.next)}"${o.loadingMore ? ' disabled' : ''}>${o.loadingMore ? 'Loading…' : 'Older days'}</button></p>` : ''}
${footHtml()}`;
}

export const uploaderLine = (b: { mine: boolean; by: string }): string =>
  b.mine ? 'uploaded by you' : b.by ? `uploaded by ${/^[aeiou]/i.test(b.by) ? 'an' : 'a'} ${b.by} sailor` : 'uploaded by a Recall sailor';

export const JOINED_TITLE = "This boat's own timer read another gun, or it was away from the line at the gun. It's in this start because it sailed the race with these boats.";

/** A boat that joined a start by sailing it: its own gun, Eastern ("own gun 1:52:00 PM"). */
export const joinedChip = (gunMs: number): string => `<span class="chip" title="${esc(JOINED_TITLE)}">own gun ${esc(easternClockSec(gunMs))}</span>`;

/** "1:55 PM start · 3 boats" */
export const raceLine = (r: { label: string; boats: unknown[] }): string => `${r.label} · ${plural(r.boats.length, 'boat')}`;

export function dayHtml(v: DayView, removing: string | null = null): string {
  const zone = v.races[0] ? easternZone(v.races[0].gunMs) : '';
  const races = v.races
    .map((r) => {
      const href = logsPath({ kind: 'race', dayId: v.day.id, raceId: r.id });
      const boats = r.boats
        .map(
          (b, i) => `<li>
  <span class="logs-sw" style="background:${boatColor(i)}" aria-hidden="true"></span>
  <span class="logs-boat"><strong>${esc(boatLabel(b))}</strong>${b.boatClass ? ` <span class="logs-class">${esc(b.boatClass)}</span>` : ''}${b.second ? ' <span class="chip">second log</span>' : ''}${b.joined ? ` ${joinedChip(b.gunMs)}` : ''}
  <span class="logs-by">${esc(uploaderLine(b))}</span></span>
  ${b.mine ? `<button type="button" class="logs-remove logs-btn-quiet" data-logs="remove" data-file="${esc(b.fileId)}" data-boat="${esc(boatLabel(b))}"${removing === b.fileId ? ' disabled' : ''}>${removing === b.fileId ? 'Removing…' : 'Remove'}</button>` : ''}
</li>`,
        )
        .join('');
      return `<section class="card logs-race">
  <div class="logs-race-head">
    <h3><a href="${esc(href)}">${esc(raceLine(r))}</a>${r.fleet ? ` <span class="chip">${esc(r.fleet)}</span>` : ''}</h3>
    <a class="act-chip logs-replay" href="${esc(href)}">Replay</a>
  </div>
  <ul class="logs-boats">${boats}</ul>
</section>`;
    })
    .join('');
  return `${crumbsHtml([LOGS_CRUMB, { text: v.day.name }])}
${headHtml(esc(v.day.name), `${esc(dayLabel(v.day.date))}${zone ? ` · times ${zone}` : ''} · ${plural(v.races.length, 'start')}`, uploadBtn())}
<div class="logs-races">${races || '<p class="logs-empty">Every log from this day has been removed.</p>'}</div>
${footHtml()}`;
}

// ---- your logs

export const MINE_TITLE = 'Your logs';
export const MINE_EMPTY = "You haven't uploaded any logs yet.";
const MINE_CRUMBS = crumbsHtml([LOGS_CRUMB, { text: MINE_TITLE }]);

/** "Uploaded Sun Dec 6, 4:12 PM EST" */
export const uploadedLine = (t: number): string => `Uploaded ${dayLabel(easternDay(t))}, ${easternClock(t)} ${easternZone(t)}`;

/** Under a list cut at `n`: "Showing your 500 most recent logs." */
export const mineCappedLine = (n: number): string => `Showing your ${n.toLocaleString('en-US')} most recent logs.`;

/** Every log the signed-in sailor uploaded, newest first, each with its day, its starts and a Remove; `capped` when the list was cut. */
export function mineHtml(o: { files: MyFile[]; capped?: number | null; removing?: string | null; error?: string }): string {
  const rows = o.files
    .map((f) => {
      const boat = boatLabel(f);
      const starts = f.starts
        .map((r) => `<a class="act-chip logs-mine-start" href="${esc(logsPath({ kind: 'race', dayId: r.dayId, raceId: r.id }))}">${esc(r.label)}</a>`)
        .join('');
      const busy = o.removing === f.fileId;
      return `<li>
  <div class="logs-mine-text">
    <span class="logs-boat"><strong>${esc(boat)}</strong>${f.boatClass ? ` <span class="logs-class">${esc(f.boatClass)}</span>` : ''}</span>
    <span class="logs-mine-sub"><a href="${esc(logsPath({ kind: 'day', dayId: f.day.id }))}" data-logs-nav>${esc(f.day.name)}</a> · ${esc(f.day.dateLabel)} · ${plural(f.starts.length, 'start')}</span>
    <span class="logs-mine-starts">${starts}</span>
    <span class="logs-by">${esc(uploadedLine(f.uploadedAt))}</span>
  </div>
  <button type="button" class="logs-remove logs-btn-quiet" data-logs="remove" data-file="${esc(f.fileId)}" data-boat="${esc(boat)}"${busy ? ' disabled' : ''}>${busy ? 'Removing…' : 'Remove'}</button>
</li>`;
    })
    .join('');
  return `${MINE_CRUMBS}
${headHtml(MINE_TITLE, 'Every boat log you’ve uploaded, newest first.', uploadBtn())}
${o.error ? `<p class="logs-error" role="alert">${esc(o.error)}</p>` : ''}
${rows ? `<ul class="logs-mine">${rows}</ul>` : `<p class="logs-empty">${esc(MINE_EMPTY)}</p>`}
${rows && o.capped ? `<p class="logs-mine-capped">${esc(mineCappedLine(o.capped))}</p>` : ''}
${footHtml()}`;
}

export const mineLoadingHtml = (): string => loadingHtml(MINE_CRUMBS);

// ---- the upload flow

export interface ReviewRace {
  gunMs: number;
  endMs: number;
  estimatedEnd: boolean;
  skip: 'short' | 'still' | null;
  include: boolean;
  resolved: Resolved | null;
}

export interface ReviewModel {
  fileName: string;
  races: ReviewRace[];
  over: number;
  name: string;
  sail: string;
  boatClass: string;
  /** The boat fields' problem (boat.ts checkBoat), shown under them. */
  boatError?: { field: 'name' | 'sail' | 'both'; message: string };
  error?: string;
}

const UPLOAD_BULLETS = [
  'Recall reads the file on your device and finds each start from the race timer on your Vakaros.',
  'Only the races leave your device, from 5 minutes before each gun to 2 minutes after the race ends. The sail out and the dock stay with you.',
  'Each start joins the day and start other boats uploaded, so you can replay them together.',
  "Boats show by name and sail number. Put the boat's name, not an owner's or crew's.",
  SHARE_LINE,
];

const shareHtml = (): string => `<p class="logs-share">${ICON.lock}<span>${esc(SHARE_LINE)}</span></p>`;

/** Why a picked file can't be read, in a sailor's words (the worker's error code: parse.ts VkxError). */
export function readErrorText(fileName: string, code?: string): string {
  if (code === 'not-vkx') return `“${fileName}” isn't a Vakaros .vkx log.`;
  if (code === 'empty') return `“${fileName}” has no GPS positions in it, so there's nothing to upload.`;
  return `Couldn't read “${fileName}”. The file may be cut short, or too large for this device.`;
}

export const pickHtml = (o: { busy?: string; error?: string; dragging?: boolean } = {}): string => `${UPLOAD_CRUMBS}
${headHtml('Upload a boat log', 'Pick the .vkx file from your Vakaros.')}
<section class="card logs-card logs-pick">
  <div class="logs-drop${o.dragging ? ' logs-drop-on' : ''}${o.busy ? ' logs-drop-busy' : ''}" data-logs="drop">
    ${ICON.file}
    <label class="logs-btn logs-file"><input type="file" accept=".vkx" data-logs="file"${o.busy ? ' disabled' : ''} />${o.busy ? 'Reading…' : 'Choose a .vkx file'}</label>
    <p class="logs-drop-hint">${o.busy ? `<span role="status">${esc(o.busy)}</span>` : 'or drop it here'}</p>
  </div>
  ${o.error ? `<p class="logs-error" role="alert">${esc(o.error)}</p>` : ''}
  <div class="logs-pick-foot">${shareHtml()}${infoHtml(UPLOAD_BULLETS)}</div>
</section>
${footHtml()}`;

export const noTimerHtml = (fileName: string): string => `${UPLOAD_CRUMBS}
<section class="card logs-card">
  <h2>This log has no start timer</h2>
  <p class="logs-caption"><strong>${esc(fileName)}</strong> doesn't have a start from the Vakaros timer, so Recall can't sort it into races yet.</p>
  ${infoHtml(['Next time, start the countdown on the Vakaros before the gun and the start is saved with the log.', 'Setting the start yourself is coming later.'])}
  <div class="logs-actions logs-actions-start"><button type="button" class="logs-btn-quiet" data-logs="again">Choose another file</button></div>
</section>`;

const SKIP_TEXT: Record<'short' | 'still', string> = {
  short: 'Skipped: under 10 minutes logged after the start.',
  still: 'Skipped: the boat sailed under 1 km in this race.',
};

function joinsLine(r: ReviewRace): string {
  const res = r.resolved;
  if (!res) return '';
  if (!res.day) return `Starts a new day on ${res.dateLabel}: a new place, named after upload.`;
  if (!res.race) return `Joins ${res.day.name} · ${res.dateLabel}, as a new start.`;
  return `Joins ${res.day.name} · ${res.dateLabel} · ${res.race.label} · ${plural(res.race.boats, 'boat')} so far.`;
}

function reviewRaceHtml(r: ReviewRace): string {
  const head = `<strong>${esc(`${easternClock(r.gunMs)} ${easternZone(r.gunMs)} start`)}</strong> · ${esc(dayLabel(easternDay(r.gunMs)))}`;
  const end = `Ends ${esc(easternClock(r.endMs))}${r.estimatedEnd ? ' <span class="chip">estimated end</span>' : ''}`;
  const joins = joinsLine(r);
  const body = `<span class="logs-rv-main">${head}</span><span class="logs-rv-sub">${end}</span>${joins ? `<span class="logs-rv-sub">${esc(joins)}</span>` : ''}`;
  if (!r.skip) return `<li class="logs-rv">${body}</li>`;
  return `<li class="logs-rv logs-rv-skip">${body}<span class="logs-rv-sub">${esc(SKIP_TEXT[r.skip])}</span>
  <label class="logs-switch"><input type="checkbox" role="switch" data-logs="include" data-gun="${r.gunMs}"${r.include ? ' checked' : ''} /> Include anyway</label></li>`;
}

export const BOAT_HINT = 'Boat name, sail number, or both.';

/** The boat's name and sail number, at least one; the problem sits under both fields, outside their labels. */
export function boatFieldsHtml(m: Pick<ReviewModel, 'name' | 'sail' | 'boatError'>): string {
  const e = m.boatError;
  const bad = (f: 'name' | 'sail'): string => (e && (e.field === f || e.field === 'both') ? ' aria-invalid="true"' : '');
  return `<fieldset class="logs-boat-set" aria-describedby="logs-boat-hint logs-boat-err">
    <legend>Boat</legend>
    <p id="logs-boat-hint" class="logs-hint">${esc(BOAT_HINT)}</p>
    <div class="logs-fields">
      <div class="logs-field"><label for="logs-boat-name">Boat name</label>
        <input id="logs-boat-name" type="text" name="boatName" value="${esc(m.name)}" placeholder="Rhumb Line" maxlength="40" autocomplete="off" autocorrect="off" autocapitalize="words" spellcheck="false" data-logs="boat" aria-describedby="logs-boat-err"${bad('name')} />
      </div>
      <div class="logs-field"><label for="logs-sail">Sail number</label>
        <input id="logs-sail" type="text" name="sail" value="${esc(m.sail)}" placeholder="USA 833" maxlength="20" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" data-logs="boat" aria-describedby="logs-boat-err"${bad('sail')} />
      </div>
    </div>
    <div id="logs-boat-err" class="logs-field-err" aria-live="polite">${e ? `<p class="logs-error">${esc(e.message)}</p>` : ''}</div>
  </fieldset>`;
}

export function reviewHtml(m: ReviewModel): string {
  const found = m.races.filter((r) => !r.skip);
  const skipped = m.races.filter((r) => r.skip);
  const picked = m.races.filter((r) => !r.skip || r.include).length;
  const options = CLASS_LIST.map((c) => `<option value="${esc(c)}"${c === m.boatClass ? ' selected' : ''}>${esc(c)}</option>`).join('');
  return `${UPLOAD_CRUMBS}
<form class="card logs-card logs-review" data-logs="review" novalidate>
  <h2>Check your log</h2>
  <p class="logs-caption logs-muted">${esc(m.fileName)} · ${plural(m.races.length, 'start')} found${skipped.length ? `, ${skipped.length} skipped` : ''}</p>
  ${found.length ? `<ul class="logs-rvs">${found.map(reviewRaceHtml).join('')}</ul>` : ''}
  ${skipped.length ? `<ul class="logs-rvs">${skipped.map(reviewRaceHtml).join('')}</ul>` : ''}
  ${m.over ? `<p class="logs-muted">This file has ${plural(m.over, 'more start')} after these; Recall takes the first 12.</p>` : ''}
  ${boatFieldsHtml(m)}
  <div class="logs-fields">
    <div class="logs-field"><label for="logs-class">Class <span class="logs-opt">(optional)</span></label>
      <select id="logs-class" name="boatClass"><option value="">Not set</option>${options}</select>
    </div>
  </div>
  ${shareHtml()}
  ${m.error ? `<p class="logs-error" role="alert">${esc(m.error)}</p>` : ''}
  <div class="logs-actions">
    <button type="button" class="logs-btn-quiet" data-logs="again">Choose another file</button>
    <button type="submit" class="logs-btn"${picked ? '' : ' disabled'}>${ICON.upload}Upload ${plural(picked, 'start')}</button>
  </div>
</form>`;
}

export type RaceProgress = { gunMs: number; state: 'waiting' | 'uploading' | 'done' | 'failed'; message?: string };

const PROGRESS_TEXT: Record<RaceProgress['state'], string> = { waiting: 'Waiting', uploading: 'Uploading…', done: 'Uploaded', failed: "Couldn't upload" };

const failedRowHtml = (r: RaceProgress): string =>
  `<li class="logs-pg-failed">${ICON.failed}<span class="logs-pg-text"><strong>${esc(startLabel(r.gunMs))}</strong><span class="logs-pg-msg">${esc(r.message ?? "Couldn't upload")}</span></span></li>`;

export function progressHtml(rows: RaceProgress[]): string {
  return `${UPLOAD_CRUMBS}
<section class="card logs-card">
  <h2>Uploading</h2>
  <ul class="logs-progress" aria-live="polite">${rows
    .map((r) =>
      r.state === 'failed'
        ? failedRowHtml(r)
        : `<li class="logs-pg-${r.state}">${r.state === 'done' ? ICON.done : '<span class="logs-ic logs-dot" aria-hidden="true"></span>'}<span class="logs-pg-text"><strong>${esc(startLabel(r.gunMs))}</strong><span class="logs-pg-msg">${PROGRESS_TEXT[r.state]}</span></span></li>`,
    )
    .join('')}</ul>
</section>`;
}

export function doneHtml(o: { boat: string; done: Uploaded[]; failed: RaceProgress[] }): string {
  const days = new Map<string, Uploaded>();
  for (const u of o.done) if (!days.has(u.dayId)) days.set(u.dayId, u);
  const replaced = o.done.reduce((s, u) => s + u.replaced, 0);
  const links = [...days.values()]
    .map((u) => `<a class="logs-btn" href="${esc(logsPath({ kind: 'day', dayId: u.dayId }))}" data-logs-nav>See ${esc(u.day.name)} · ${esc(u.day.dateLabel)}</a>`)
    .join('');
  const doneRows = o.done
    .map((u) => `<li class="logs-pg-done">${ICON.done}<span class="logs-pg-text"><strong>${esc(u.race.label)}</strong><span class="logs-pg-msg">${esc(u.day.name)} · ${esc(u.day.dateLabel)}</span></span></li>`)
    .join('');
  return `${UPLOAD_CRUMBS}
<section class="card logs-card logs-done">
  <h2>${o.done.length ? `${esc(o.boat)} is up` : 'Nothing was uploaded'}</h2>
  ${o.done.length ? `<p class="logs-caption logs-muted">${plural(o.done.length, 'start')} added.</p>` : ''}
  <ul class="logs-progress">${doneRows}${o.failed.map(failedRowHtml).join('')}</ul>
  ${replaced ? `<p class="logs-muted">This replaced your earlier log of ${esc(o.boat)} in ${plural(replaced, 'start')}.</p>` : ''}
  <div class="logs-actions logs-actions-start">${links}<button type="button" class="logs-btn-quiet" data-logs="again">Upload another log</button></div>
</section>`;
}
