/**
 * The boat-log upload flow at /regattas/logs/upload: pick a .vkx → the worker (src/vkxWorker.ts) parses it and finds
 * its starts by the start timer → review (what joins which day, boat name and/or sail number, class) → one upload per
 * start → done.
 * The file never leaves the browser whole: only each start's compact payload does.
 */
import type { VkxWorkerRequest, VkxWorkerResponse } from '../../vkxWorker';
import type { Detection } from '../../data/logs/detect';
import { LogsError, resolveRaces, uploadErrorText, uploadRace, type Uploaded } from '../../data/logs/api';
import { boatLabel, checkBoat, knownClass } from '../../data/logs/boat';
import { doneHtml, noTimerHtml, pickHtml, progressHtml, readErrorText, reviewHtml, type RaceProgress, type ReviewModel } from './views';
import { esc } from '../format';

type Flow =
  | { kind: 'pick'; busy?: string; error?: string }
  | { kind: 'noTimer'; fileName: string }
  | { kind: 'review'; model: ReviewModel }
  | { kind: 'progress'; rows: RaceProgress[] }
  | { kind: 'done'; boat: string; done: Uploaded[]; failed: RaceProgress[] };

type Req = VkxWorkerRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;

export interface UploadFlow {
  destroy(): void;
}

export function startUpload(root: HTMLElement): UploadFlow {
  let flow: Flow = { kind: 'pick' };
  let alive = true;

  let worker: Worker | null = null;
  let wid = 0;
  const waiting = new Map<number, { resolve: (m: VkxWorkerResponse) => void; reject: (e: Error & { code?: string }) => void }>();
  const call = (req: Req, transfer: Transferable[] = []): Promise<VkxWorkerResponse> => {
    worker ??= (() => {
      const w = new Worker(new URL('../../vkxWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<VkxWorkerResponse>) => {
        const m = ev.data;
        if (m.type === 'progress') {
          if (flow.kind === 'pick' && flow.busy) set({ kind: 'pick', busy: m.message });
          return;
        }
        const p = waiting.get(m.id);
        waiting.delete(m.id);
        if (!p) return;
        if (m.type === 'error') p.reject(Object.assign(new Error(m.message), { code: m.code }));
        else p.resolve(m);
      };
      w.onerror = (ev) => {
        ev.preventDefault();
        for (const p of waiting.values()) p.reject(new Error('The log reader stopped (file too large for this device?)'));
        waiting.clear();
        w.terminate();
        worker = null;
      };
      return w;
    })();
    const id = ++wid;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker!.postMessage({ ...req, id } as VkxWorkerRequest, transfer);
    });
  };

  const render = (): void => {
    if (!alive) return;
    if (flow.kind === 'pick') root.innerHTML = pickHtml(flow);
    else if (flow.kind === 'noTimer') root.innerHTML = noTimerHtml(flow.fileName);
    else if (flow.kind === 'review') root.innerHTML = reviewHtml(flow.model);
    else if (flow.kind === 'progress') root.innerHTML = progressHtml(flow.rows);
    else root.innerHTML = doneHtml(flow);
  };
  const set = (f: Flow): void => {
    flow = f;
    render();
  };

  async function pick(file: File): Promise<void> {
    set({ kind: 'pick', busy: 'Reading the log…' });
    let detection: Detection;
    try {
      const buf = await file.arrayBuffer();
      await call({ type: 'parse', file: buf }, [buf]);
      const res = await call({ type: 'detect' });
      detection = res.type === 'detected' ? res.detection : { races: [], noTimer: true, over: 0 };
    } catch (e) {
      return set({ kind: 'pick', error: readErrorText(file.name, (e as { code?: string }).code) });
    }
    if (!alive) return;
    if (detection.noTimer || !detection.races.length) return set({ kind: 'noTimer', fileName: file.name });
    const races = detection.races.map((r) => ({ gunMs: r.gunMs, endMs: r.endMs, estimatedEnd: r.estimatedEnd, skip: r.skip, include: false, resolved: null }));
    const model: ReviewModel = { fileName: file.name, races, over: detection.over, name: '', sail: '', boatClass: '' };
    set({ kind: 'review', model });
    try {
      const got = await resolveRaces(detection.races.map((r) => ({ gunMs: r.gunMs, lat: r.lat, lon: r.lon })));
      if (!alive || flow.kind !== 'review' || flow.model !== model) return;
      for (const r of model.races) r.resolved = got.races.find((x) => x.gunMs === r.gunMs) ?? null;
      syncForm(model);
      render();
    } catch (e) {
      if (flow.kind !== 'review' || flow.model !== model) return;
      syncForm(model);
      model.error = e instanceof LogsError ? e.message : "Couldn't check which day these starts join.";
      render();
    }
  }

  /** The form's typed values into the model, so a re-render keeps them. */
  function syncForm(m: ReviewModel): void {
    const form = root.querySelector<HTMLFormElement>('form[data-logs="review"]');
    if (!form) return;
    m.name = (form.elements.namedItem('boatName') as HTMLInputElement | null)?.value ?? m.name;
    m.sail = (form.elements.namedItem('sail') as HTMLInputElement | null)?.value ?? m.sail;
    m.boatClass = (form.elements.namedItem('boatClass') as HTMLSelectElement | null)?.value ?? m.boatClass;
  }

  async function submit(m: ReviewModel): Promise<void> {
    syncForm(m);
    const boat = checkBoat(m.name, m.sail);
    if ('field' in boat) {
      m.boatError = boat;
      render();
      root.querySelector<HTMLInputElement>(`input[name="${boat.field === 'sail' ? 'sail' : 'boatName'}"]`)?.focus();
      return;
    }
    const { name, sail } = boat;
    m.boatError = undefined;
    m.error = undefined;
    const boatClass = knownClass(m.boatClass);
    const guns = m.races.filter((r) => !r.skip || r.include).map((r) => r.gunMs);
    const rows: RaceProgress[] = guns.map((gunMs) => ({ gunMs, state: 'waiting' }));
    set({ kind: 'progress', rows });
    let packed: { gunMs: number; bytes: ArrayBuffer }[];
    try {
      const res = await call({ type: 'packLogs', guns, sail, name, boatClass });
      packed = res.type === 'packedLogs' ? res.payloads : [];
    } catch {
      m.error = "Couldn't get these races ready to send. Try again, or reload the page and pick the file again.";
      return set({ kind: 'review', model: m });
    }
    const done: Uploaded[] = [];
    for (const row of rows) {
      if (!alive) return;
      const p = packed.find((x) => x.gunMs === row.gunMs);
      if (!p) {
        row.state = 'failed';
        row.message = 'too little of the race in this log';
        render();
        continue;
      }
      row.state = 'uploading';
      render();
      try {
        done.push(await uploadRace(p.bytes));
        row.state = 'done';
      } catch (e) {
        row.state = 'failed';
        row.message = uploadErrorText(e);
      }
      render();
    }
    set({ kind: 'done', boat: boatLabel({ sail, name }), done, failed: rows.filter((r) => r.state === 'failed') });
  }

  /** Inline: once a problem shows, it updates as the fields are typed in, without redrawing the form. */
  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLElement;
    if (!(t instanceof HTMLInputElement) || t.dataset.logs !== 'boat' || flow.kind !== 'review' || !flow.model.boatError) return;
    const m = flow.model;
    syncForm(m);
    const got = checkBoat(m.name, m.sail);
    m.boatError = 'field' in got ? got : undefined;
    for (const f of ['name', 'sail'] as const) {
      const input = root.querySelector<HTMLInputElement>(`input[name="${f === 'sail' ? 'sail' : 'boatName'}"]`);
      if (m.boatError && (m.boatError.field === f || m.boatError.field === 'both')) input?.setAttribute('aria-invalid', 'true');
      else input?.removeAttribute('aria-invalid');
    }
    const err = root.querySelector<HTMLElement>('#logs-boat-err');
    if (err) err.innerHTML = m.boatError ? `<p class="logs-error">${esc(m.boatError.message)}</p>` : '';
  };
  const onChange = (ev: Event): void => {
    const t = ev.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.dataset.logs === 'file' && t.files?.[0]) void pick(t.files[0]);
    else if (t instanceof HTMLInputElement && t.dataset.logs === 'include' && flow.kind === 'review') {
      const m = flow.model;
      syncForm(m);
      const r = m.races.find((x) => x.gunMs === Number(t.dataset.gun));
      if (r) r.include = t.checked;
      render();
      root.querySelector<HTMLInputElement>(`input[data-logs="include"][data-gun="${t.dataset.gun}"]`)?.focus();
    }
  };
  const onClick = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-logs="again"]');
    if (b) set({ kind: 'pick' });
  };
  const onSubmit = (ev: Event): void => {
    if ((ev.target as HTMLElement).dataset.logs !== 'review' || flow.kind !== 'review') return;
    ev.preventDefault();
    void submit(flow.model);
  };
  const onDrag = (ev: DragEvent): void => {
    if (flow.kind !== 'pick' || flow.busy || !ev.dataTransfer?.types.includes('Files')) return;
    ev.preventDefault();
    const on = ev.type !== 'dragleave' && !!(ev.target as HTMLElement).closest?.('[data-logs="drop"]');
    root.querySelector('[data-logs="drop"]')?.classList.toggle('logs-drop-on', on);
  };
  const onDrop = (ev: DragEvent): void => {
    if (flow.kind !== 'pick' || flow.busy) return;
    ev.preventDefault();
    const file = ev.dataTransfer?.files?.[0];
    if (file) void pick(file);
  };
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('click', onClick);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('dragover', onDrag);
  root.addEventListener('dragleave', onDrag);
  root.addEventListener('drop', onDrop);
  render();

  return {
    destroy() {
      alive = false;
      root.removeEventListener('change', onChange);
      root.removeEventListener('input', onInput);
      root.removeEventListener('click', onClick);
      root.removeEventListener('submit', onSubmit);
      root.removeEventListener('dragover', onDrag);
      root.removeEventListener('dragleave', onDrag);
      root.removeEventListener('drop', onDrop);
      worker?.terminate();
      worker = null;
    },
  };
}