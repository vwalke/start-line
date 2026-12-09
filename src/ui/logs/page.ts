/**
 * The boat-log pages (`/regattas/logs` and below, src/ui/logs/paths.ts): a page of their own, loaded instead of the
 * race app. Signed out, a short card with the account sheet's sign-in and nothing fetched; signed in, the days, a
 * day's starts, one start's replay, your own logs (to open or remove), or the upload flow. Moves between them push history entries; back and forward
 * re-render from the path.
 */
import { createPaywall } from '../paywall';
import { deleteFile, getDay, listDays, listMine, LogsError, type DayListItem, type MyFile } from '../../data/logs/api';
import { parseLogsPath, logsPath, type LogsView } from './paths';
import { crumbsHtml, dayHtml, daysHtml, errorHtml, loadingHtml, mineHtml, mineLoadingHtml, MINE_TITLE, signedOutHtml } from './views';
import { startUpload, type UploadFlow } from './upload';
import { startReplay, type Replay } from './replay';

export function startLogs(): void {
  const root = document.getElementById('logs');
  if (!root) return;
  root.hidden = false;
  let signedIn = false;
  let canSignIn = false;
  let gen = 0;
  let child: UploadFlow | Replay | null = null;
  let days: { list: DayListItem[]; next: string | null; q: string } | null = null;
  /** Your logs as last shown, so a Remove takes its row out without a reload. */
  let mine: MyFile[] | null = null;
  let mineCapped: number | null = null;

  const paywall = createPaywall({
    onChange: () => void syncMe(),
    notice: () => undefined,
    eventTitle: () => '',
  });

  const failHtml = (e: unknown): string => errorHtml(e instanceof LogsError ? e.message : 'Something went wrong. Try again in a minute.');
  /** Inside a day while it loads: the way back to the days. */
  const dayLoading = (): string => loadingHtml(crumbsHtml([{ text: 'Boat logs', href: logsPath({ kind: 'days' }) }, { text: 'Loading…' }]));

  async function show(view: LogsView): Promise<void> {
    const my = ++gen;
    child?.destroy();
    child = null;
    if (!signedIn) {
      root!.innerHTML = signedOutHtml(canSignIn);
      return;
    }
    try {
      if (view.kind === 'upload') {
        child = startUpload(root!);
        return;
      }
      if (view.kind === 'mine') {
        root!.innerHTML = mineLoadingHtml();
        const got = await listMine();
        if (my !== gen) return;
        mine = got.files;
        mineCapped = got.capped ?? null;
        root!.innerHTML = mineHtml({ files: mine, capped: mineCapped });
        document.title = `${MINE_TITLE} | Boat logs | Recall`;
        return;
      }
      if (view.kind === 'days') {
        const q = new URLSearchParams(location.search).get('q')?.trim() ?? '';
        if (!days || days.q !== q) {
          root!.innerHTML = loadingHtml();
          const got = await listDays({ q });
          if (my !== gen) return;
          days = { list: got.days, next: got.next, q };
        }
        root!.innerHTML = daysHtml({ days: days.list, next: days.next, q });
        return;
      }
      root!.innerHTML = dayLoading();
      const day = await getDay(view.dayId);
      if (my !== gen) return;
      if (view.kind === 'day') {
        root!.innerHTML = dayHtml(day);
        document.title = `${day.day.name} · ${day.day.dateLabel} | Boat logs | Recall`;
      } else {
        child = startReplay(root!, day, view.raceId);
        const r = day.races.find((x) => x.id === view.raceId);
        document.title = `${r ? `${r.label} · ` : ''}${day.day.name} | Boat logs | Recall`;
      }
    } catch (e) {
      if (my !== gen) return;
      if (e instanceof LogsError && e.code === 'signin') {
        signedIn = false;
        root!.innerHTML = signedOutHtml(canSignIn);
        return;
      }
      root!.innerHTML = failHtml(e);
    }
  }

  const go = (path: string, push = true): void => {
    const u = new URL(path, location.href);
    if (push && `${u.pathname}${u.search}` !== `${location.pathname}${location.search}`) history.pushState(null, '', `${u.pathname}${u.search}`);
    document.title = 'Boat logs | Recall';
    void show(parseLogsPath(u.pathname));
    scrollTo(0, 0);
  };

  async function syncMe(): Promise<void> {
    const me = paywall.me();
    canSignIn = me.paywall;
    const now = me.paywall && !!me.user;
    if (now !== signedIn || !root!.innerHTML) {
      signedIn = now;
      days = null;
      await show(parseLogsPath(location.pathname));
    }
  }

  root.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement;
    const a = t.closest<HTMLAnchorElement>('a[data-logs-nav]');
    if (a && !(ev as MouseEvent).metaKey && !(ev as MouseEvent).ctrlKey && !(ev as MouseEvent).shiftKey && (ev as MouseEvent).button === 0) {
      ev.preventDefault();
      go(a.getAttribute('href') ?? logsPath({ kind: 'days' }));
      return;
    }
    const b = t.closest<HTMLButtonElement>('button[data-logs]');
    if (!b) return;
    if (b.dataset.logs === 'signin') paywall.signIn(location.pathname);
    else if (b.dataset.logs === 'more' && days) void more(b.dataset.before ?? '');
    else if (b.dataset.logs === 'remove') void remove(b.dataset.file ?? '', b.dataset.boat ?? '');
  });
  // The Boat logs tab, from inside a day or the upload: back to the days without reloading the page.
  document.querySelector<HTMLAnchorElement>('.area-tab[data-area="logs"]')?.addEventListener('click', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
    ev.preventDefault();
    go(logsPath({ kind: 'days' }));
  });
  root.addEventListener('submit', (ev) => {
    const f = ev.target as HTMLFormElement;
    if (f.dataset.logs !== 'search') return;
    ev.preventDefault();
    const q = (new FormData(f).get('q') ?? '').toString().trim();
    go(q ? `${logsPath({ kind: 'days' })}?q=${encodeURIComponent(q)}` : logsPath({ kind: 'days' }));
  });
  addEventListener('popstate', () => {
    document.title = 'Boat logs | Recall';
    void show(parseLogsPath(location.pathname));
  });

  async function more(before: string): Promise<void> {
    if (!days || !before) return;
    const cur = days;
    root!.innerHTML = daysHtml({ days: cur.list, next: cur.next, q: cur.q, loadingMore: true });
    try {
      const got = await listDays({ q: cur.q, before });
      if (days !== cur) return;
      days = { list: [...cur.list, ...got.days], next: got.next, q: cur.q };
    } catch {
      /* keep what is shown; the button comes back */
    }
    if (parseLogsPath(location.pathname).kind === 'days' && days) root!.innerHTML = daysHtml({ days: days.list, next: days.next, q: days.q });
  }

  async function remove(fileId: string, boat: string): Promise<void> {
    const view = parseLogsPath(location.pathname);
    if ((view.kind !== 'day' && view.kind !== 'mine') || !fileId) return;
    if (!confirm(`Remove your log of ${boat}? It comes out of every start it's in.`)) return;
    if (view.kind === 'mine') return removeMine(fileId);
    try {
      const before = await getDay(view.dayId);
      root!.innerHTML = dayHtml(before, fileId);
      await deleteFile(fileId);
      days = null;
      const after = await getDay(view.dayId).catch(() => null);
      if (after && after.races.length) root!.innerHTML = dayHtml(after);
      else go(logsPath({ kind: 'days' }));
    } catch (e) {
      root!.innerHTML = failHtml(e);
    }
  }

  /** From Your logs: the row goes once the server has removed it (the empty line when it was the last). */
  async function removeMine(fileId: string): Promise<void> {
    const my = gen;
    const list = mine ?? [];
    root!.innerHTML = mineHtml({ files: list, capped: mineCapped, removing: fileId });
    try {
      await deleteFile(fileId);
      days = null;
      mine = list.filter((f) => f.fileId !== fileId);
      if (my === gen) root!.innerHTML = mineHtml({ files: mine, capped: mineCapped });
    } catch (e) {
      if (my === gen) root!.innerHTML = mineHtml({ files: list, capped: mineCapped, error: e instanceof LogsError ? e.message : 'Something went wrong. Try again in a minute.' });
    }
  }

  root.innerHTML = loadingHtml();
  void paywall.ready.then(() => {
    root.innerHTML = '';
    void syncMe();
  });
}
