/**
 * The boat-log pages' paths (src/landing/route.ts sends everything under LOGS_PATH here):
 *
 *   /regattas/logs                    the days, newest first, with "Upload a boat log"
 *   /regattas/logs/upload             the upload flow
 *   /regattas/logs/mine               your logs: every log you uploaded, to open or remove
 *   /regattas/logs/<dayId>            a day's starts and their boats
 *   /regattas/logs/<dayId>/<raceId>   one start's replay
 *
 * Ids are the server's 10-character ones (functions/_logs.ts ID_RE); anything else shows the days.
 */
import { LOGS_PATH } from '../../landing/route';

export type LogsView = { kind: 'days' } | { kind: 'upload' } | { kind: 'mine' } | { kind: 'day'; dayId: string } | { kind: 'race'; dayId: string; raceId: string };

const ID = '[A-Za-z0-9]{10}';
const DAY = new RegExp(`^${LOGS_PATH}/(${ID})/?$`);
const RACE = new RegExp(`^${LOGS_PATH}/(${ID})/(${ID})/?$`);

export function parseLogsPath(pathname: string): LogsView {
  if (/^\/regattas\/logs\/upload\/?$/.test(pathname)) return { kind: 'upload' };
  if (/^\/regattas\/logs\/mine\/?$/.test(pathname)) return { kind: 'mine' };
  const r = RACE.exec(pathname);
  if (r) return { kind: 'race', dayId: r[1], raceId: r[2] };
  const d = DAY.exec(pathname);
  if (d) return { kind: 'day', dayId: d[1] };
  return { kind: 'days' };
}

export function logsPath(v: LogsView): string {
  switch (v.kind) {
    case 'days':
      return LOGS_PATH;
    case 'upload':
      return `${LOGS_PATH}/upload`;
    case 'mine':
      return `${LOGS_PATH}/mine`;
    case 'day':
      return `${LOGS_PATH}/${v.dayId}`;
    case 'race':
      return `${LOGS_PATH}/${v.dayId}/${v.raceId}`;
  }
}
