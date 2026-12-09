// Local round trip for boat-log uploads without Cloudflare: `npm run dev:vkx`.
// Starts the normal Vite dev server (vite.config.ts unchanged: its /api proxy still
// serves the RaceSense data) plus a plugin that answers /api/vkx/* with the real
// handlers (functions/_vkx.ts) over an in-memory R2 bucket (tests/r2mem.ts).
// Uploads are lost when the server stops.
//   --no-bucket      act as a site with no R2 binding (the "uploads unavailable" state)
//   --feed=fixture   check uploads against tests/fixtures/vkx/feed.json instead of
//                    teleapi (offline; covers USA 833 on Fri Sep 11 2026 only)
//   --port=5173      as vite's --port
//   --fake-finish="USA 833@2026-09-11T13:32:30Z"
//                    DEV ONLY, for screenshots: patch /api/regatta so the race with a gun in
//                    the 3 h before that time and no finishes gets this one finish, and so
//                    appears in the race picker (main lists only races with finishers; e.g.
//                    J/70 Worlds R7). The patched document lands in this origin's Cache
//                    Storage: clear the site data of localhost afterwards.
//
// Boat logs (README "Boat logs (uploads without the feed)"): with any of these, /api/logs/* and /api/auth/*
// run the real handlers (functions/_logs.ts, functions/_auth.ts) over an in-memory D1 (tests/d1mem.ts, every
// migration) and the same in-memory R2, with sign-in on and emails written to this console. All DEV ONLY:
//   --logs                 just that
//   --dev-user=<email>     sign that sailor in: a real session row, its cookie set on page loads (localhost only)
//   --geocode=fixture      name days from the seed venues, else the real place-name logic (functions/_geocode.ts)
//                          over the made-up Nominatim of tests/nominatimFixture.ts (around Fort Lauderdale; elsewhere
//                          "Near <lat>, <lon>"); the real Nominatim is never called
//   --seed-logs            demo days (tests/logsSeed.ts, synthetic): Annapolis last Sunday, three starts, and a day
//                          off Fort Lauderdale the day before; the dev user owns a few of the logs
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a === name || a.startsWith(`${name}=`));
const noBucket = !!flag('--no-bucket');
const fixtureFeed = flag('--feed')?.split('=')[1] === 'fixture';
const port = Number(flag('--port')?.split('=')[1] ?? 5173);
const fake = flag('--fake-finish')?.slice('--fake-finish='.length).split('@');
const devUser = flag('--dev-user')?.slice('--dev-user='.length).trim().toLowerCase() || null;
const fixtureGeocode = flag('--geocode')?.split('=')[1] === 'fixture';
const seed = !!flag('--seed-logs');
const logs = !!(flag('--logs') || devUser || seed || fixtureGeocode);
const UA = 'StartLine/1 (+https://walkeforward.com)';
const isLocal = (host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '');

/** The regatta document with the --fake-finish finish added (see above). */
async function patchedRegatta(event) {
  const res = await fetch(`https://racesense.vakaros.com/api/regatta?event=${encodeURIComponent(event)}`, { headers: { accept: 'application/json', 'user-agent': UA } });
  const body = await res.json();
  const [sail, iso] = fake;
  const at = Date.parse(iso);
  for (const rev of body.revisions ?? []) {
    for (const div of rev.doc?.divisions ?? []) {
      for (const race of div.races ?? []) {
        const gun = race.starts?.at(-1)?.startTime;
        if (!gun || race.finishes?.length || at < gun || at - gun > 3 * 3_600_000) continue;
        race.finishes = [{ sailNumber: sail, finishingTime: new Date(at).toISOString(), raceNumber: race.raceNumber }];
        console.log(`[vkx-mock] DEV: fake finish ${sail} at ${iso} added to ${div.name} race ${race.raceNumber}`);
      }
    }
  }
  return body;
}

