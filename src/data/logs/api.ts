/** The boat-log pages' calls to /api/logs (functions/_logs.ts). Same-origin; the session cookie rides along. */

export const LOGS_API = '/api/logs';

export interface DayListItem {
  id: string;
  name: string;
  date: string;
  dateLabel: string;
  starts: number;
  boats: number;
}

export interface DayBoat {
  fileId: string;
  /** '' when the uploader gave only the boat's name. */
  sail: string;
  /** The boat's name, or null. Label with boat.ts boatLabel. */
  name: string | null;
  boatClass: string | null;
  by: string;
  mine: boolean;
  second: boolean;
  rateHz: number | null;
  gunMs: number;
  t0: number;
  t1: number;
  estimatedEnd: boolean;
  /** In the start because it sailed it, not one of its starters: its own gun (`gunMs`) or place at it differs. */
  joined?: boolean;
  url: string;
}

export interface DayRace {
  id: string;
  gunMs: number;
  label: string;
  fleet: string | null;
  boats: DayBoat[];
}

export interface DayView {
  day: { id: string; name: string; date: string; dateLabel: string };
  races: DayRace[];
}

/** One of the signed-in sailor's own logs (GET /api/logs/mine). */
export interface MyFile {
  fileId: string;
  /** '' when the uploader gave only the boat's name. */
  sail: string;
  /** The boat's name, or null. Label with boat.ts boatLabel. */
  name: string | null;
  boatClass: string | null;
  uploadedAt: number;
  day: { id: string; name: string; date: string; dateLabel: string };
  starts: { id: string; dayId: string; gunMs: number; label: string }[];
}

export interface Resolved {
  gunMs: number;
  date: string;
  dateLabel: string;
  day: { id: string; name: string } | null;
  race: { id: string; label: string; boats: number } | null;
}

export interface Uploaded {
  dayId: string;
  raceId: string;
  fileId: string;
  day: { name: string; date: string; dateLabel: string };
  race: { label: string };
  replaced: number;
}

export class LogsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'LogsError';
  }
}

/** A failed race upload on screen: the server's own sentence, else (an HTML error page, a thrown bug) a plain one. */
export function uploadErrorText(e: unknown): string {
  if (e instanceof LogsError && e.code !== 'error') return e.message;
  return "Something went wrong sending this race. Try again in a minute.";
}

/** A JSON answer, or a LogsError carrying the server's short reason. */
async function call<T>(path: string, init: RequestInit = {}, doFetch: typeof fetch = fetch): Promise<T> {
  let res: Response;
  try {
    res = await doFetch(`${LOGS_API}${path}`, { credentials: 'same-origin', ...init });
  } catch {
    throw new LogsError("Couldn't reach Recall. Check the connection and try again.", 0, 'offline');
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  if (!res.ok || body.ok !== true) {
    const msg = typeof body.error === 'string' ? body.error : `Recall answered ${res.status}.`;
    throw new LogsError(msg, res.status, typeof body.code === 'string' ? body.code : 'error');
  }
  return body as T;
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const listDays = (o: { q?: string; before?: string } = {}, f?: typeof fetch): Promise<{ days: DayListItem[]; next: string | null }> => {
  const qs = new URLSearchParams();
  if (o.q) qs.set('q', o.q);
  if (o.before) qs.set('before', o.before);
  const s = qs.toString();
  return call(`/days${s ? `?${s}` : ''}`, {}, f);
};

/** `capped`: the list's limit when the sailor may have more logs than it shows, else null. */
export const listMine = (f?: typeof fetch): Promise<{ files: MyFile[]; capped?: number | null }> => call('/mine', {}, f);

export const getDay = (id: string, f?: typeof fetch): Promise<DayView> => call(`/day/${encodeURIComponent(id)}`, {}, f);

export const resolveRaces = (races: { gunMs: number; lat: number; lon: number }[], f?: typeof fetch): Promise<{ races: Resolved[] }> => call('/resolve', json({ races }), f);

export const uploadRace = (bytes: ArrayBuffer, f?: typeof fetch): Promise<Uploaded> =>
  call('/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes }, f);

export const deleteFile = (id: string, f?: typeof fetch): Promise<{ removed: number }> => call(`/file/${encodeURIComponent(id)}`, { method: 'DELETE' }, f);

/** One boat's payload bytes (its `url` from the day). */
export async function fetchLog(url: string, doFetch: typeof fetch = fetch): Promise<ArrayBuffer> {
  const res = await doFetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new LogsError(`Recall answered ${res.status}.`, res.status, 'data');
  return res.arrayBuffer();
}
