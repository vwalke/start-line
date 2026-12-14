import { firstBoot } from './boot';
import { installProblemLog } from './feedback/problems';
import './style.css';
import { startSwitcher } from './apps';
import { markArea } from './areas';
import { startFeedback } from './feedback/sheet';
import { startLanding } from './landing/landing';
import { REGATTAS_PATH, routeOf } from './landing/route';
import { parseLogsPath } from './ui/logs/paths';
import { watchTheme } from './theme';

// Before anything else: mark the page started, and do nothing if another copy of this script already has
// (index.html's boot-retry script may have loaded it again; src/boot.ts).
if (firstBoot(document.documentElement)) start();

function start(): void {
  // First: recent errors and failed /api calls, for the Feedback sheet (memory only).
  installProblemLog();
  watchTheme();
  startSwitcher();
  // The Feedback button, on the landing page and in the app alike.
  startFeedback();
  // `/` with no app parameters is the landing page; everything else is the app (landing/route.ts).
  // index.html's inline script made the same call before first paint.
  const route = routeOf(location.pathname, location.search, location.hash);
  document.documentElement.dataset.route = route;
  markArea(route);
  const landing = document.getElementById('landing');
  if (route === 'landing') {
    startLanding();
  } else if (route === 'logs') {
    if (landing) landing.hidden = true;
    document.title = 'Boat logs | Recall';
    const view = parseLogsPath(location.pathname);
    if (view.kind === 'race') {
      // A start's page is the regatta race view on its logs (ui/app.ts in its boat-log mode), under the Boat logs area.
      document.documentElement.dataset.logRace = '';
      void import('./ui/app').then(({ startApp }) => startApp({ log: { dayId: view.dayId, raceId: view.raceId } }));
    } else void import('./ui/logs/page').then(({ startLogs }) => startLogs());
  } else {
    // One <main> on show: the landing page's is set aside (the digest's is hidden until a race loads).
    if (landing) landing.hidden = true;
    document.title = 'Recall — race start & leg digest';
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', new URL(REGATTAS_PATH, 'https://recall.walkeforward.com').href);
    // The app (and its worker) loads only here, never on the landing page.
    void import('./ui/app').then(({ startApp }) => startApp());
  }
}
