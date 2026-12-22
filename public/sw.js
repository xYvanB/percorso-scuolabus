// Service worker di Percorso Scuolabus: solo GET stessa origine.
// - data/*.pmtiles: si mette in cache il file intero, poi si servono le Range dal buffer
//   (MapLibre/PMTiles usano richieste Range; senza questo la cache SW restituirebbe sempre lo stesso pezzo)
// - altri data/* (sqlite, json): stale-while-revalidate
// - asset hashed /_astro/*: cache-first (immutabili)
// - navigazioni: network-first con fallback alla cache (app shell offline)
// - il resto: network-only
const VERSION = 'scuolabus-v4';
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data`;
const SHELL_URLS = ['./', './app/', './manifest.webmanifest', './favicon.svg', './register-sw.js', './maplibre-gl-worker.mjs'];
const FULL = new Map(); // url → Uint8Array (file interi già letti dalla cache)

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((c) => Promise.all(SHELL_URLS.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // dataset su release: network
  const scopePath = new URL(self.registration.scope).pathname;

  if (url.pathname.startsWith(`${scopePath}data/`)) {
    if (url.pathname.endsWith('.pmtiles')) {
      event.respondWith(pmtiles(req, url, event));
    } else {
      event.respondWith(staleWhileRevalidate(req, DATA));
    }
    return;
  }
  if (url.pathname.includes('/_astro/') || url.pathname.includes('/fonts/') || url.pathname.includes('/maplibre-gl-worker.mjs')) {
    event.respondWith(cacheFirst(req, SHELL));
    return;
  }
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, SHELL));
    return;
  }
  // resto: network-only
});

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  const network = fetch(req)
    .then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    })
    .catch(() => undefined);
  return cached || (await network) || Response.error();
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const cached = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
    if (cached) return cached;
    const app = await cache.match(new URL('./app/', self.registration.scope).href);
    return app || Response.error();
  }
}

const FULL_INFLIGHT = new Map(); // url → Promise<Response>

async function loadFull(key) {
  if (!FULL_INFLIGHT.has(key.url)) {
    const p = fetch(key)
      .then(async (res) => {
        if (res.ok) {
          const cache = await caches.open(DATA);
          await cache.put(key, res.clone());
          FULL.set(key.url, new Uint8Array(await res.clone().arrayBuffer()));
        }
        return res;
      })
      .finally(() => FULL_INFLIGHT.delete(key.url));
    FULL_INFLIGHT.set(key.url, p);
  }
  return FULL_INFLIGHT.get(key.url);
}

async function pmtiles(req, url, event) {
  const cache = await caches.open(DATA);
  const key = new Request(`${url.origin}${url.pathname}`);
  const range = req.headers.get('range');
  let buf = FULL.get(key.url);
  if (!buf && !range) {
    // prefetch del file intero (nessuna Range)
    try {
      const full = await cache.match(key);
      if (full) {
        buf = new Uint8Array(await full.arrayBuffer());
        FULL.set(key.url, buf);
      } else {
        const res = await loadFull(key);
        return res.clone();
      }
    } catch {
      return fetch(req);
    }
  }
  if (!buf) {
    const cached = await cache.match(key);
    if (!cached) {
      // primo accesso in Range: scarica il file intero in background, servi questa richiesta dalla rete
      event.waitUntil(loadFull(key).catch(() => {}));
      try {
        return await fetch(req);
      } catch {
        return new Response(new ArrayBuffer(0), { status: 503 });
      }
    }
    buf = new Uint8Array(await cached.arrayBuffer());
    FULL.set(key.url, buf);
  }
  const total = buf.byteLength;
  if (!range) {
    return new Response(buf, {
      status: 200,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(total), 'Accept-Ranges': 'bytes' },
    });
  }
  const m = /bytes=(\d+)-(\d*)/.exec(range);
  const start = m ? Number(m[1]) : 0;
  const end = m && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(slice.byteLength),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
    },
  });
}
