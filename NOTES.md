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

## Richieste 1–10 del 2026-12-25: multi-area, confini, tappe finte (2026-12-25)

- **Home/import**: pulsante «Inizia ora →» in fondo a «Come funziona»; `public/data/modello-bambini.xlsx` (12 colonne,
  2 righe esempio, foglio Note) generato da `scripts/make-mock.mjs` (SheetJS 0.20 ESM: `XLSX.write` buffer + fs).
- **Multi-area**: checkbox in step 2 (almeno una), `MultiGeocoder` (candidati/suggerimenti uniti e dedup), `MapView`
  con `mapUrls` (tiles PMTiles multipli), `loadGraphFromUrls`/`buildGraphFromPmtilesList` (tile z15 unite, dedup x/y),
  config/scenario con `regionIds`. Seconda area **Traversetolo** (`pmtiles extract` bbox 10.325,44.585,10.455,44.700):
  12 127 civici, 86,2% con via, SQLite 1,47 MB (gz 0,44), PMTiles 3,87 MiB. `prova-30-<id>.json` per area.
- **Indirizzi**: «Aggiungi un indirizzo a mano» (`manualKids` in App: geocodifica, tappe, export, scenario, Rimuovi);
  ogni riga ha «Modifica/Chiudi» con candidati/testo/mappa e «Ripristina» (`removeGeocacheEntry` → solo quel match).
- **Dataset (bug Bazzano)**: `build.mjs` usa i confini Overpass `admin_level=8` (`.tools/comuni.json`, way cuciti in
  anelli, point-in-polygon → comune reale) + `places` letti con margine 6 km; località = centro più vicino **dentro
  lo stesso comune**. Piazza Matteotti 32 → Ciano d'Enza; 30 località; rigenerati dataset, `regions.json`, mock
  (4 località più popolate, refuso a Ciano), prova-30 (Vetto, senza via+num doppi → 30/30 entro 80 m).
- **Step 3**: tooltip `?` su «Orari, vincoli e obiettivo»; card «Tappe finte» (clic sulla mappa, etichetta, rimozione,
  marker T, `fakeStops` nello scenario con `parseFakeStops`). In `buildStops` = stop con 0 bambini/posti per direzione;
  il solver le serve come le altre.
- **Step 4**: `addressStopLabel` usa via/civico/comune del match risolto/confermato (tabella, non serviti, foglio di
  marcia, Excel); cache al riavvio rifà `find` per la via canonica ma tiene le coordinate (manuale se discostano).
- Docs: README, `data-build/README.md`, `docs-content.ts`; Playground legge `prova-30-<area>.json`.
- Test: vitest **60/60** (nuovi: MultiGeocoder, removeGeocacheEntry, scenario `regionIds`/`fakeStops`, tappa finta
  nel solver, regressione Ciano d'Enza sul dataset reale); Playwright **11/11** (nuovi: multi-area + indirizzo a mano,
  tappa finta nel flusso non trovato, Modifica/Ripristina su trovato 1.00, home/modello, playground 30/30).
  `tsc --noEmit` pulito, build 12 pagine. Da caricare in release `data`: `map-traversetolo.pmtiles`,
  `addr-traversetolo.sqlite.gz`.

## Geocoding: comune/frazione risolto in coordinate + località più fini (2026-12-25)

- **Problema**: «Piazza Matteotti 3, Bazzano» finiva sempre a Ciano d'Enza (trovato 0.92) perché il comune era
  solo una stringa (`-0.08` di penalità) e il dataset etichettava i civici solo col comune capoluogo; nel riquadro
  Modifica il testo partiva senza comune, e la ricerca mappa filtrava per uguaglianza esatta del comune (lista vuota).