function fixtureFetch() {
  const page = JSON.parse(readFileSync(new URL('../tests/fixtures/vkx/feed.json', import.meta.url), 'utf8'));
  const ts = page.Fields.indexOf('ts');
  return async (input) => {
    const u = new URL(String(input));
    const a = Number(u.searchParams.get('after'));
    const b = Number(u.searchParams.get('before'));
    const rows = page.Rows.filter((r) => r[ts] >= a && r[ts] <= b);
    return new Response(JSON.stringify({ Fields: page.Fields, Rows: rows }), { headers: { 'content-type': 'application/json' } });
  };
}

/** The Node request as a fetch Request. */
async function toRequest(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  return new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string')),
    ...(body && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
  });
}

async function send(res, out) {
  res.statusCode = out.status;
  out.headers.forEach((v, k) => {
    if (k !== 'set-cookie') res.setHeader(k, v);
  });
  const cookies = out.headers.getSetCookie?.() ?? [];
  if (cookies.length) res.setHeader('set-cookie', cookies);
  res.end(Buffer.from(await out.arrayBuffer()));
}

/** DEV ONLY: the boat-log and sign-in stack, in memory (see the header). */
function logsStack(server, bucketOf) {
  let ready = null;
  const start = async () => {
    const { MemD1 } = await server.ssrLoadModule('/tests/d1mem.ts');
    const db = new MemD1();
    const env = {
      PAYWALL_ENABLED: 'true',
      AUTH_DB: db,
      VKX_BUCKET: bucketOf(),
      EMAIL_PROVIDER: 'log',
      EMAIL_FROM: 'recall@localhost',
      AUTH_SECRET: 'dev-only-not-a-secret',
    };
    const geo = await server.ssrLoadModule('/functions/_geocode.ts');
    const { venueAt } = await server.ssrLoadModule('/src/data/logs/venues.ts');
    const { fixtureNominatim } = await server.ssrLoadModule('/tests/nominatimFixture.ts');
    const fixturePlace = async (lat, lon) =>
      venueAt(lat, lon)?.name ?? (await geo.placeName(lat, lon, { fetch: fixtureNominatim(), sleep: async () => undefined, probe: true, cache: null })).name;
    const deps = fixtureGeocode ? { place: fixturePlace, cache: null } : { cache: null };
    const seedMod = await server.ssrLoadModule('/tests/logsSeed.ts');
    const cookie = devUser ? await seedMod.devSession(db, devUser, Date.now()) : null;
    if (seed) {
      const day = await seedMod.seedLogs({ db, env, deps, devEmail: devUser ?? 'sailor@gmail.com', now: Date.now(), origin: `http://localhost:${port}` });
      console.log(`[logs-mock] DEV: seeded demo days (synthetic) on and before ${day}`);
    }
    return { db, env, deps, cookie };
  };
  return () => (ready ??= start());
}

