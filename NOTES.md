# NOTES — diario di costruzione

Stato per fase: cosa funziona, cosa è stato verificato davvero (comandi + output), cosa è presupposto,
decisioni prese dove la specifica era ambigua.

## Fase 1 · Scaffold

**Cosa funziona**
- Repo git locale (`main`), `package.json` con versioni esatte (Astro 7.5.3, React 19.3.1, @astrojs/react 7.1.11,
  TypeScript 7.1.2, MapLibre 6.23.1, pmtiles 4.5.0, sql.js 1.17.0, xlsx 0.18.5, vitest 5.1.2, Playwright 1.66.1,
  better-sqlite3 13.2.0).
- `astro.config.mjs`: output statico, base da `BASE_PATH` (default `/`), `SITE_URL` da env.
- Layout `Base.astro` con CSP nei `<meta>` come da specifica; `connect-src` include solo `'self'` +
  origini delle release GitHub (`src/core/csp.ts`). Registrazione del service worker solo in produzione.
- Landing minimale `/`, `/privacy` (10 righe), `/app` con isola React `client:only="react"` (scheletro).
- `public/{sw.js,manifest.webmanifest,favicon.svg}`, `public/sw.js` già con la strategia definitiva
  (data/* SWR, `/_astro/*` cache-first, navigazioni network-first con fallback shell).
- `.github/workflows/pages.yml`: `npm ci`, `npm test`, `npm run build` con `BASE_PATH=/percorso-scuolabus`,
  upload artefatto e deploy su Pages.
- `LICENSE` MIT, `NOTICE` con OSM ODbL + Protomaps.

**Verificato davvero**
- `npm install` → 267 pacchetti, nessun errore.
- `npm run build` → build statica riuscita (vedi output sotto).
- `npx tsc --noEmit` → nessun errore.
- `npx astro preview` + richiesta HTTP a `/` e `/app/` → 200, CSP presente nell'HTML.

**Presupposto / decisioni**
- Base path: `/` in locale e negli e2e, `/percorso-scuolabus` in CI tramite `BASE_PATH` (project page).
- La CSP non ha `script-src`: vale `default-src 'self'`. Astro emette gli script come moduli esterni `/_astro/*`;
  l'unico script inline è la registrazione del SW in `Base.astro`... che verrà verificato: se la CSP lo blocca,
  si sposta in un file `public/register-sw.js`.
- Icone PNG 192/512: generate in fase 6 con ImageMagick locale (nessun servizio esterno).
- `public/sw.js` non fa precache dei bundle hashed (non noti a build time): li mette in cache al primo fetch
  (cache-first da lì in poi).

## Fase 2 · Dati + net + geocoder + playground

**Cosa funziona**
- `data-build/build.mjs` (Node + better-sqlite3 + pmtiles + pbf/PbfReader + @mapbox/vector-tile):
  estrazione Biella documentata in `data-build/README.md` (`pmtiles extract` build Protomaps 2026-12-22,
  bbox 7.82,45.45,8.32,45.82, z10–15). Output: **73 846 civici**, via nota 77,9%, 145 comuni, SQLite 8,13 MB;
  `regions.json`, `map-biella.pmtiles` (22,3 MB, gitignored) e `prova-30.json` (30 indirizzi di Biella,
  nomi finti).
- `src/core/norm.mjs` (+ `.d.ts`): `norm`, `normNum`, `splitCivico`, `diceBigrams`; importata sia dal build
  sia dal browser (una sola implementazione).
- `src/core/geocoder.ts`: sql.js + FTS5 (`bm25`), match esatto via+civico → FTS → rerank Dice → fallback
  fuzzy (refusi); soglie 0.85/0.55; ambiguità tra comuni declassata a "dubbio"; chiave cache = indirizzo
  normalizzato (nessun nome).
- `src/core/net.ts` + `net.worker.ts`: grafo CSR dai `roads` z15 (velocità per kind, oneway ±1, esclusi
  path/other), fusione nodi 0,75 m + planarizzazione dei tagli di tile (senza questo ogni tile era un'isola:
  da 1841 a 86 componenti, 35,7k/36,6k nodi nel bbox di prova), snap griglia 110 m raggio 350 m, matrice
  Dijkstra × coef con heap binario, progressi `tiles/graph/matrix`, annullamento via terminate/AbortSignal.
- `/playground`: carica `regions.json` → sql.js wasm locale → 30 indirizzi → tabella esiti; ricerca libera.

**Verificato davvero**
- `npm test` → 3 file di test (norm 6, geocoder 11, net 6), tutti verdi.
- Playwright headless su `astro preview`: `/playground/` mostra 30 righe, **30 trovati / 0 dubbi / 0 non
  trovati, 30 entro 80 m**, zero richieste esterne, zero errori console.
- Test reale `net.ts` su PMTiles Biella: 36 600 nodi, 79 540 archi, load 465 ms, matrice 3×3 13 ms.

**Decisioni / presupposti**
- Protomaps v5 a z15: i civici sono in `buildings kind=address` con `addr_housenumber`; i comuni si leggono
  da `places` a z10–14 (`kind_detail=city/town/village`); **il CAP non esiste nelle tile** → `cap=''`.
- I dataset pesanti stanno in `.gitignore` e vanno come asset di release; il workflow Pages li scaricherà in
  `public/data/` (URL relativi nel manifest, quindi stessa origine a runtime; in CSP restano le origini
  release come richiesto).
- CSP: Astro 7 emette da solo `<meta http-equiv="content-security-policy">` con gli hash degli script inline
  delle isole React; ho usato `security.csp` con le direttive della specifica + `script-src 'self'
  'wasm-unsafe-eval' 'sha256-…'` (`wasm-unsafe-eval` serve a sql.js; senza, Chrome blocca il WASM).
  `style-src 'self' 'unsafe-inline'` come da specifica.
- `pbf` 5.2.1 esporta `PbfReader` (non `Pbf` di default): verificato in `node_modules/pbf`.
- Il fixture dei test geocoder (`src/core/__tests__/fixtures/addr-test.sqlite`, 32 KB) è finto e committato
  così `npm test` passa anche senza dataset.

## Fase 3 · Solver

**Cosa funziona**
- `src/core/solver.ts`: `evalRoute`/`simulateRoute`, `bestInsert`, `solve`, `ctxFromInput`; partenza tutta in ritardo
  `s = min(sHi, arriveBy − D)`, vincolo `firstPickupMin`, `maxRide` come scalare per giro, capacità 2D, ritorno con
  partenza fissa a `leaveAtMin` e `onboard = D − ultimo tratto`; inserimento regret-2, fase 1 "svuota il giro più
  corto", fase 2 relocate + swap con budget ms; blocchi manuali; non serviti con motivo (`capacita` / `orario` /
  `tempo_a_bordo` / `nessun_veicolo` / `da_correggere`).
- `src/core/schedule.ts`: orari per tappa, tratti, tempo a bordo, GeoJSON (linee + punti), non serviti.
- Nessun `Math.random`: due `solve()` consecutivi danno lo stesso JSON (a meno di `ms`).

**Verificato davvero**
- `npx vitest run src/core/__tests__/solver.test.ts` → 12 test verdi:
  - piccola 6 tappe: **veicoli e costo identici alla forza bruta** (permutazioni × tagli);
  - media 16 tappe con maxRide 35': vincoli rispettati, 0 tappe perse, determinismo;
  - confronto forza bruta 7 tappe (maxRide 40') e **8 tappe** (8! × tagli, tolleranza 2%): stesso k e costo;
  - infattibile: motivi `capacita`, `orario`, `tempo_a_bordo` verificati;
  - blocchi manuali rispettati; 200 tappe + 6 veicoli: solve in ~2 s con budget 2000 ms.

**Decisioni**
- Andata e ritorno si risolvono in due chiamate separate (stessa scuola/orario): il numero di veicoli è minimizzato
  per direzione; un bus può essere usato in andata e non in ritorno in base ai flag `forward`/`return`.
- Il costo del giro include il tratto di rientro in rimessa solo al ritorno se `returnDepot`; in andata sempre
  rimessa → … → scuola.
- `Ctx` del solver usa `params` e matrice con tempi già × coef; cambiare `coef` richiede nuove matrici.