- **Dati**: `build.mjs` ora assegna la località al place più vicino includendo anche `hamlet/locality/neighbourhood`
  (Castione de' Baratti, Costa di Bazzano, …) e scrive `addr.comune` (comune reale dai confini) + tabella
  `places` (1349 Neviano / 875 Traversetolo: nomi, kind, comune, `is_comune`, lat/lon; comuni senza place = centroide).
  Rigenerati `addr-neviano.sqlite(.gz)` (0,70/0,23 MB), `addr-traversetolo.sqlite(.gz)` (1,71/0,49 MB), mock e prova-30.
- **Geocoder**: `cityContext()` risolve il comune scritto (esatto, poi refuso/parziale) e `applyCity()` adatta la
  confidenza: match di stringa o frazione contenuta (es. Bazzano ⊂ Costa di Bazzano) → bonus; comune reale uguale per query di comune; altrimenti penalità per distanza (lieve entro 3,5 km, forte
  oltre → dubbio/non trovato). Se la via esiste solo altrove aggiunge il centro del luogo come candidato (conf ~0.8)
  così è selezionabile e trascinabile. `suggest()` non filtra più per comune esatto, aggiunge `kind:'place'`
  (luogo) e accetta anche solo «Bazzano». UI: input Modifica precompilato con «via civico, comune», badge «luogo»,
  bottone «Usa Bazzano (centro)».
- **Esito**: `Piazza Matteotti 3, Bazzano` → dubbio 0.80, best = centro Bazzano (44.5711,10.3699), candidato Ciano 0.78;
  `Piazza Matteotti 3, Ciano d'Enza` → trovato 1.00; `Strada dei Baratti 1, Bazzano` → trovato 0.89 (Castione de' Baratti).
  Test: vitest 63/63, Playwright 11/11, `tsc --noEmit` pulito.

## Caricamento scenari: «Failed to fetch dynamically imported module» (2026-12-26)

- **Causa**: i moduli lazy (export/Excel, MapView, workbook) sono chunk con hash (`_astro/export.<hash>.js`).
  Se la pagina aperta è di una build precedente (o si passa da `preview` a `dev` sulla stessa porta 4321) il
  file non esiste più → l'`import()` fallisce e il catch lo mostrava come «Scenario non valido». Non era il JSON.
- **Fix**: `src/core/chunks.ts` (`isChunkLoadError`, `chunkLoadErrorMessage`, `installChunkReload`): ascolta
  `vite:preloadError` e ricarica la pagina una volta (guardia sessionStorage 15 s, niente loop); se il chunk
  manca anche dopo, il messaggio dice di ricaricare (Ctrl+Maiusc+R) invece di incolpare lo scenario. Applicato
  a caricamento scenario, salvataggio scenario, export Excel, lettura file.
- **Verifica**: simulato 404 sul chunk export → la pagina si ricarica da sola e lo scenario poi si carica;
  secondo tentativo entro 15 s → messaggio «L'app è stata aggiornata…» (niente reload a raffica).
  Vitest 67/67 (nuovo `chunks.test.ts`), `tsc` pulito, build 12 pagine, e2e `flow.spec.ts` 6/6.

## Mappa: buchi grigi con più aree + etichette strade illeggibili (2026-12-26)

- **Sintomo** (screenshot utente): un rettangolo 512×512 senza basemap (solo `bg`, strade/acqua/fiume assenti)
  mentre il percorso ci passa sopra, e stringhe di lettere schiacciate/ruvide lungo le strade curve del percorso.
- **Buchi grigi**: con più aree `tiles` aveva 2 URL nello stesso source vettoriale, ma MapLibre sceglie l'URL con
  `urls[(x+y) % urls.length]` (round-robin, non failover): metà delle tile di Neviano veniva chiesta all'archivio
  Traversetolo → tile vuota → resta il solo background (243,246,241). Fix in `basemapStyle` (estratto in
  `src/components/basemapStyle.ts`): **un source per archivio** (`pm0`, `pm1`, …) con `bounds` della propria area
  (`mapBounds` da `regions.json`, passato da App nei 3 MapView) e layer duplicati per source, **raggruppati per
  tipo** (tutte le `earth` prima di tutte le `road-*`) così dove i bbox si sovrappongono lo sfondo di un'area non
  copre le strade dell'altra; attribution solo sul primo source.
- **Etichette**: `text-max-angle: 180` con `text-rotation-alignment: map` faceva seguire alle lettere ogni
  micro-curva delle strade di montagna (es. «Via Faviano Inferiore» lungo il fiume): lettere ruotate una per una
  e sovrapposte → sembrava una linea tratteggiata. Portato a **60** (compromesso: a 35 le montagne restavano senza
  etichette); [verificato a z12 e z14] etichette presenti e leggibili (via Faviano Inferiore verticale leggibile,
  Strada la Sorbia, Strada la Pilla, ecc.).
- Test: nuovo `src/components/__tests__/basemapStyle.test.ts` (2 source con 1 URL ciascuno, layer per source
  raggruppati per tipo, attribution una volta). Vitest **70/70**, Playwright **11/11**, `tsc` pulito, build 12 pagine.

## Indirizzi: CAP, pulsanti chiari, lista scrollabile con mappa a vista (2026-12-26)

- **Domanda utente**: «se nell'Excel ci fossero i CAP il puntamento migliorerebbe?» Risposta: oggi **no**, perché
  `addr.cap` è vuoto in tutti i dataset (le tile Protomaps non portano il CAP; `data-build/build.mjs` scrive `''`).
  Il codice però ora è pronto: `normCap` (5 cifre, ignora `''`/`00000`), `parseQuery` accetta «Via X 12, 13900 Comune»,
  `Geocoder.applyCap`: CAP uguale +0.03, CAP diverso −0.25 (→ «da confermare», mai match silenzioso), cache key con
  il CAP in coda solo se presente. `runGeocode` passa `cap: a.cap`; il campo CAP era già importato/validato.
  Con dataset senza CAP nessun effetto: a puntare restano comune/frazione + distanza + mappa.
- **Pulsanti**: «Cerca» → **«Cerca indirizzo»** (testo modificato → miglior match, Invio funziona) e
  **«Segna sulla mappa»** diventa un blocco numerato («1 · Correggi il testo…», «2 · Oppure scegli tu il punto»);
  attivo mostra «Clicca sulla mappa…» + **Annulla** (anche **Esc**). La ricerca sopra la mappa diventa
  «Cerca sulla mappa» con hint contestuale («Scegli un risultato: diventa subito la posizione di …» oppure
  «sposta solo la vista»); il riquadro Mappa mostra banner «Clicca sulla mappa per posizionare «X»» + Annulla.
  `startPick` porta in vista la mappa se non è visibile (mobile); `searchEdited` seleziona l'indirizzo e, se
  trovato, chiude il segnaposto su quello; il segnaposto è trascinabile solo in pick mode (prima si trascinava
  a vuoto).
- **Layout**: su ≥901px `.geo-list-card` è un pannello `max-height: calc(100vh - 1.5rem)` con `.addr-list` che
  scorre dentro (titolo, «Aggiungi a mano», Avanti/Svuota cache fissi) e `.geo-map-card` sticky in alto; su
  schermi stretti `.addr-list` max 55vh e scroll. Misure a 1280×900 con 40 indirizzi: card lista 876px,
  lista 677px client / 4233px scroll, mappa 595px sempre a vista, pagina 1470px.
- **Verifica**: vitest 71/71 (2 nuovi test CAP nel fixture 00011/00022), `tsc --noEmit` pulito, Playwright
  `flow.spec.ts` 6/6 e `site.spec.ts` 5/5 su build di produzione; screenshot desktop e 420×800 controllati.
  Nota ambiente: un `astro dev` rimasto acceso sulla porta 4321 (riusato da `reuseExistingServer`) fa fallire
  i test CSP di `site.spec.ts` (in dev la CSP non è nel meta): spento il processo, 5/5.

## Mappa: pin trascinato ai bordi, fase 3 con mappa a destra, fiumi/laghi inesistenti (2026-12-26)

Tre segnalazioni dell'utente, tutte chiuse con verifica in browser (dev + build di produzione).

- **«Segna sulla mappa»: il segnaposto trascinato non faceva scorrere la mappa.** In `MapView` il marker di pick
  ora ha un `requestAnimationFrame` attivo da `dragstart` a `dragend`: proietta il pin (`map.project`), se è dentro
  la fascia di bordo (`edge = clamp(20% del lato, 28..72 px)`) calcola una velocità proporzionale alla penetrazione
  (max 650 px/s, `dt` reale) e sposta il centro con `jumpTo(unproject([w/2 − dx, h/2 − dy]))`, poi ri-aggancia il
  marker a `unproject(p)` così resta sotto il puntatore mentre cambia le coordinate. `maxBounds` continua a fare da
  tappo (se la mappa non si muove il pin non scivola). Misurato: trascinando a 14 px dal bordo sinistro per 1,2 s la
  rimessa passa da lon 10.311 a 10.077 (mappa scorsa a ovest), lat invariata.
- **Fase 3 «Scuola e mezzi»: «Rimessa sulla mappa» sembrava non fare nulla** (la mappa stava in fondo alla pagina e
  `startPick` cercava `mapCardRef` solo nella fase 2 → ref nullo). Ora la fase 3 usa lo stesso `.geo-layout` della
  fase 2: `<div class="config-col">` con i moduli (scuola, veicoli, tappe finte, orari) a sinistra e
  `<section class="card map-card geo-map-card">` sticky a destra (stessa `mapCardRef`, `height` 420). In più: su
  schermi stretti `startPick` porta la mappa in vista (`scrollIntoView` se meno di ~240 px sono visibili, prima
  guardava solo `top/bottom`), e cambiando fase la pagina torna in cima (`useEffect` su `step` → `scrollTo(0,0)`),
  così non si atterra a metà form. Misure a 1280×900: card mappa x=703 (moduli x=136, stessa riga y=201); dopo
  scroll di 900 px la mappa resta a top=170; a 700×800 dopo il clic su «Rimessa sulla mappa» la mappa passa da
  top=1025 a top=363 (visibile).
- **Fiumi/laghi che non esistono facendo zoom in/out** (screenshot utente: fascia azzurra larga 300+ px dove c'è
  solo un torrente). Causa vera: **MapLibre 6 triangola nel bucket `fill` anche le LineString** dello stesso
  source-layer (`FillBucketBuilder.populate` filtra solo con i filtri di stile, non per `feature.type`;
  `addFeature` fa `classifyRings(geometry)` → la linea viene chiusa e riempita). Il layer `water` Protomaps mescola
  poligoni (water/swimming_pool) e linee (river/stream/canal/drain/ditch): ogni torrente diventava un poligono
  chiuso → «laghi» enormi a chiazze, a seconda delle tile in vista (verificato: `queryRenderedFeatures` a z15
  restituiva `water-0:stream:LineString` sotto i pixel azzurri). Fix in `basemapStyle.ts`: filtro
  `['==', ['geometry-type'], 'Polygon']` su tutti i fill (`earth`, `landuse`, `water`, `buildings`, in `['all', …]`
  per i building) e nuovo layer **`water-line`** (type line) per river/canal/stream/drain/ditch, `line-width`
  interpolata su zoom con `match` sul `kind` (river/canal 0.8@11 → 2.6@14 → 12@17 → 50@20; gli altri ~⅓), colore
  `#a9d2ea`. Misura: % di pixel azzurri nell'area di Provazzano z13–z17 da 3.5/4.2/6.3% (fasce finte) a
  0.7/0.3/0.4%; 10 giri di zoom a rotella su build di produzione → max 1.8% (solo acqua vera).
- **Test**: nuovo `tests/e2e/config-map.spec.ts` (mappa a destra del form, segnaposto rimessa, trascinamento al
  bordo → longitudine rimessa che cala) + nuovo caso in `basemapStyle.test.ts` (fill solo-poligoni + `water-line`).
  `flow.spec.ts:139` reso robusto: `scrollIntoViewIfNeeded()` prima del clic a coordinate sulla mappa (prima
  contava sullo scroll lasciato dalla fase 1; con il ritorno in cima il centro mappa finiva sotto la piega).
  Verifica finale: `tsc --noEmit` pulito, vitest **72/72**, Playwright **12/12** su `npm run build` + `astro preview`
  (spento l'`astro dev` rimasto sulla 4321: in dev la CSP non c'è e `site.spec.ts` fallirebbe).

## Giro sicurezza/privacy 2026-12-26 (da-correggere 10–14, da-implementare 18–25)

- **10 · prima riga dubbia**: `headerRowGuess`/`isHeaderCell` spostati in `importer.ts` (workbook li ri-esporta);
  in dubbio la prima riga resta tra i dati e in fase Importa compare «La prima riga contiene i titoli?» (Sì/No →
  `readWorkbook(..., { headers })` con l'`ArrayBuffer` tenuto in `importSourceRef`). `presetHeaders()` mette
  «Colonna N» al posto delle intestazioni non riconosciute: niente nomi in `scuolabus.mappings`.
- **11 · scenario in cache**: `loadScenarioFile` → `applyScenarioText`; `key = geoKey(via, civico, comune)`
  ricalcolata (quella del file si ignora), conferma unica se ci sono coordinate nuove o diverse; se si rifiuta,
  le coordinate valgono solo per il lavoro aperto (`writeCache=false`).
- **12 · limiti**: `MAX_FILE_BYTES` 5 MB (Excel/CSV e scenari), `sheetRows` + range clampato a 5000×200 in
  `readWorkbook` (prima `sheet_to_json` espandeva A1:XFD2000 → 11 s), righe con celle in coda tagliate,
  `Math.max(...)` sostituito da un ciclo, `!fullref`/conteggio a-capo per il flag `truncated`; tetti in
  `validate.ts` (bambini/tappe 3000, veicoli 50, tappe finte 500, stringhe 300).
- **13 · .gitignore**: `scenario-scuolabus-*.json`, `percorso-scuolabus-*.xlsx`, `.env*` (tranne `.env.example`).
- **14 · audit**: `overrides` in `package.json` (`css-select` 7.0.0, `domutils` 4.1.2, `css-what` 8.1.0) →
  `npm audit` 0 vulnerabilità, build e test verdi.
- **18 · header**: `public/_headers` con `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`
  (camera/microfono/geolocalizzazione) e HSTS oltre a `frame-ancestors`/`X-Frame-Options`.
- **19 · cache**: `scuolabus.geocache` diventa `{v:2, exp, e}`; scade il 1º settembre (`cacheExpiry`), il formato
  vecchio viene buttato, `runGeocode` non salva più i match automatici (solo candidato/ricerca/segnaposto),
  casella «Ricorda le correzioni su questo computer» (`scuolabus.remember`).
- **20 · scenario cifrato**: `src/core/crypto.ts` (PBKDF2-SHA-256 310 000 + AES-GCM, salt 16 B, IV 12 B, envelope
  `formato: 'scuolabus-cifrato'`, `versione: 2`). In fase 4 `<details>` password per il salvataggio; in fase 1
  pannello password per aprirlo (password sbagliata → errore chiaro).
- **21 · stampa/Excel**: `src/core/names.ts` (`kidsText`/`wcKidsText`, `initials`); select «Nomi su foglio di
  marcia ed Excel» (completi/iniziali/conteggio) + casella ♿; `confirmMinors()` prima di stampa/Excel con i nomi
  completi.
- **22 · CI**: `.github/workflows/ci.yml` (`npm ci`, `tsc`, `vitest`, `npm audit --omit=dev --audit-level=high`,
  permessi `contents: read`) e `.github/dependabot.yml` (npm settimanale, xlsx escluso, actions mensile).
- **23 · conferma** su «Cancella tutti i dati locali».
- **24 · integrità**: `build.mjs` scrive `addrSha256`/`mapSha256` in `regions.json`; `scripts/verify-data.mjs`
  (`npm run data:verify`, `--write`) e test unit che confronta i file locali; `dataUrl()` solo percorsi relativi.
- **25 · CSP**: `worker-src 'self'` (tolto `blob:`), `style-src 'self'` + hash di Astro e
  `style-src-attr 'unsafe-inline'` via `{ resource: "'unsafe-inline'", kind: 'attribute' }`.
- **Test**: `hardening.test.ts` (prima riga, limiti, crypto, nomi, dataUrl, SHA dataset), `storage.test.ts`
  (scadenza/remember), `hardening.spec.ts` (domanda prima riga + preset, scenario chiave/conferma, password +
  stampa conteggi); aggiornati `flow.spec.ts` (cache vuota finché non c'è una correzione manuale) e `site.spec.ts`
  (nuova CSP). Verifica finale: `tsc --noEmit` pulito, vitest **85/85**, Playwright **15/15**, build 12 pagine.

## Difetti trovati rileggendo il codice (2026-12-26, dopo il giro 10–25)

- **20 · password con spazi**: `saveScenarioFile` faceva `trim()` e `openEncryptedScenario` no → un file
  cifrato con «ciao  » non si apriva. Ora la regola è una sola: `normalizeScenarioPassword()` in `crypto.ts`
  (trim), usata in apertura; il salvataggio usa lo stesso trim.
- **10 · preset vecchi**: `loadMappingPresets()` ripulisce le intestazioni con `presetHeaders()` (le non
  riconosciute → «Colonna N») e, se cambia qualcosa, riscrive `scuolabus.mappings`: i nomi dei preset salvati
  prima della correzione spariscono al primo avvio. Anche `saveMappingPreset()` ripulisce (difesa in più).
- **3 · foglio di marcia con più aree**: `PrintSheet` riceveva `region?.nome` (solo la prima area). Ora
  `regionNames` = tutte le aree unite da « + », come nell'Excel (stessa variabile per i due export).
- **10 · più fogli**: `readWorkbook({ headers })` accetta anche una mappa `nome foglio → modo`
  (`'auto' | 'yes' | 'no'`). In `App.tsx` lo stato è `sheetHeaderModes` (per foglio, chiave = nome) e
  `readIntoWorkbook(..., keepSheetName)` ritrova per nome il foglio che si stava guardando dopo il riordino
  per numero di righe: la risposta vale per quel foglio e non si torna al primo.
- **Test**: unit in `hardening.test.ts` (password con spazi, mappa per foglio) e `storage.test.ts` (migrazione
  preset con nomi, idempotenza); e2e in `hardening.spec.ts` (file con due fogli: risposta sul secondo,
  si resta lì, il primo non cambia; password salvata con spazi e riaperta con spazi) e `flow.spec.ts`
  (intestazione del foglio di marcia con due aree).

## Prima visita già pronta (2026-12-26)

Obiettivo: chi apre il sito trova mappa e indirizzi già scaricati (niente attesa alla prima area selezionata).

- **`public/warm.js`** (nuovo, caricato da `Base.astro` in produzione su **tutte** le pagine, come `register-sw.js`):
  a 400 ms dal `load` legge `data/regions.json`, mette in fila `addr` di tutte le aree e poi le `map`, aspetta che
  il SW controlli la pagina (`ready` + `controllerchange`, max 6 s) e gli manda `{type:'warm', urls}`; senza SW
  ricade su `fetch` in sequenza (cache HTTP). Avanzamento via evento `window` `scuolabus-warm`
  (`{state:'start'|'progress'|'done', done, total, file}`).
- **`public/sw.js`** (v5): `message` handler `warm` che riempie `scuolabus-v5-data` (`loadFull` per i `.pmtiles`,
  `cache.put` per gli altri) e risponde al client con l'avanzamento; `SHELL_URLS` ora include `warm.js`,
  `register-sw.js` e i **6 glifi** dei font (prima offline le etichette della mappa cadevano sul font di sistema);
  il routing cache-first copre tutti i file statici della shell (`SHELL_FILES`), non solo `/_astro/*` e `/fonts/`;
  `activate` confronta `data/regions.json` con quello in `scuolabus-v5-stamp` e, se è cambiato, svuota la cache
  dati (niente più dataset vecchi in cache dopo una rigenerazione senza bump di `VERSION`).
- **`App.tsx`**: via il vecchio prefetch dei soli pmtiles selezionati; nuovo effetto che a 500 ms prepara
  `ensureGeocoder(selectedRegions)` + `import()` di workbook/export/MapView (`appReady`); badge in testa
  «Preparo i dati per l’offline… n/m» → «Dati offline pronti: mappa e indirizzi già scaricati» (solo a `warm`
  finito **e** `appReady`). `ensureGeocoder` ora azzera il rifiuto appeso, così un errore di rete non resta
  incollato fino al reload.
- **Test**: nuovo e2e in `site.spec.ts` (dalla home si popola la cache con 2 `.sqlite.gz` + 2 `.pmtiles`; in `/app`
  compare il badge; poi offline: reload, import di `bambini-40.csv` e 40/40 geocodificati).
  Verifica finale: `tsc` pulito, vitest 91/91, Playwright 18/18, build 12 pagine.

## Preparazione open source (2026-12-26, da `open-source.md` del vault)

Obiettivo: repo presentabile come pubblico, licenza **EUPL-1.2** (scelta da Yvan tra EUPL e AGPL-3.0: copyleft,
testo ufficiale in italiano, familiare alla PA).

- **Licenza**: `LICENSE` = **testo ufficiale EUPL v1.2 puro** (niente intestazione: vedi sotto);
  `EUPL-1.2-IT.txt` = versione ufficiale italiana («Concesso in licenza a norma dell'EUPL»), copia identica servita
  in `public/licenses/EUPL-1.2-IT.txt` (un test in `repo.test.ts` la confronta). Avviso di licenza e copyright
  («Licensed under the EUPL» · © 2026 Yvan) in testa a `NOTICE` + README. `package.json` → `EUPL-1.2`.
  `NOTICE` riscritto: avviso EUPL · dataset ODbL (non EUPL: «chi li ripubblica» lo deve sapere) · librerie con
  versione e file · font OFL. Piede del sito: «Licenza EUPL-1.2 · dati e mappa ODbL».
  **Trappola GitHub**: con l'intestazione («Copyright… Licensed under the EUPL» + riga `---`) sopra il testo,
  `license` dell'API restava `NOASSERTION`/Other (Dice 0,989 sotto soglia); con il solo testo ufficiale (Dice 1,0)
  → `EUPL-1.2`. In più il file italiano si chiama `EUPL-1.2-IT.txt` e non `LICENSE.it`: `LICENSE.<ext>` è un nome
  che licensee conta come secondo file di licenza. Morale: in `LICENSE` solo il testo, l'avviso altrove.
- **Testi di terzi in `dist/`**: `public/licenses/*.txt` (ODbL 1.0, OFL 1.1 Noto Sans, BSD-3 di MapLibre/PMTiles/
  pbf/vector-tile/Protomaps basemaps, MIT sql.js e React, Apache-2.0 SheetJS) + pagina **`/licenze/`**
  (`src/pages/licenze.astro`) che li linka; `site.spec.ts` controlla anche `/licenze/`, `/docs/dati/`,
  `/dati/traversetolo/` (zero richieste esterne, CSP, h1). `repo.test.ts`: `pkg.license === 'EUPL-1.2'`, testi
  presenti (≥1 KB) e linkati da `NOTICE` e `/licenze/`, `EUPL-1.2-IT.txt` coerente; il test sugli URL in `src/` ora
  accetta i link `href` verso `openstreetmap.org`/`eupl.eu` (sono link, non risorse caricate).
- **Release `data` aggiornata** (era 2026-12-22, solo Neviano vecchio): caricati `addr-neviano.sqlite.gz`
  (240 875 B, SHA `21171815…`), `addr-traversetolo.sqlite.gz` (518 094 B, `264d0406…`), `map-traversetolo.pmtiles`
  (4 062 482 B, `f083a0b9…`), `map-neviano.pmtiles` già giusto (`1399b641…`); digest GitHub = `regions.json`.
  Note della release riscritte: due aree, numeri, **licenza ODbL** esplicita, comandi di verifica.
- **README**: screenshot (`assets/screenshot.png`, 40 bambini → 2 bus, fase Percorsi con la mappa; rifatto con
  Playwright da `dist/`), clone nel paragrafo Avvio (prima non c'era!), un solo `gh release download` con due
  `--pattern`, «repo privato» via da Pubblicazione, nuova sezione **«Aggiungere un comune»** (5 passi),
  «Contribuire», licenza per esteso (codice/dati/librerie). `data-build/README.md`: numeri aggiornati
  (0,70/0,23 e 1,71/0,49 MB, 157 e 129 località, `places` 1 349/875) + `gh release upload --clobber`.
  `docs-content.ts`: numeri nuovi e licenza ODbL vs EUPL. `dati/[regione].astro`: idem con link a `/licenze/`.
- **Documenti nuovi**: `CONTRIBUTING.md` (comandi, mappa dei file, le tre regole: determinismo / budget ms /
  niente nomi in storage, cosa far verificare a occhio, licenza in entrata = in uscita, best effort),
  `SECURITY.md` (advisory privata GitHub, cosa è già coperto con i numeri veri: 5 MB, 5000×200, tetti
  `validate.ts`, PBKDF2 310k + AES-GCM), `.github/ISSUE_TEMPLATE/{bug_report,feature_request,nuovo-comune}.yml`
  + `config.yml` (link all'advisory) + `pull_request_template.md`: tutti con l'avviso «mai file veri, usa
  `mock-bambini.xlsx`».
- **Dati di esempio**: nomi chiaramente finti (colori e metalli in ordine alfabetico: Alessandro/Alice/…/Zoe,
  `Bambino 01…30` nel playground), indirizzi = civici OSM reali. Nessun segreto né path personale nei file
  tracciati (`git ls-files | grep` su `Users\`, email, token: niente).
- **Verifica**: `tsc` pulito · vitest **93/93** · Playwright **18/18** · build **13 pagine** (c'è `/licenze/`) ·
  `data:verify` 4/4 · clone pulito in `/tmp` (`git clone` + `npm ci` + dataset dalla release): `tsc` pulito,
  vitest 90 passati + 3 saltati (i test sul dataset reale vogliono il `.sqlite` decompresso: `gunzip -k`, vedi
  README), build 13 pagine. `npm audit --omit=dev` 0 vulnerabilità.
- **Resta a Yvan**: rendere pubblico il repo (irreversibile di fatto), argomenti/topic, secret scanning e
  branch protection dopo il flip; `NOTES.md` resta pubblico così com'è (riletto: niente da togliere).

## 2026-12-26 — audit licenze: 17 dipendenze indirette + Astro/Vite

- **`public/licenses/`**: 19 testi nuovi, copiati verbatim dai tarball (tranne `murmurhash-js`, che nel tarball
  non ha il `LICENSE`: testo dal README upstream, © 2011 Gary Court). MapLibre: 8 ISC (`point-geometry`,
  `geojson-vt`, `maplibre-gl-style-spec`, `earcut`, `kdbush`, `potpack`, `quickselect`, `tinyqueue`), 5 MIT
  (`vt-pbf`, `bidi-js`, `gl-matrix`, `murmurhash-js`, `zustand`), 2 BSD-2 (`tiny-sdf`, `unitbezier`),
  `@maplibre/mlt` MIT OR Apache (file upstream con entrambi, si applica MIT). PMTiles: `fflate` MIT.
  Bundle: `MIT-Astro.txt` (runtime `<astro-island>` + `client-*.js`) e `MIT-Vite-Rolldown.txt`
  (`rolldown-runtime-*.js`).
- **`NOTICE`** riscritto: sezione «Dipendenze indirette» con versioni e file, Astro/Vite spostati tra le librerie
  incluse, file di esempio dichiarati ODbL, footer stampa/Excel con `ODbL 1.0 · openstreetmap.org/copyright`.
- **Copyright** `© 2026 Yvan (xYvanB)` in `NOTICE`, `README.md`, `/licenze/`.
- **Privacy**: l'IP log dell'hosting sta nel punto 2 (l'elenco resta di 10 voci, il test e2e conta 10 `<li>`) +
  card «Se lo usi in un Comune (GDPR)» (titolare = Comune, hosting = responsabile art. 28).
- **Test**: `repo.test.ts` cresce a 22 file attesi (soglia >400 B, i testi ISC sono ~730 B), controllo dei
  `license` in `node_modules` per i 17 pacchetti, controllo della stringa ODbL in stampa ed Excel.
- **Verifica**: `tsc` pulito · vitest **95/95** · build 13 pagine · `dist/licenses` 30 file.

## 2026-12-26 — audit #2: ESA WorldCover, link al sorgente, codice di condotta

- **ESA WorldCover (CC BY 4.0)**: i `.pmtiles` contengono `landcover` (z0–7) + `earth`/`water` da Natural Earth
  (pubblico dominio) e osmdata.osm.de (ODbL). Aggiunto `public/licenses/CC-BY-4.0.txt`; attribuzione in `NOTICE`,
  `/licenze/`, `/dati/<id>/`, piede di sito (Base.astro), crediti della mappa (link in `basemapStyle.ts` e sotto
  la mappa in App.tsx), docs, README, `data-build/README.md` e **note della release `data`** (aggiornate con
  `gh release edit`).
- **Sorgente (EUPL art. 5)**: link `github.com/xYvanB/percorso-scuolabus` nel piè di pagina (tutte le pagine) e in
  `/licenze/` (con la frase «un Comune che pubblica il sito così com'è deve tenerlo»), anche in `NOTICE`.
  `repo.test.ts`: domini ammessi estesi a github.com/esa-worldcover.org/protomaps.com + test che il link e la
  stringa WorldCover ci siano.
- **`CODE_OF_CONDUCT.md`** breve e originale (EUPL, niente Contributor Covenant da attribuire), link in
  `CONTRIBUTING.md` e README.
- **Cronologia MIT**: nota in README — i commit fino al 22/12 erano MIT, EUPL dal 26/12; nessun rewrite.
- **Verifica**: `tsc` pulito · vitest **96/96** · Playwright **18/18** (flow.spec controlla anche che i crediti mappa siano <a> veri) · build 13 pagine.

## 2026-12-26 — di nuovo online: https://xyvanb.github.io/percorso-scuolabus

- **Perché torna**: il repo ora è pubblico (Pages gratis solo su repo pubblico), quindi
  `.github/workflows/pages.yml` è tornato con le action aggiornate (checkout/setup-node v7,
  upload-pages-artifact/deploy-pages v5) e con `npm run data:verify` prima della build: se la release `data`
  non combacia con `public/data/regions.json` il deploy si ferma invece di pubblicare un sito che non trova i
  dataset. `gh release download` senza `|| true`: se la release non si scarica, niente build a metà.
- **Pages**: abilitato via API con `build_type=workflow` (Settings → Pages → Source = GitHub Actions, HTTPS
  forzato). L'artefatto è servito così com'è: niente Jekyll → `_astro/` va bene e `.nojekyll` non serve (ma non
  tornare a «Deploy from branch»). Range sui `.pmtiles` verificate live (206 da Fastly); `*.sqlite.gz` arriva
  come `application/gzip` senza `Content-Encoding` → `geocoder.ts` guarda i byte magici e decomprime lo stesso.
- **Bug visto solo con la base vera** (`/percorso-scuolabus`, senza slash finale, com'è in CI):
  `MapView.tsx` faceva `${base}maplibre-gl-worker.mjs` → `/percorso-scuolabusmaplibre-gl-worker.mjs` 404 →
  MapLibre senza worker, mappa senza tile, solve fermo a «Leggo strade e incroci dalla mappa…». In locale con
  `base='/'` non si vedeva. Ora `assetUrl(rel, base)` in `regions.ts` mette lo slash (la usa anche `dataUrl`),
  `MapView` la usa per il worker, e `regions.test.ts` copre base con/senza slash + base radice.
- **Licenze/privacy**: nessun cambio di licenza — il sito è la stessa opera EUPL-1.2 (piè di pagina con link al
  sorgente, art. 5) e i dataset restano ODbL con attribuzione in footer/stampa/Excel/`/dati/<id>/`. Solo il
  punto 2 di `privacy.astro` ora dice chi è l'hosting (GitHub Pages, GitHub Inc.): sempre 10 `<li>`.
- **README / data-build**: URL del sito in testa; sezione Pubblicazione riscritta (workflow, niente Jekyll,
  `public/_headers` ignorato da Pages → `frame-ancestors`/`X-Frame-Options` restano solo su Netlify/Cloudflare,
  `localStorage` per origine non per cartella).
- **Verifica**: `tsc` pulito · vitest **100/100** · Playwright site.spec 6/6 · build con
  `BASE_PATH=/percorso-scuolabus` provata in locale (7 pagine, zero errori/404, SW con scope
  `/percorso-scuolabus/`) · deploy Actions verde · live: playground 30/30 entro 80 m, `/app` 40/40 →
  «2 veicoli usati · 62,2 km · 1 h 49 min · 0 bambini non serviti», zero richieste esterne, zero errori console,
  badge «Dati offline pronti», `curl` 206 sulle Range.

## 2026-12-28 — restyling con il design system .italia (Designers Italia)

**Perché**: l'interfaccia era un CSS custom «da sviluppatore» (verde `#14532d`, system-ui, card con
bordo). Il riferimento scelto è il design system del Paese: palette Blu Italia, Titillium Web, angoli
4px, contrasti già verificati. Le regole sono ora scritte nero su bianco in **`design.md`** (vincolante,
citato da `AGENTS.md` e `CONTRIBUTING.md`) così anche le IA future le seguono.

**Cosa è cambiato**
- `global.css` riscritto con i token .italia: `--primary #0066cc` (+hover/active/light), colori di
  sistema (success `#008055`, warning `#cc7a00`, danger `#cc334d` con le varianti chiare), neutri
  `#262626`/`#5c6f82`, sfondo `#f5f5f5`. Bottoni pieni/outline, badge a pillola, card con ombra
  senza bordo, tabelle con `th` evidenziato, stepper a pillole, focus `outline: 2px #0066cc`.
- **Titillium Web self-hosted** (`public/fonts/*.woff2`, OFL 1.1 → `NOTICE`, `public/licenses/`,
  pagina `/licenze/`): niente CDN, coerente con CSP e offline. Vite riscrive gli `url()` dei font
  col `BASE_PATH` (verificato buildando con `/percorso-scuolabus`). Precache in `sw.js` (v6).
- Header sticky con logo SVG (autobus bianco su blu), nav con `aria-current`, footer con brand,
  hero in home (kicker + lead), favicon e icone PWA ridisegnate in blu (rigenerate con
  `.tools/icon.mjs` via Playwright), `theme-color`/manifest aggiornati.
- Palette veicoli `VEHICLE_COLORS` allineata (primo `#0066cc`, secondo `#cc334d`), marker scuola
  `#004080`. `print.css`: accent blu + Titillium.

**Allineamenti bottoni/campi (le regole che erano sfuggite a occhio)**
- `.btn` con `border: 1px solid transparent` e `padding: .4rem 1rem`: primario, secondary e input
  hanno **tutti 38.8px** (misurato con bounding rect, Δ 0.0px).
- `.row:has(> .field) > :not(.field) { margin-bottom: .6rem }`: nelle righe con campi, bottoni e
  checkbox si allineano al bordo inferiore degli input (prima il bottone scendeva 9.6px sotto,
  il margine del `.field` con `align-items: flex-end`).
- `small` tolto dove il bottone sta accanto a bottoni/campi a piena altezza (Svuota cache, Salva,
  Scegli/Rimessa sulla mappa, riga export fase 4…); resta solo nei contesti fitti (liste, tabelle).
- File input stilizzato via `::file-selector-button` (aspetto secondary, testo «Scegli file»
  localizzato dal browser); `input[type=color]` con altezza calcolata = input di testo.

**Verifica**: build ok con base `/` e `/percorso-scuolabus` · vitest 100/100 · Playwright 18/18 ·
screenshot home/app/fasi 1-4 rigenerati (README compreso) · allineamenti misurati via
`.tools/measure*.mjs` (Δ 0.0px su tutte le coppie). Nota ambientale: un `astro preview` orfano
su altra porta fa fallire il webServer di Playwright («Another astro preview server is already
running») — `npx astro preview stop` e ripetere, non è colpa dei test.

## 2026-12-28 — audit accessibilità (WCAG 2.1 AA + assaggi di 2.2)

**Strumenti**: axe-core 4.10.2 iniettato via Playwright come risorsa same-origin (`.tools/a11y.mjs`;
la CSP blocca gli script inline — conferma che funziona) su 7 pagine statiche + app nelle 4 fasi
con bambini-40.csv; contrasti calcolati con la formula WCAG (`.tools/a11y-manual.mjs`); verifiche
manuali: skip-link, ordine di focus, outline visibile, reflow a 320px, zoom 200%.

**Risultato iniziale**: 1 violazione axe (serious) + 3 problemi trovati a mano.

**Corretto**
- `color-contrast` sul placeholder della mappa: `--muted #768594` (3.78:1) → `--ink-secondary`
  (5.18:1). Regola scritta in `design.md`: `--muted` mai per testo piccolo.
- Bordo dei campi di modulo `#a3adb7` = 2.28:1, sotto il 3:1 di WCAG 1.4.11 (il bordo è l'unico
  indicatore del campo): → `var(--muted)` (3.78:1 su bianco, 3.47:1 su grigio pagina). Stessa
  tinta per il tratteggio di `.manual-add`. Placeholder → `--ink-secondary`.
- `tip-btn` («?») 20px → 24px: sotto il minimo di WCAG 2.2 (2.5.8 target size).
- `prefers-reduced-motion: reduce`: transizioni azzerate (c'era solo il fade dei colori dei
  bottoni, ma la guardia ora c'è e vale per il futuro).
- Marker tappe: bianco su `#cc7a00` (5° colore veicoli) = 3.31:1 < 4.5 → palette: `#995c00`
  (5.4:1). Gli altri 9 colori di `VEHICLE_COLORS` sono tutti ≥ 4.9:1 col bianco.

**Già a posto (verificato, non toccato)**
- axe: 0 violazioni su tutte le pagine/fasi dopo le correzioni (1 «incomplete» residuo = marker
  numerati sul canvas mappa, risolto col punto precedente).
- 19 coppie testo/sfondo ≥ soglia (badge, bottoni, link, th, step-btn, marker scuola).
- Skip-link primo elemento focusabile e visibile al focus; ordine di focus sensato (brand → nav →
  contenuto); outline `2px solid #0066cc` su ogni interattivo; niente `outline: none`.
- Reflow a 320px senza scroll orizzontale (home, app, docs, privacy); zoom 200% ok.
- Landmark (header/main/footer/nav con aria-label), `lang="it"`, titoli pagina unici, gerarchia
  h1→h2→h3, `role="status"/"alert"` su badge, `aria-current="page"` nella nav, `aria-expanded` +
  `aria-controls` sui tooltip, tabelle dentro `.table-scroll`, viewport senza `maximum-scale`.
- Mappa: ogni azione ha alternativa da modulo (lat/lon editabili, ricerca via) — eccezione
  documentata in `design.md` §7.

**Verifica finale**: axe 0 violazioni · contrasti 19/19 · vitest 100/100 · tsc pulito ·
Playwright 18/18 · build ok.

## 2026-12-28 — rifiniture UI dopo il restyling (footer, checkbox, «+»)

- **Footer sempre in fondo**: `body` colonna flex `min-height: 100vh` (+`100dvh`) e
  `main { flex: 1 0 auto }` (via `min-height: 60vh`): con contenuto corto (fase 1) il piè di pagina
  resta attaccato al fondo della viewport invece di galleggiare a metà.
- **«+» tolto dalla riga espandibile** «Aggiungi un indirizzo a mano»: il triangolo del `<details>`
  era già l'affordance (era `＋ ` fullwidth). I bottoni «+ Aggiungi veicolo» e «＋ Aggiungi tappa
  finta sulla mappa» restano com'erano (lì il `+` non è ridondante: non hanno il triangolo).
- **Tre checkbox su una riga** nel form manuale: «Andata» stava accanto al campo Comune; ora
  Andata/Ritorno/Carrozzina stanno in un solo `.row.manual-checks` sotto CAP/Comune.
- **Checkbox uniformi e centrate**: `input[type=checkbox] { width/height: 1rem }` esplicito — la
  label `.small` (font-size .875rem) faceva scalare il checkbox in alcuni browser (13px vs 16px).
  Token nuovo `--control-h: calc(1.5rem + .8rem + 2px)` = 38.8px, usato da `input[type=color]`,
  `select { height: var(--control-h) }` (la select nativa era 40.8px, 2px più alta degli input) e
  `.row:has(> .field) > .check { height: var(--control-h) }`: la checkbox «♿ carrozzine sul foglio»
  ora si centra sulla select (Δ centro misurato 0.0px) e le altre checkbox accanto a campi
  (Accompagnatore, Ritorno in rimessa) sono centrate allo stesso modo.
- **Verifica**: `.tools/measure-fix.mjs` (footer: `gapBelow = 0` su /app /privacy /docs; manual
  checks stesso `top` 805.2 e 16×16; Δ centro 0.0px) · axe 0 violazioni · vitest 100/100 · e2e 18/18 ·
  `tsc` pulito. `design.md` aggiornato (§4 campi/checkbox, §5 footer, regola «niente + nel summary»).

## 2026-12-28 — distanza unica tra i bottoni (`--gap-btn` 12px)

- **Perché**: i bottoni Andata/Ritorno erano separati solo da uno spazio (`{' '}` → ~4px), altre righe
  usavano `style={{ gap: 4 }}` o `gap: 10`, `.steps` 6.4px, `.map-search` 6.4px, `.progress-box` 11.2px.
- **Cosa**: token `--gap-btn: .75rem` (12px) usato da `.row`, `.steps`, `.map-search`, `.progress-box`,
  `.addr-actions` (verticale), `.pick-banner`, `.manual-checks`. Tolti tutti i `gap` inline in
  `App.tsx` (1829, 1846, 1954, 2277, 2295, 2320, 2987) e i due bottoni Andata/Ritorno ora stanno
  in un `.row` annidato (non più separati dallo spazio).
- **Verifica**: `.tools/measure-gaps.mjs` → hero 12,12,12 · steps 12,12,12,12 · avanti/svuota 12 ·
  input+Cerca 12 · addr-actions rowGap 12px · Andata/Ritorno 12 (e 12 fino alla descrizione) ·
  azioni risultati 12,12,12. vitest 100/100, tsc pulito, e2e 18/18.

## 2026-12-28 — revisione design system, voci 15–28 di da-correggere

- **15 Overflow mobile fase 4**: `.table-scroll { position: relative }` — le label `.sr-only`
  («Sposta tappa su veicolo») sono `position: absolute` e senza containing block uscivano dal
  contenitore sfondando a 375px. Verificato: `scrollWidth = clientWidth = 375` in fase 4.
- **16 Tooltip «?»**: `InfoTip` ora chiude con Esc (focus torna sul «?»), con la X o cliccando
  fuori (`pointerdown` sul document); via l'apertura al hover; pannello `role="region"` +
  `aria-label`, bottone `aria-expanded/aria-controls`, reso solo quando aperto.
- **17 Campi orario**: `input[type=time] { height: var(--control-h) }` → 38.8px come gli altri
  (erano 40.8px nativi).
- **18 Colori fuori token**: `MapView` `#1d4ed8`→`#0066cc`; marker tappa finta `#64748b`→
  `#5c6f82`; `global.css` `#b32d43`→`--danger-hover`, `#fafafa`→`--bg-subtle`.
- **19 Alert**: nuovo componente `Alert` (`info/success/warning/danger`: barra 4px a sinistra,
  icona SVG, `alert-body`, `alert-close` opzionale) al posto delle frasi nei `.badge`: errori
  (`error`, `importError`, `geoError`), conferme (`notice`, «Dati offline pronti» con titolo),
  avvisi (`stale`, «clicca sulla mappa…», banner picking). I badge restano per gli stati brevi.
- **20 Errori nei form**: manual add con `manualError {field, msg}` → `aria-invalid` +
  `aria-describedby` su `#manual-via` (con focus) o sulle checkbox andata/ritorno +
  `.field-error` con icona; file input `aria-invalid`/`aria-describedby` verso l'alert; label con
  «(obbligatorio)»/«(facoltativo)» (Via obbligatoria, Civico/Comune facoltativi, file obbligatorio).
- **21 Stepper**: `ol.steps-list` + `.step-num` (numero o ✓), stato `.done` verde per le fasi
  precedenti, attiva piena; `aria-label="Passo N di M: Titolo"` (+ «(completato)»), riga
  `.step-current` «Passo N di M · Titolo»; tolti i numeri dai titoli delle card («Carica il file»,
  «Foglio e colonne», «Controllo righe», «Aree dati e geocoding», «Scuola»). Altezze stepper 35.2px.
- **22 Footer**: aggiunto il link «Privacy» (accanto a Licenze). Dichiarazione di accessibilità:
  documentata in `design.md` §10 come passo se il Comune adotta l'app.
- **23 Modale**: `ConfirmDialog` su `<dialog>` nativo + `askConfirm()`; sostituiti i 3
  `window.confirm` (coordinate scenario, nomi completi prima di stampa/Excel, cancella dati locali).
- **24 Breadcrumb**: `nav.breadcrumb > ol` in `/docs/[...slug]` e `/dati/[regione]` (voci con «/»,
  ultima `aria-current="page"`).
- **25 Header mobile**: `.nav-toggle` (44px, hamburger SVG) + script bundlato in `Base.astro`
  (classe `has-js` per il fallback senza JS): nav in colonna sotto l'header, chiude con Esc/link;
  header da ~100px a 56px a 390px.
- **26 Icone**: `SvgIcon`/`ICONS`/`WheelchairIcon` in `App.tsx`; `ICON_SCHOOL`/`ICON_PIN`/
  `ICON_SEARCH` in `MapView.tsx` (marker DOM con SVG, niente emoji); `.icon-inline` per il
  testo; resta ♿ solo nel testo di stampa/Excel (names.ts).
- **27/28** scritti in `design.md` §10 (deroga altezza 38.8 vs 48px; colore primario = sei token
  `--primary*`, da cambiare se adotta un ente insieme a nome, dominio e dichiarazione accessibilità).

**Verifica**: `tsc` pulito · vitest 100/100 · Playwright **18/18** (aggiornati: nomi passi
`Passo N di M: …`, `confirmModal`/`acceptScenarioCoords` in `helpers.ts`, label Via/Civico/Comune
con regex, `.alert-warning` in config-map) · axe **0 violazioni** su 7 pagine + 4 fasi app ·
`.tools/check-ds.mjs`: 375px fase 4 senza overflow, time 38.8, tooltip chiude con Esc/fuori/X,
`aria-describedby` ok · screenshot di verifica in `.tools/ds-*.png`.
