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

## Fase 4 · Import + flusso completo + mappa

**Cosa funziona**
- `importer.ts`: SheetJS (`cellDates`, `raw:false`), CSV UTF-8 con `;`, scelta foglio, anteprima 20 righe, 12 campi
  mappabili con auto-riconoscimento e preset salvabili, split civico (`12/A`, `12 bis`, `12-14`, `12/14A`), validazione
  in italiano (riga vuota saltata, nome/via mancanti, andata+ritorno falsi, ritorno con fallback all'andata).
- `storage.ts`: config (area, veicoli, scuola, parametri, mappatura), preset, bozza senza nomi, cache geocoding
  `indirizzo normalizzato → [lat,lon]`.
- `App.tsx`: 4 fasi (Importa → Indirizzi → Scuola e mezzi → Percorsi); geocoding automatico con cache/ conferma
  candidati / modifica testo / clic sulla mappa; veicoli e scuola modificabili (anche da mappa); calcolo in Web Worker
  con barra di avanzamento e pulsante Annulla; risultati per direzione (tabella veicoli, tabella tappe, non serviti),
  sposta tappa su altro veicolo + blocco + ricalcolo istantaneo dalla matrice in cache.
- `MapView.tsx`: MapLibre 6 + PMTiles (protocollo pmtiles adattato ad ArrayBuffer), stile basemap locale (earth,
  landuse, water, buildings, roads), percorsi colorati, tappe numerate, scuola e rimesse, `preserveDrawingBuffer` per
  lo screenshot di stampa.
- Demo `public/data/bambini-40.csv` (40 nomi finti, indirizzi reali di Biella, 1 carrozzina, 1 senza ritorno, 2 con
  via di ritorno diversa).

**Verificato davvero (Playwright headless su `astro preview`, build produzione)**
- CSV 40 bambini → 40 validi → 40/40 indirizzi geocodificati (match esatti) → calcolo: **2 veicoli, 27,6 km, 0 non
  serviti**; 43 marker, 4 fogli di marcia nel portale di stampa; nessuna richiesta esterna, nessun errore console.
- Spostamento tappa: lock scritto in `locks.andata` e risultato ricalcolato; scenario JSON salvato e ricaricato dopo
  reload → stessi 40 bambini, ricalcolo ok (25,9 km con blocco).
- `localStorage` dopo geocoding: solo `scuolabus.config`, `scuolabus.bozza`, `scuolabus.geocache`; la cache contiene
  solo chiavi indirizzo normalizzato e coppie `[lat,lon]`.

**Decisioni / insidie verificate**
- **MapLibre 6.23.1** non ha più export default: si importa `{ Map, Marker, NavigationControl, addProtocol,
  setWorkerUrl }`; le opzioni WebGL stanno in `canvasContextAttributes: { preserveDrawingBuffer: true }`; il worker
  va copiato in `public/maplibre-gl-worker.mjs` (`npm run vendor`, richiamato da dev/build) e registrato con
  `setWorkerUrl` (altrimenti errori "Worker failed to load").
- Il protocollo `pmtiles` va adattato: MapLibre 6 vuole `ArrayBuffer` e una Promise; `protocol.tile(params, abort)`
  restituisce Uint8Array.
- Il source PMTiles usa `tiles: ['pmtiles://…/{z}/{x}/{y}']` + `minzoom/maxzoom` dal manifest (con `url` TileJSON il
  source restava vuoto); il pmtiles ora è estratto **z0–15** (23,7 MB) così la vista d'insieme sotto z10 ha tile.
- La bbox del grafo è quella delle tappe (+3 km nel worker), non quella dell'area: prima il worker leggeva 2303
  tile z15 per 40 tappe.
- I 40 indirizzi demo includono 1 carrozzina: il veicolo 2 di default non ha posti wc; con 2 carrozzine il secondo
  bambino finisce tra i non serviti per capacità (comportamento voluto e verificato in fase 3).

## Fase 5 · Stampa, Excel, scenario JSON

**Cosa funziona**
- Foglio di marcia: `PrintSheet.tsx` (portale React dentro `#print-root` di `PrintSheet.astro`) + `print.css`.
  Una pagina per veicolo e direzione: testata area/scuola, veicolo, posti/wc, partenza/arrivo/km/durata; tabella
  tappe con orario, tappa, bambini (♿), minuti a bordo e colonna firma; mappa statica (`map.getCanvas().toDataURL()`
  con `preserveDrawingBuffer`) sulla prima pagina; piè di pagina con "© OpenStreetMap contributors · Protomaps",
  data/ora di calcolo e nota "percorsi ottimizzati con euristica". Stampa via `window.print()`; l'apertura aspetta
  `map.once('idle')` (max 2 s) prima di catturare l'immagine.
- Excel (`export.ts`, SheetJS `writeFile`): un foglio per veicolo/direzione (tappe, bambini, carrozzina, km/min tratto,
  min a bordo) + `Riepilogo` + `Non serviti`; nomi foglio sanificati ≤31 caratteri.
- Scenario JSON: scarica (`scenarioJson`) e riapre (`parseScenario` con validazione e messaggi in italiano) area,
  scuola, veicoli, parametri, tappe con coordinate, bambini e blocchi manuali. Nessun nome finisce in localStorage
  (bozza = solo tappe/conteggi).

**Verificato davvero**
- `pdfcheck` Playwright (Chromium headless, A4): 40 bambini → 2 veicoli × 2 direzioni → **PDF 4 pagine**, una per
  foglio di marcia, 277 KB, con immagine mappa in pagina 1. (Prima della taratura del CSS: 5 pagine per overflow
  della tabella da 25 tappe → ridotta altezza mappa a 46 mm e padding tabella.)
- `buildWorkbook` (vitest): fogli Riepilogo + Andata Bus 1 + Non serviti presenti, contengono nomi, indirizzo,
  orario di partenza `07:35` e attribuzione OSM; nomi foglio ≤31 caratteri.
- Roundtrip scenario (vitest + Playwright): `parseScenario(scenarioJson(s))` identico; salvataggio da UI → reload →
  caricamento file → stessi 40 bambini/40 tappe/lock → ricalcolo ok.

## Fase 6 · Rifinitura, docs, PWA offline, Lighthouse, Playwright

**Cosa funziona**
- Pagine: `/docs/` + `/docs/{formato-file,geocoding,calcolo,stampa-export,dati}` (contenuti in `src/core/docs-content.ts`),
  `/dati/biella/` generata dal manifest, `/privacy` (10 righe), landing con `Istruzioni.astro`, skip-link e `#contenuto`.
- Icone PNG 192/512 generate in locale con ImageMagick da `favicon.svg`; manifest PWA completo.
- PWA offline: `sw.js` v3; il `.pmtiles` è scaricato intero in background (prefetch all'avvio + su prima Range) e le
  richieste `Range` sono servite dal buffer; `data/*.gz/json` SWR; `/_astro/*` cache-first; navigazioni network-first.
  Verificato: playground ricaricato con `context.setOffline(true)` → 30 righe e 30 trovati.
- Dataset indirizzi compresso: `addr-biella.sqlite.gz` 2,60 MB (da 8,13 MB); `loadGeocoder` decomprime solo se vede
  il magic gzip (Chromium/Astro preview a volte decompromette già con `Content-Encoding`).
- Performance iniziale: `MapView` in `React.lazy` (MapLibre fuori dal bundle iniziale), fallback statico LCP su
  `/app` e `/playground`, caricamento dati playground ritardato di 600 ms dopo il primo paint.
- Test e2e Playwright (`tests/e2e/`): 7 test verdi in ~24 s (flusso 40 bambini, privacy localStorage, indirizzo non
  trovato + clic mappa, pagine/CSP/nessuna richiesta esterna, playground 30/30, PWA offline, privacy 10 righe).
- Test repo (`repo.test.ts`): nessun `http(s)://` in `src/` tranne `csp.mjs` e link OSM; niente `Math.random` in
  solver/rete/geocoder/importer; versioni esatte; struttura attesa presente.

**Verificato davvero**
- `npx vitest run` → **8 file, 49 test verdi** (norm 6, geocoder 11, net 6, solver 12, importer 5, storage 2, export 3, repo 4).
- `npx tsc --noEmit` → pulito. `npm run build` → 11 pagine statiche.
- `npx playwright test` → **7/7 verdi**; nessuna richiesta esterna su tutte le pagine; PDF A4 del foglio di marcia
  4 pagine; Excel e scenario scaricati; localStorage geocache = 40 chiavi `via|civico|comune` → `[lat,lon]`, nessun
  nome completo.
- Lighthouse (Chrome headless, mobile default, build produzione su `astro preview`):
  `/` 100/100 · `/app` 93/100 · `/playground` 99/100 · `/docs` 100/100 · `/privacy` 100/100 · `/dati/biella` 100/100
  (performance/accessibility).

**Insidie trovate e risolte**
- Il service worker cachava le risposte 206 per URL ignorando `Range`, e la regex `\d` persa in un heredoc faceva
  servire il file intero: ora il pmtiles è un blob intero in cache SW + slice 206 con `Content-Range` corretto.
- Astro isola `getStaticPaths` in un modulo a parte: i dati statici (`docs-content.ts`, manifest) vanno importati o
  letti inline, non tramite funzioni/const locali del file `.astro`.
- Lua/LCP: il fetch del dataset a 600 ms dopo il paint evita che Lantern lo metta sul critical path; il fallback
  statico con la stessa forma evita il doppio h1 persistente (rimosso in `useEffect`).

**Presupposto**
- Lighthouse misurato in locale (porta 4321, dataset locale); su Pages con dataset da release le metriche possono
  variare di qualche punto.
- `npm run test:e2e` richiede i dataset in `public/data/` (presenti in locale, scaricati dalla release in CI).

## Cambio area: Neviano degli Arduini, niente GitHub Pages (2026-12-22, dopo la fase 6)

- Dataset sostituito: **Neviano degli Arduini (Parma)**, bbox `10.225,44.464,10.408,44.610`, build Protomaps
  2026-12-22 z0–15 (`--maxzoom=15`). Esito: **4 185 civici**, 3 381 con via (80,8%), 17 località dell'intorno,
  SQLite 0,51 MB (gz 0,16 MB), PMTiles 4,85 MB. Rimossi i file Biella da `public/data/`; `regions.json` ha solo
  `neviano`.
- `prova-30.json` rigenerato (30 indirizzi di Neviano capoluogo, vie con prefisso via/piazza/strada);
  `bambini-40.csv` rigenerato con 40 indirizzi unici di Neviano capoluogo + Bazzano + Urzano (raggio ~4,3 km dalla
  scuola), 1 carrozzina, 1 senza ritorno, 2 con via di ritorno diversa (scelta tra i 40 → 40 indirizzi unici).
- Default app spostati su Neviano (scuola 44.5824,10.3157; rimesse 44.578,10.311 e 44.590,10.306); parametri demo
  più larghi per il contesto montano: prima salita 06:30, partenza rimessa dalle 06:15, `maxRide` 75'.
  Flusso 40 bambini: 2 bus, 52,8 km, 0 non serviti in andata; 63,0 km, 0 non serviti al ritorno.
- Geocoder: l'ambiguità declassa a "dubbio" solo se i candidati sono in **comuni diversi** (prima due civici
  duplicati dello stesso comune di OSM abbassavano a 0,84 un match esatto).
- `readWorkbook` (SheetJS) e l'export (`xlsx`) sono import dinamici: `/app` non carica più xlsx all'avvio
  (chunk 478 KB → App+client, `xlsx` 414 KB a parte). Lighthouse: `/app` **99/100**, `/playground` 99/100,
  `/` e `/dati/neviano` 100/100 (performance/accessibilità).
- **Niente GitHub Pages**: rimosso `.github/workflows/pages.yml` (repo privato + release `data`). README aggiornato
  con sezione "Pubblicazione" generica. `/dati/neviano/` sostituisce `/dati/biella/`.
- Test aggiornati per leggere l'area dal manifest (geocoder/net reali): `npx vitest run` 49/49, `npx playwright test`
  7/7, `npx tsc --noEmit` pulito. Release `data` aggiornata con `addr-neviano.sqlite.gz` + `map-neviano.pmtiles`.

## Mock Excel + FTS5 vero (2026-12-22)

- Nuovo file di prova `public/data/mock-bambini.xlsx` (generato da `scripts/make-mock.mjs`, 2 fogli "Bambini" e
  "Note", 25 KB): 14 indirizzi reali di Neviano/Bazzano/Urzano/Cedogno + 1 refuso ("Piazza Mat 14" → dubbio 0.84
  con candidato "piazza matteotti 14") + 1 indirizzo inventato (non trovato) + 3 righe con errori (nome mancante,
  via mancante, andata+ritorno falsi) + 1 riga vuota; 1 carrozzina, 1 senza ritorno, 2 con via di ritorno diversa,
  1 con via+civico nella stessa cella. Link di download nella fase Importa (anche per `bambini-40.csv`).
- **Bug scoperto grazie al mock**: `sql.js` 1.17.0 è compilato senza FTS5 (`pragma compile_options` → solo FTS3/FTS4;
  `CREATE VIRTUAL TABLE … USING fts5` → "no such module: fts5"). Le query FTS del geocoder finivano nel `catch` e
  tornavano vuote: funzionavano solo match esatto e fallback fuzzy. Sostituito con **`sql.js-fts5@1.4.0`** (stesso
  API, wasm 1,2 MB) caricato passando `wasmBinary` (fetch dell'asset wasm in browser, readFile nei test Node);
  rimosso `sql.js` dalle dipendenze. FTS5 + bm25 ora girano davvero: il refuso del mock dà "da confermare 0.84"
  invece di essere accettato o ignorato.
- Geocoder: via senza civico ora ha tetto 0.93 (prima FTS5 spingeva a 0.99); candidati < 0.55 scartati (non
  trovato senza match); `tests/e2e/flow.spec.ts` nuovo test sul mock Excel (16 validi, 3 da sistemare, 2 fogli,
  mappatura auto, 16/18 pronti → conferma dubbio → 17/18).
- Verifiche: `npx vitest run` 49/49 · `npx playwright test` **8/8** · `tsc --noEmit` pulito · Lighthouse `/app` 98–99,
  `/playground` 99 (performance), accessibilità 100.

## Mappa leggibile + percorsi sulle strade + picking (2026-12-22)

- **Etichette**: glifi Noto Sans Regular/Italic (0-255, 256-511, 8192-8447) copiati in `public/fonts/` (532 KB,
  OFL, da Protomaps basemaps-assets, aggiunti a NOTICE); style `glyphs` stessa origine (SW cache-first + v4).
  Layer symbol: `road-labels-major` (z≥11), `road-labels-minor` (z≥13), `place-labels` (z≥9, senza
  isolated_dwelling/farm per non affogare le vie). `text-max-angle: 180` e `symbol-spacing` 180/140: con 35° le
  strade di montagna non prendevano nessuna etichetta (verificato: 0 → 3 simboli).
  Sotto z12 le tile Protomaps non hanno `name` sulle strade → il source PMTiles usa `minzoom: max(12, …)` in
  overzoom (mappa `minZoom 10`, `maxBounds` sul bbox+0.15°): nomi visibili anche nella vista d'insieme.
- **Geometria percorso**: `computePaths()` in `net.ts` (Dijkstra con predecessori per gruppo di partenza, output
  flat `Float64Array` + `Uint32Array` offset), nuovo metodo worker `paths`; `NetSession` in `net.ts` tiene vivo il
  worker dopo `matrix` (load → matrix → paths). In App `withGeometry()` costruisce le gambe dai giri risolti
  (rimessa→tappe→scuola / scuola→tappe→rimessa), concatena le polilinee con raccordo ai punti reali e aggiorna
  `ScheduledRoute.line` + GeoJSON; cache per gamba; ricalcolo anche su sposta/blocca tappa (sessione riusata).
  Progresso fase `paths` ("Disegno i percorsi sulle strade…"). Fallback linee rette se la sessione non c'è.
  Verificato: andata 2483 punti, ritorno 2788 (prima: ~40); screenshot con percorso che segue le curve.
- **Picking**: la mappa in modalità picking va a zoom 13 (anche se il load finisce dopo il clic: `pickModeRef` nel
  load handler), segnaposto `draggable` (dragend → onPick), clic sulla mappa, coordinate mostrate sotto la mappa,
  testo con indirizzo leggibile; `maxBounds` evita di perdersi fuori area.
- Test: `net.test.ts` 8 test (computePaths sintetico: passa dall'angolo; non agganciato → vuota; PMTiles reale
  polilinea >5 punti). E2E: `data-route-points > 300` in andata e ritorno, `data-zoom > 12.5` in picking.
  `npx vitest run` **51/51**, `npx playwright test` **8/8**, `tsc --noEmit` pulito, build 11 pagine,
  Lighthouse `/app` 98/100, `/playground` 99/100 (accessibilità 100).

## Mappa iniziale + ricerca sulla mappa (2026-12-22)

- **Mappa vuota sotto z12**: con `source.minzoom = 12` MapLibre non carica nulla se lo zoom mappa è <12 (geocode/config
  partivano a ~10.6 = solo sfondo + controlli). Rimesso `source minzoom = minzoom` (archivio z0–15) e vista iniziale
  della regione forzata a **z≥12** sul centro bbox (fitBounds poi jumpTo se <12): mappa piena con nomi da subito;
  zoomando sotto 12 spariscono solo i nomi (tile z10/11 senza `name`).
- **Ricerca mappa** (`Geocoder.suggest(query, 8)`): accetta «Via X 12», «Via X» o «Via X, Comune»; indirizzi con civico
  (via `find`, candidati `kind:'address'`) e vie aggregate per comune con centroide (`kind:'street'`, match esatto +
  FTS5 + fallback per parola con Dice/prefisso ≥0.65 → refusi tipo «Via Galilei» → «Via Galileo Galilei»).
  UI in step 2 e 3 sopra la mappa: input + Cerca + lista risultati; clic → marker 🔍 e zoom 15; se c'è un target di
  picking attivo (indirizzo/scuola/rimessa) assegna subito la coordinata (salva cache/campo e chiude il picking).
- Test: geocoder 12 test (suggest indirizzo/via/città/vuoto), e2e mock esteso: ricerca via → zoom >14.5 + marker,
  poi Segna sulla mappa + ricerca «Piazza Matteotti 14» → 18/18 pronti con «segnato sulla mappa».
  `npx vitest run` **52/52**, `npx playwright test` **8/8**, `tsc` pulito, build 11 pagine.

## Fix: "Svuota cache correzioni" non faceva più sistemare le vie (2026-12-22)

- Sintomo: dopo lo svuotamento tutti gli indirizzi restavano «in coda» e senza pulsanti (Segna sulla mappa / candidati)
  perché l'effetto di geocodifica automatica non aveva `geoMap` tra le dipendenze e non ripartiva.
- Fix: corpo della geocodifica estratto in `runGeocode(pending)` (`useCallback`, `geoBusyRef` per evitare doppie
  esecuzioni); l'effetto lo chiama per gli indirizzi mancanti; il pulsante ora pulisce cache + `geoMap` + `editQueries`,
  mostra «Cache correzioni svuotata: ricalcolo gli indirizzi…» e chiama subito `runGeocode(addresses)` (disabilitato
  mentre `geoBusy`). Dopo lo svuotamento si torna a 16/18 sul mock (dubbio 0.84 + non trovato) con i pulsanti attivi.
- Test e2e nel caso mock: 18/18 → Svuota cache → 16/18, badge dubbio 0.84, 2× «Segna sulla mappa» → conferma → 17/18.
  `npx vitest run` 52/52, `npx playwright test` 8/8, `tsc` pulito, build 11 pagine.
