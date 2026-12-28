// Service worker di Percorso Scuolabus: solo GET stessa origine.
// - data/*.pmtiles: si mette in cache il file intero, poi si servono le Range dal buffer
//   (MapLibre/PMTiles usano richieste Range; senza questo la cache SW restituirebbe sempre lo stesso pezzo)
// - altri data/* (sqlite, json): stale-while-revalidate
// - asset hashed /_astro/* e file statici della shell (script, font, worker): cache-first
// - navigazioni: network-first con fallback alla cache (app shell offline)
// - il resto: network-only
const VERSION = 'scuolabus-v6';
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data`;
const SHELL_URLS = [
  './',
  './app/',
  './manifest.webmanifest',
  './favicon.svg',
  './register-sw.js',
  './warm.js',
  './maplibre-gl-worker.mjs',
  // glifi della mappa: senza questi offline le etichette delle vie cadono sul font di sistema
  './fonts/Noto%20Sans%20Regular/0-255.pbf',
  './fonts/Noto%20Sans%20Regular/256-511.pbf',
  './fonts/Noto%20Sans%20Regular/8192-8447.pbf',
  './fonts/Noto%20Sans%20Italic/0-255.pbf',
  './fonts/Noto%20Sans%20Italic/256-511.pbf',
  './fonts/Noto%20Sans%20Italic/8192-8447.pbf',
  // carattere tipografico dell'interfaccia (Titillium Web, OFL 1.1)
  './fonts/titillium-web-400.woff2',
  './fonts/titillium-web-400i.woff2',
  './fonts/titillium-web-600.woff2',
  './fonts/titillium-web-700.woff2',
];
// file statici della shell (le due voci di navigazione './' e './app/' restano network-first)
const SHELL_FILES = new Set(
  SHELL_URLS.filter((u) => !u.endsWith('/')).map((u) => new URL(u, self.location.href).pathname)
);
const FULL = new Map(); // url → Uint8Array (file interi già letti dalla cache)

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((c) => Promise.all(SHELL_URLS.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
    await self.clients.claim();
    // Se regions.json è cambiato (dataset rigenerati) la cache dati vecchia non vale più:
    // si svuota e il riscaldamento (public/warm.js) la riempie con i file nuovi.
    try {
      const res = await fetch(new URL('./data/regions.json', self.registration.scope).href, { cache: 'no-store' });
      if (res.ok) {
        const txt = await res.text();
        const stamp = await caches.open(`${VERSION}-stamp`);
        const prev = await stamp.match('regions.json');
        const prevTxt = prev ? await prev.text() : '';
        if (prevTxt !== txt) {
          if (prevTxt) {
            await caches.delete(DATA);
            FULL.clear();
          }
          await stamp.put('regions.json', new Response(txt));
        }
      }
    } catch {
      /* offline: si tiene la cache com'è */
    }
  })());
});

// Riscaldamento della cache chiesto dalla pagina (public/warm.js): scarica TUTTI i dataset
// (sqlite.gz + pmtiles interi) una volta sola e riporta l'avanzamento al client.
self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'warm' || !Array.isArray(msg.urls)) return;
  event.waitUntil(warm(msg.urls, event.source));
});

async function warm(urls, client) {
  const scopePath = new URL(self.registration.scope).pathname;
  const list = [];
  for (const raw of urls) {
    try {
      const url = new URL(String(raw), self.registration.scope);
      if (url.origin !== self.location.origin) continue;
      if (!url.pathname.startsWith(`${scopePath}data/`)) continue;
      if (!list.some((u) => u.href === url.href)) list.push(url);
    } catch {
      /* URL non valido: salta */
    }
  }
  const total = list.length;
  let done = 0;
  const post = (state, extra) => {
    try {
      client?.postMessage({ type: 'warm', state, done, total, ...extra });
    } catch {
      /* client chiuso */
    }
  };
  if (!total) return;
  post('start');
  const cache = await caches.open(DATA);
  for (const url of list) {
    try {
      if (url.pathname.endsWith('.pmtiles')) {
        const key = new Request(`${url.origin}${url.pathname}`);
        if (!FULL.has(key.url)) {
          const hit = await cache.match(key);
          if (hit) FULL.set(key.url, new Uint8Array(await hit.arrayBuffer()));
          else await loadFull(key);
        }
      } else {
        const key = new Request(url.href);
        if (!(await cache.match(key))) {
          const res = await fetch(key);
          if (res.ok) await cache.put(key, res);
        }
      }
    } catch {
      /* rete giù: si riproverà alla prossima visita */
    }
    done++;
    post('progress', { file: url.pathname.slice(url.pathname.lastIndexOf('/') + 1) });
  }
  post('done');
}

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
  if (url.pathname.includes('/_astro/') || SHELL_FILES.has(url.pathname)) {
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