function vkxMock() {
  let bucket = null;
  const bucketOf = () => {
    if (!bucket && !noBucket) throw new Error('bucket not made yet');
    return bucket ?? undefined;
  };
  return {
    name: 'recall-vkx-mock',
    apply: 'serve',
    configureServer(server) {
      const stack = logs ? logsStack(server, bucketOf) : null;
      // Runs before Vite's own middlewares, so /api/vkx/* never reaches the /api proxy.
      server.middlewares.use(async (req, res, next) => {
        if (!bucket && !noBucket) bucket = new (await server.ssrLoadModule('/tests/r2mem.ts')).MemBucket();
        if (stack && (req.url?.startsWith('/api/logs/') || req.url?.startsWith('/api/auth/'))) {
          try {
            const s = await stack();
            const request = await toRequest(req);
            const path = new URL(request.url).pathname;
            let out;
            if (path.startsWith('/api/auth/')) {
              const auth = await server.ssrLoadModule('/functions/_auth.ts');
              out = await auth.handleAuth({ request, env: s.env, params: { path: path.slice('/api/auth/'.length).split('/') }, waitUntil: () => undefined }, { cache: null, limits: null });
            } else {
              const L = await server.ssrLoadModule('/functions/_logs.ts');
              const id = path.split('/')[4];
              const route = {
                '/api/logs/upload': req.method === 'POST' ? L.handleUpload : null,
                '/api/logs/resolve': req.method === 'POST' ? L.handleResolve : null,
                '/api/logs/days': req.method === 'GET' ? L.handleDays : null,
                '/api/logs/mine': req.method === 'GET' ? L.handleMine : null,
                '/api/logs/data': req.method === 'GET' ? L.handleData : null,
                [`/api/logs/day/${id}`]: req.method === 'GET' ? L.handleDay : null,
                [`/api/logs/file/${id}`]: req.method === 'DELETE' ? L.handleDeleteFile : null,
              }[path];
              out = route ? await route({ request, env: s.env, params: { id }, waitUntil: () => undefined }, s.deps) : L.methodNotAllowed('GET, POST, DELETE');
            }
            await send(res, out);
            console.log(`[logs-mock] ${req.method} ${path} → ${out.status}`);
          } catch (e) {
            next(e);
          }
          return;
        }
        // DEV ONLY: the --dev-user session cookie on page loads, on localhost only.
        if (stack && devUser && req.method === 'GET' && !req.url?.startsWith('/api/') && isLocal(req.headers.host) && !/(^|;\s*)wf_session=/.test(req.headers.cookie ?? '')) {
          const s = await stack();
          if ((req.headers.accept ?? '').includes('text/html')) res.setHeader('set-cookie', `${s.cookie}; Path=/; HttpOnly; SameSite=Lax`);
        }
        if (fake && req.url?.startsWith('/api/regatta?')) {
          try {
            const body = await patchedRegatta(new URL(req.url, 'http://x').searchParams.get('event') ?? '');
            res.setHeader('content-type', 'application/json; charset=utf-8');
            return res.end(JSON.stringify(body));
          } catch (e) {
            return next(e);
          }
        }
        if (!req.url?.startsWith('/api/vkx/')) return next();
        try {
          const vkx = await server.ssrLoadModule('/functions/_vkx.ts');
          const request = await toRequest(req);
          const ctx = { request, env: noBucket ? {} : { VKX_BUCKET: bucket }, waitUntil: () => undefined };
          const deps = { cache: null, limiter: null, ...(fixtureFeed ? { fetch: fixtureFetch() } : {}) };
          const path = new URL(request.url).pathname;
          const route = {
            '/api/vkx/upload': req.method === 'POST' ? vkx.handleUpload : null,
            '/api/vkx/list': req.method === 'GET' ? vkx.handleList : null,
            '/api/vkx/data': req.method === 'GET' ? vkx.handleData : null,
            '/api/vkx/delete': req.method === 'POST' || req.method === 'DELETE' ? vkx.handleDelete : null,
          }[path];
          const out = route ? await route(ctx, deps) : vkx.methodNotAllowed('GET, POST');
          await send(res, out);
          console.log(`[vkx-mock] ${req.method} ${path} → ${out.status}`);
        } catch (e) {
          next(e);
        }
      });
    },
  };
}

const server = await createServer({ plugins: [vkxMock()], server: { port } });
await server.listen();
server.printUrls();
console.log(`[vkx-mock] /api/vkx/* served locally (${noBucket ? 'NO bucket: uploads unavailable' : 'in-memory R2'}; feed check: ${fixtureFeed ? 'fixture' : 'teleapi'})`);
if (logs) {
  console.log(`[logs-mock] DEV ONLY: /api/logs/* and /api/auth/* served locally (in-memory D1; places: ${fixtureGeocode ? 'fixture' : 'Nominatim'}; signed in: ${devUser ?? 'nobody'}${seed ? '; demo day seeded on first request' : ''})`);
}
