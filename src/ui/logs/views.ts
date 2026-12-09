/**
 * The boat-log pages' markup (pure; src/ui/logs/page.ts, upload.ts and replay.ts put it on screen). Sail numbers only,
 * never names; an uploader only as their email domain; times US Eastern.
 */
import type { DayListItem, DayView, Resolved, Uploaded } from '../../data/logs/api';
import { dayLabel, easternClock, easternDay, easternZone, startLabel } from '../../data/logs/time';
import { CLASS_LIST } from '../../data/classes';
import { esc } from '../format';
import { logsPath } from './paths';

export const ATTRIBUTION = 'Place names © OpenStreetMap contributors';
export const SHARE_LINE = 'Shared with signed-in Recall users. Shown with your email domain only.';
export const SIGNED_OUT_TITLE = 'Boat logs are for signed-in sailors';

/** The app's boat colors, in turn. */
export const boatColor = (i: number): string => `var(--s${(i % 8) + 1})`;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const crumbsHtml = (parts: { text: string; href?: string }[]): string =>
  `<nav class="logs-crumbs" aria-label="Breadcrumb">${parts.map((p) => (p.href ? `<a href="${esc(p.href)}" data-logs-nav>${esc(p.text)}</a>` : `<span aria-current="page">${esc(p.text)}</span>`)).join('<span class="logs-crumb-sep" aria-hidden="true">›</span>')}</nav>`;

export const footHtml = (): string => `<p class="logs-foot">${esc(ATTRIBUTION)}. Times are US Eastern.</p>`;

export function signedOutHtml(canSignIn: boolean): string {
  return `<section class="card logs-card logs-signedout">
  <h2>${esc(SIGNED_OUT_TITLE)}</h2>
  <p>Upload your Vakaros logs and see the other boats that raced with you. Recall sorts them into days and starts by each boat's start timer.</p>
  ${canSignIn ? '<button type="button" class="logs-btn" data-logs="signin">Sign in</button>' : "<p class=\"logs-muted\">Sign-in isn't open here yet.</p>"}
</section>`;
}

/** "Annapolis, MD · Sun Dec 6 · 3 starts · 5 boats" */
export const dayLine = (d: Pick<DayListItem, 'name' | 'dateLabel' | 'starts' | 'boats'>): string => `${d.name} · ${d.dateLabel} · ${plural(d.starts, 'start')} · ${plural(d.boats, 'boat')}`;

export function daysHtml(o: { days: DayListItem[]; next: string | null; q: string; loadingMore?: boolean }): string {
  const list = o.days.length
    ? `<ul class="logs-days">${o.days
        .map(
          (d) =>
            `<li><a href="${esc(logsPath({ kind: 'day', dayId: d.id }))}" data-logs-nav aria-label="${esc(dayLine(d))}"><strong>${esc(d.name)}</strong><span> · ${esc(d.dateLabel)} · ${plural(d.starts, 'start')} · ${plural(d.boats, 'boat')}</span></a></li>`,
        )
        .join('')}</ul>`
    : `<p class="logs-empty">${o.q ? `Nothing matches “${esc(o.q)}”.` : 'No boat logs yet. Upload yours and it starts the first day.'}</p>`;
  return `<section class="logs-head">
  <div class="logs-head-text">
    <h2>Boat logs</h2>
    <p>Vakaros logs uploaded by signed-in sailors, sorted into days and starts by each boat's start timer.</p>
  </div>
  <a class="logs-btn" href="${logsPath({ kind: 'upload' })}" data-logs-nav>Upload a boat log</a>
</section>
<form class="logs-search" role="search" data-logs="search">
  <label><span class="vh">Search places</span><input type="search" name="q" value="${esc(o.q)}" placeholder="Search places" autocomplete="off" spellcheck="false" /></label>
</form>
${list}
${o.next ? `<p class="logs-more"><button type="button" class="logs-btn-quiet" data-logs="more" data-before="${esc(o.next)}"${o.loadingMore ? ' disabled' : ''}>${o.loadingMore ? 'Loading…' : 'Older days'}</button></p>` : ''}
${footHtml()}`;
}

