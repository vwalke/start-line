/**
 * Recall's two areas, Regattas and Boat logs (index.html's masthead and the tab bar under it). The masthead's area name,
 * caption and accent follow html[data-route] in CSS before first paint; this marks the current tab for assistive tech.
 * The landing page has no tab bar. No imports from ui/: the landing page loads this.
 */
import type { Route } from './landing/route';

export type Area = 'regattas' | 'logs';

export const areaOf = (route: Route): Area | null => (route === 'logs' ? 'logs' : route === 'app' ? 'regattas' : null);

/** aria-current="page" on the tab for `route`'s area, and off the other. */
export function markArea(route: Route, doc: Document = document): void {
  const area = areaOf(route);
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('.area-tab')) {
    if (a.dataset.area === area) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}