export const uploaderLine = (b: { mine: boolean; by: string }): string =>
  b.mine ? 'uploaded by you' : b.by ? `uploaded by ${/^[aeiou]/i.test(b.by) ? 'an' : 'a'} ${b.by} sailor` : 'uploaded by a Recall sailor';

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
  <span class="logs-boat"><strong>${esc(b.sail)}</strong>${b.boatClass ? ` <span class="logs-class">${esc(b.boatClass)}</span>` : ''}${b.second ? ' <span class="chip">second log</span>' : ''}
  <span class="logs-by">${esc(uploaderLine(b))}</span></span>
  ${b.mine ? `<button type="button" class="logs-remove linkish" data-logs="remove" data-file="${esc(b.fileId)}" data-sail="${esc(b.sail)}"${removing === b.fileId ? ' disabled' : ''}>${removing === b.fileId ? 'removing…' : 'remove'}</button>` : ''}
</li>`,
        )
        .join('');
      return `<section class="card logs-race">
  <h3><a href="${esc(href)}" data-logs-nav>${esc(raceLine(r))}</a>${r.fleet ? ` <span class="chip">${esc(r.fleet)}</span>` : ''}</h3>
  <ul class="logs-boats">${boats}</ul>
  <a class="act-chip logs-replay" href="${esc(href)}" data-logs-nav>Replay</a>
</section>`;
    })
    .join('');
  return `${crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: v.day.name }])}
<section class="logs-head">
  <div class="logs-head-text">
    <h2>${esc(v.day.name)}</h2>
    <p>${esc(dayLabel(v.day.date))}${zone ? ` · times ${zone}` : ''} · ${plural(v.races.length, 'start')}</p>
  </div>
  <a class="logs-btn" href="${logsPath({ kind: 'upload' })}" data-logs-nav>Upload a boat log</a>
</section>
${races || '<p class="logs-empty">Every log from this day has been removed.</p>'}
${footHtml()}`;
}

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
  sail: string;
  boatClass: string;
  sailError?: string;
  error?: string;
}

export const pickHtml = (o: { busy?: string; error?: string } = {}): string => `${crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: 'Upload' }])}
<section class="card logs-card logs-pick">
  <h2>Upload a boat log</h2>
  <p>Pick a Vakaros <strong>.vkx</strong> file. Recall finds each start from the boat's start timer and adds it to that day, so you can see the other boats that raced with you.</p>
  <label class="logs-btn logs-file"><input type="file" accept=".vkx" data-logs="file"${o.busy ? ' disabled' : ''} />${o.busy ? 'Reading…' : 'Choose a .vkx file'}</label>
  ${o.busy ? `<p class="logs-muted" role="status">${esc(o.busy)}</p>` : ''}
  ${o.error ? `<p class="logs-error" role="alert">${esc(o.error)}</p>` : ''}
  <p class="logs-muted">${esc(SHARE_LINE)}</p>
</section>
${footHtml()}`;

export const noTimerHtml = (fileName: string): string => `${crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: 'Upload' }])}
<section class="card logs-card">
  <h2>This log has no start timer</h2>
  <p><strong>${esc(fileName)}</strong> doesn't have a start from the Vakaros timer, so Recall can't sort it into races yet. Setting the start yourself is coming later.</p>
  <p>Next time, start the countdown on the Vakaros before the gun and the start is saved with the log.</p>
  <p><button type="button" class="logs-btn-quiet" data-logs="again">Choose another file</button></p>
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

export function reviewHtml(m: ReviewModel): string {
  const found = m.races.filter((r) => !r.skip);
  const skipped = m.races.filter((r) => r.skip);
  const picked = m.races.filter((r) => !r.skip || r.include).length;
  const options = CLASS_LIST.map((c) => `<option value="${esc(c)}"${c === m.boatClass ? ' selected' : ''}>${esc(c)}</option>`).join('');
  return `${crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: 'Upload' }])}
<form class="card logs-card logs-review" data-logs="review" novalidate>
  <h2>Check your log</h2>
  <p class="logs-muted">${esc(m.fileName)} · ${plural(m.races.length, 'start')} found${skipped.length ? `, ${skipped.length} skipped` : ''}</p>
  ${found.length ? `<ul class="logs-rvs">${found.map(reviewRaceHtml).join('')}</ul>` : ''}
  ${skipped.length ? `<ul class="logs-rvs">${skipped.map(reviewRaceHtml).join('')}</ul>` : ''}
  ${m.over ? `<p class="logs-muted">This file has ${plural(m.over, 'more start')} after these; Recall takes the first 12.</p>` : ''}
  <div class="logs-fields">
    <label class="logs-field"><span>Sail number</span>
      <input type="text" name="sail" value="${esc(m.sail)}" placeholder="USA 833" required maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false"${m.sailError ? ' aria-invalid="true" aria-describedby="logs-sail-err"' : ''} />
    </label>
    <label class="logs-field"><span>Class <span class="logs-opt">(optional)</span></span>
      <select name="boatClass"><option value="">Not set</option>${options}</select>
    </label>
  </div>
  ${m.sailError ? `<p id="logs-sail-err" class="logs-error" role="alert">${esc(m.sailError)}</p>` : ''}
  <p class="logs-share">${esc(SHARE_LINE)}</p>
  ${m.error ? `<p class="logs-error" role="alert">${esc(m.error)}</p>` : ''}
  <div class="logs-actions">
    <button type="button" class="logs-btn-quiet" data-logs="again">Choose another file</button>
    <button type="submit" class="logs-btn"${picked ? '' : ' disabled'}>Upload ${plural(picked, 'start')}</button>
  </div>
</form>`;
}

export type RaceProgress = { gunMs: number; state: 'waiting' | 'uploading' | 'done' | 'failed'; message?: string };

const PROGRESS_TEXT: Record<RaceProgress['state'], string> = { waiting: 'Waiting', uploading: 'Uploading…', done: 'Uploaded', failed: "Couldn't upload" };

export function progressHtml(rows: RaceProgress[]): string {
  return `${crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: 'Upload' }])}
<section class="card logs-card">
  <h2>Uploading</h2>
  <ul class="logs-progress" aria-live="polite">${rows
    .map((r) => `<li class="logs-pg-${r.state}"><strong>${esc(startLabel(r.gunMs))}</strong> <span>${PROGRESS_TEXT[r.state]}${r.message ? `: ${esc(r.message)}` : ''}</span></li>`)
    .join('')}</ul>
</section>`;
}

export function doneHtml(o: { sail: string; done: Uploaded[]; failed: RaceProgress[] }): string {
  const days = new Map<string, Uploaded>();
  for (const u of o.done) if (!days.has(u.dayId)) days.set(u.dayId, u);
  const replaced = o.done.reduce((s, u) => s + u.replaced, 0);
  const links = [...days.values()]
    .map((u) => `<li><a class="logs-btn" href="${esc(logsPath({ kind: 'day', dayId: u.dayId }))}" data-logs-nav>See ${esc(u.day.name)} · ${esc(u.day.dateLabel)}</a></li>`)
    .join('');
  return `${crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: 'Upload' }])}
<section class="card logs-card logs-done">
  <h2>${o.done.length ? `${esc(o.sail)} is up` : 'Nothing was uploaded'}</h2>
  ${o.done.length ? `<ul class="logs-done-list">${o.done.map((u) => `<li><strong>${esc(u.race.label)}</strong> · ${esc(u.day.name)} · ${esc(u.day.dateLabel)}</li>`).join('')}</ul>` : ''}
  ${replaced ? `<p class="logs-muted">This replaced your earlier log of ${esc(o.sail)} in ${plural(replaced, 'start')}.</p>` : ''}
  ${o.failed.length ? `<ul class="logs-progress">${o.failed.map((r) => `<li class="logs-pg-failed"><strong>${esc(startLabel(r.gunMs))}</strong> <span>${esc(r.message ?? "Couldn't upload")}</span></li>`).join('')}</ul>` : ''}
  <ul class="logs-done-links">${links}</ul>
  <p><button type="button" class="logs-btn-quiet" data-logs="again">Upload another log</button></p>
</section>`;
}
