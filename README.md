# Percorso Scuolabus

**Sito**: https://xyvanb.github.io/percorso-scuolabus — **sorgente**: https://github.com/xYvanB/percorso-scuolabus

Ottimizzatore di percorsi scuolabus **100% nel browser**: carichi Excel/CSV con gli indirizzi dei bambini,
geocodifichi con i civici OpenStreetMap locali, calcoli andata e ritorno su più scuolabus e stampi il
foglio di marcia per l'autista.

Stack: **Astro** statico + una sola isola **React** (`client:only="react"`), **MapLibre GL JS + PMTiles** per la
mappa offline, **sql.js-fts5** (SQLite WASM + FTS5; il pacchetto `sql.js` standard non include FTS5) per l'indice indirizzi, **SheetJS** per Excel, **print CSS**
per il PDF. Zero backend, zero Python, zero upload.

![Fase Percorsi: due scuolabus sulla mappa di Neviano degli Arduini, 40 bambini, 0 non serviti](assets/screenshot.png)

_Demo con `public/data/bambini-40.csv`: 40 bambini, 2 scuolabus, 0 non serviti._

## Avvio

```bash
git clone https://github.com/xYvanB/percorso-scuolabus
cd percorso-scuolabus
npm ci               # dipendenze esatte del lockfile (serve Node 22+)
npm run dev          # http://localhost:4321
npm run build        # dist/ statico
npm run preview      # serve dist/
npm test             # vitest (unit + fixture)
npm run test:e2e     # Playwright (avvia build+preview da solo)
npm run data:build   # rigenera i dataset (vedi data-build/README.md)
npm run data:verify  # controlla gli SHA-256 dei dataset contro regions.json
```

I dataset pesanti (`public/data/*.sqlite*`, `*.pmtiles`) non sono committati: in locale servono per mappa e
geocoder. Si scaricano dalla release `data`:

```bash
gh release download data --pattern '*.sqlite.gz' --pattern '*.pmtiles' --dir public/data
```

Senza `gh`: gli stessi quattro file sono allegati alla pagina delle release su GitHub. I test del geocoder sul
dataset reale (3 di 93) vogliono anche l'indice decompresso: `gunzip -k public/data/addr-neviano.sqlite.gz`
(senza, quegli `skipIf` restano saltati e gli altri 90 passano).

Senza dataset l'app parte e segnala l'errore; i test unitari usano fixture committati e restano verdi.

## Come si usa

1. **Importa**: `.xlsx/.xls/.csv` (UTF-8, `,` o `;`). Mappatura colonne automatica e modificabile, preset salvabili,
   anteprima 20 righe, errori riga per riga in italiano. Via e civico possono stare nella stessa cella
   (`12/A`, `12 bis`, `12-14`, `12/14A`). Se il file non ha intestazioni, la prima riga resta un dato e le colonne
   si chiamano `Colonna 1`, `Colonna 2`, … (i preset non salvano nomi/indirizzi).
2. **Indirizzi**: scegli una o più **aree dati** (checkbox: gli indici si sommano e la mappa mostra le aree insieme), il
   geocoder locale propone il match con confidenza (`≥0.85` trovato, `0.55–0.85` da confermare, `<0.55` non trovato).
   La lista scorre dentro la sua scheda e la **mappa resta sempre a vista** (sticky a destra su desktop).
   Ogni indirizzo ha **Modifica** con due strade chiare: «Cerca indirizzo» (correggi il testo e cerca nell'indice;
   il CAP, se presente nel file, viene usato come controllo di coerenza) e «Segna sulla mappa» (segnaposto da
   cliccare o trascinare — avvicinandolo a un bordo la mappa scorre da sola —, con **Annulla/Esc**); «Ripristina»
   torna al match automatico di quel solo indirizzo, anche
   quando è già «trovato 1.00». Sopra la mappa «Cerca sulla mappa» sposta solo la vista (o assegna il risultato se
   stai segnando un punto). Puoi **aggiungere indirizzi a mano** (nome facoltativo, andata/ritorno, carrozzina)
   senza toccare il file Excel.
3. **Scuola e mezzi**: stessa impaginazione della fase 2 — moduli a sinistra (scuola, scuolabus: posti, wc,
   accompagnatore −1 posto, rimessa, andata/ritorno, colore; tappe finte; orari: ingresso, prima salita, finestra
   partenza, uscita; `service`, `servicePerKid`, `coef`, `maxRide`, obiettivo km/tempo, budget ricerca) e **mappa
   sticky a destra**: «Scuola sulla mappa», «Rimessa sulla mappa» e «Aggiungi tappa finta sulla mappa» attivano il
   segnaposto con la mappa già a vista (su schermi stretti la portano in vista scorrendo). Il **?** accanto a
   «Orari, vincoli e obiettivo» spiega ogni campo. Puoi aggiungere **tappe finte** (punti tecnici senza bambini,
   cliccati sulla mappa) per forzare strade percorribili.
4. **Percorsi**: calcolo in Web Worker con barra di avanzamento e **Annulla**. Tabelle per veicolo e per tappa,
   mappa con percorsi colorati e tappe numerate, riquadro non serviti con motivo. L'etichetta di ogni tappa usa la
   via/civico/comune trovati o confermati nel geocoder (e così finisce in foglio di marcia ed Excel). Correzione
   manuale: sposta tappa su altro veicolo / blocca e ricalcola (dalla matrice già calcolata).
5. **Export**: foglio di marcia A4 per autista (una pagina per mezzo/direzione, mappa statica, attribuzione OSM),
   Excel (un foglio per veicolo/direzione + riepilogo + non serviti), scenario JSON riapribile.

File scaricabili dalla fase Importa: `public/data/modello-bambini.xlsx` (bocca vuota con **solo le colonne che
servono** + 2 righe di esempio e foglio Note), `public/data/mock-bambini.xlsx` (Excel «sporco», 2 fogli: 16
bambini validi, 3 righe da sistemare, 1 refuso da confermare, 1 indirizzo inesistente, 1 carrozzina, ritorni
diversi, via+civico in una cella) e `public/data/bambini-40.csv` (40 indirizzi unici); `/playground/` ha 30
indirizzi campione. Mock e modello si rigenerano con `node scripts/make-mock.mjs`.

## Struttura

```
src/pages/{index,app,privacy,playground,licenze}.astro · docs/[...slug].astro · dati/[regione].astro
src/components/{App.tsx,MapView.tsx,basemapStyle.ts,PrintSheet.tsx,PrintSheet.astro,Istruzioni.astro,Playground.tsx}
src/core/{types,solver,schedule,net,net.worker,geocoder,importer,storage,export,format,regions,norm.mjs}.ts
src/core/__tests__/*.test.ts                (vitest)
public/{sw.js,warm.js,register-sw.js,manifest.webmanifest,favicon.svg,icon-192.png,icon-512.png,maplibre-gl-worker.mjs}
public/licenses/*.txt                       (testi completi delle licenze di terzi, serviti in /licenses/)
public/data/{regions.json,prova-30-<id>.json,bambini-40.csv,mock-bambini.xlsx,modello-bambini.xlsx}   (dataset grandi: release, gitignored)
scripts/{copy-vendor.mjs,make-mock.mjs,verify-data.mjs} · data-build/{build.mjs,make-fixture.mjs,README.md}
.github/{workflows/ci.yml,dependabot.yml,ISSUE_TEMPLATE/,pull_request_template.md}
tests/e2e/*.spec.ts · playwright.config.ts · vitest.config.ts · assets/screenshot.png
LICENSE · EUPL-1.2-IT.txt · NOTICE · README.md · CONTRIBUTING.md · SECURITY.md · CODE_OF_CONDUCT.md · NOTES.md
```

## Come funziona (in breve)

- **Mappa leggibile**: etichette di vie e luoghi (Noto Sans Regular/Italic in `public/fonts/`, nessun CDN); i percorsi sono
  polilinee stradali ricostruite dal grafo (Dijkstra con predecessori) per andata e ritorno, non linee rette.
  Con più aree selezionate la mappa somma i PMTiles (`mapUrls`), il worker unisce le tile z15 e il geocoder
  interroga tutti gli indici (`MultiGeocoder`).
  In picking (indirizzo/scuola/rimessa) la mappa va a zoom 13 e il segnaposto è trascinabile (ai bordi la mappa
  scorre da sola); il clic imposta il punto. Stile in `src/components/basemapStyle.ts`: i layer **fill** prendono
  solo poligoni (`['==', ['geometry-type'], 'Polygon']`), perché MapLibre 6 triangola anche le LineString dello
  stesso source-layer; fiumi/torrenti/canali (`kind` river/canal/stream/drain/ditch) hanno il loro layer `water-line`.
  **Ricerca sulla mappa** (step 2 e 3): via/civico → suggerimenti («indirizzo» o «via» con centroide per comune),
  clic centra a zoom 15 con lente; se stai correggendo un indirizzo/scuola/rimessa il risultato viene usato subito.
- **Grafo stradale** (`net.ts` + `net.worker.ts`): legge le tile PMTiles z15 del bbox tappe+3 km (layer `roads`),
  velocità per `kind` (highway 85, major 60, medium 45, minor 30, service 22 km/h), sensi unici, grafo CSR in typed
  arrays, snap su griglia ~110 m (raggio 350 m), Dijkstra con heap binario → matrice distanze/tempi × `coef`.
  I tagli delle strade ai bordi delle tile vengono cuciti (fusione nodi 0,75 m + planarizzazione).
- **Solver** (`solver.ts`): una scuola/un orario per direzione. Partenza tutta in ritardo
  `s = min(sHi, arriveBy − D)`; `onboard` scalare per giro; inserimento regret-2 → fase 1 svuota il giro più corto
  → fase 2 relocate+swap con budget ms; obiettivo `(veicoli, km|tempo)`; deterministico (nessun random).
  Non serviti sempre motivati: capacità / orario / tempo a bordo / da correggere.
- **Geocoder** (`geocoder.ts`): match esatto via+civico → FTS5 bm25 → rerank Dice sui bigrammi → fallback fuzzy;
  `norm()` condivisa con `data-build/build.mjs` (`src/core/norm.mjs`).
- **PWA pronta alla prima visita**: `sw.js` precache shell (script, glifi delle mappe, worker MapLibre) +
  `/_astro/*` cache-first + `data/*` SWR; `public/warm.js` (caricato da tutte le pagine in produzione) legge
  `regions.json` e chiede al SW di mettere in cache **tutti** i dataset (`.sqlite.gz` + `.pmtiles` interi, il
  `.pmtiles` poi servito a Range dal buffer), mentre l'app prepara indice indirizzi e moduli a richiesta (Excel,
  export, mappa). In `/app` un badge dice «Preparo i dati per l’offline… n/m» → «Dati offline pronti». Se
  `regions.json` cambia (dataset rigenerati) il SW svuota da solo la cache dati vecchia (`scuolabus-vN-stamp`).

### Qualità

- Percorsi: **euristica deterministica** (non "ottimale"). Confronto con forza bruta su **6, 7 e 8 tappe**:
  stesso numero di veicoli e costo entro il 2%; determinismo verificato su 16 tappe con `maxRide`; 200 tappe con
  6 veicoli risolte in ~2 s.
- Geocoding: **30/30** indirizzi campione di Neviano trovati entro 80 m dalla posizione OSM; fixture finto con casi
  limite (abbreviazioni, refusi, civico sbagliato, omonimi tra comuni, via senza civico).
- E2E: CSV di 40 bambini → 40/40 geocodificati → 2 bus, 0 non serviti, 4 fogli di marcia in PDF A4.

## Privacy e CSP

- Nessun backend/account/analytics/font o CDN esterni; uniche richieste: GET stessa origine (app, mappa, dataset).
- CSP in `<meta>` generata da Astro (`security.csp`): `default-src 'self'; img-src 'self' data: blob:; style-src
  'self' 'sha256-…'; style-src-attr 'unsafe-inline'; worker-src 'self'; connect-src 'self'; base-uri 'none';
  object-src 'none'; form-action 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-…'` (gli hash sono degli
  script/stili inline delle isole; `wasm-unsafe-eval` serve a sql.js; `'unsafe-inline'` resta solo sugli attributi
  `style=""` di React). `public/_headers` aggiunge `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff`,
  `Referrer-Policy: no-referrer`, `Permissions-Policy` e HSTS per gli hosting che lo leggono.
- `localStorage`: `scuolabus.config` (area, veicoli, scuola, parametri, mappatura), `scuolabus.mappings` (preset:
  solo intestazioni riconosciute, le altre «Colonna N»), `scuolabus.geocache`
  (`{v:2, exp, e:{via normalizzata|civico|comune → [lat,lon]}}`, solo correzioni scelte/confermate, scade il 1º
  settembre), `scuolabus.remember` (`0` = non ricordare nulla). **Nessun nome bambino** in cache; i nomi stanno
  solo in memoria e nello scenario JSON che scarichi tu (volendo cifrato con password: AES-GCM + PBKDF2).
  «Cancella tutti i dati locali» (fase Importa, con conferma) svuota tutte le chiave `scuolabus.*`.
- Import: max 5 MB, primi 5000 righe/200 colonne; prima riga non riconosciuta → l'app chiede se sono titoli.
  Stampa/Excel: nomi completi, iniziali o solo conteggio, ♿ a parte, avviso «dati di minori» con i nomi completi.
- CI GitHub Actions (`.github/workflows/ci.yml`): `npm ci`, `tsc`, `vitest`, `npm audit --omit=dev`; Dependabot
  settimanale per npm (xlsx escluso: arriva dal CDN SheetJS, si aggiorna a mano).
- `/privacy` riassume tutto in 10 righe.

## Dati e licenze

- Build Protomaps (`2026-12-22`), `pmtiles extract` z0–15 sul bbox di Neviano degli Arduini
  (`10.225,44.464,10.408,44.610`, 4,85 MB) e di Traversetolo (`10.325,44.585,10.455,44.700`, 4,1 MB): comando e
  pipeline in `data-build/README.md`. I civici sono **4 185** per Neviano (80,8% con via) e **12 127** per
  Traversetolo (86,2%). Il comune di ogni civico viene dai **confini amministrativi OSM** (Overpass admin_level=8,
  point-in-polygon; `.tools/comuni.json`) e poi la località è il centro abitato più vicino *dentro lo stesso comune*.
- Il CAP non è nelle tile Protomaps → campo vuoto; ~19% dei civici di Neviano non ha strada con nome entro 40 m →
  via vuota (da correggere a mano).
- Dati © OpenStreetMap contributors (ODbL 1.0) · schema/tile © Protomaps (BSD-3-Clause) · layer `landcover`
  © ESA WorldCover (CC BY 4.0) · `earth` © Natural Earth (pubblico dominio) — vedi `NOTICE`.
- **Cosa significa per chi ripubblica**: gli indici `addr-*.sqlite.gz` e le mappe `map-*.pmtiles` (quelli della
  release `data`) sono opere derivate da OSM → **ODbL 1.0**: attribuzione «© OpenStreetMap contributors» e
  share-alike sui database derivati. Il codice dell'app è EUPL-1.2, i due piani non si confondono.

## Aggiungere un comune

Niente codice da toccare: le aree si leggono da `public/data/regions.json`. Servono ~10 minuti e Node 22.

1. Bbox del comune (comune + ~500 m) e tile z0–15:
   `pmtiles extract https://build.protomaps.com/20261222.pmtiles mio.pmtiles --bbox=w,s,e,n --maxzoom=15`
   (CLI `pmtiles` da https://github.com/protomaps/go-pmtiles/releases).
2. Confini comunali OSM (una volta per zona, ~1 min): Overpass `admin_level=8` → `.tools/comuni.json`,
   comando pronto in `data-build/README.md`. Senza quel file il comune del civico è il centro abitato più vicino.
3. `node data-build/build.mjs --id mio --nome "Nome Comune" --bbox=w,s,e,n --pmtiles mio.pmtiles`
   → scrive `public/data/addr-mio.sqlite(.gz)`, copia `map-mio.pmtiles`, aggiorna `regions.json` (con gli SHA-256)
   e genera `public/data/prova-30-mio.json` per il playground.
4. `npm run data:verify`, poi i due file pesanti nella release `data`:
   `gh release upload data public/data/addr-mio.sqlite.gz public/data/map-mio.pmtiles` (con `--clobber` se li rifai).
5. `npm run build` e in app l'area nuova compare in fase Indirizzi; la pagina `/dati/mio/` nasce da sola.

Dettagli di tile/confini/numeri attesi: `data-build/README.md`.

## Contribuire

- `CONTRIBUTING.md`: come lanciare test e build, cosa serve sapere su solver/geocoder/dati, quanto supporto c'è.
- `SECURITY.md`: come segnalare una vulnerabilità in privato (GitHub Private Vulnerability Reporting).
- `CODE_OF_CONDUCT.md`: poche righe (critica il codice, niente dati veri, niente spam).
- Issue e PR hanno un template che ricorda: **mai file veri** nei thread, si usa `public/data/mock-bambini.xlsx`.

## Pubblicazione

Repo pubblico https://github.com/xYvanB/percorso-scuolabus · release `data` con i dataset · sito online
**https://xyvanb.github.io/percorso-scuolabus** (GitHub Pages, project page quindi con base `/percorso-scuolabus`).
`npm run build` produce `dist/` statico, servibile da qualunque hosting (anche con `BASE_PATH=/sottocartello`
e `SITE_URL=…`); i dataset vanno in `public/data/` prima della build (stessa origine → SW/offline ok).

Alla pubblicazione pensa `.github/workflows/pages.yml` a ogni push su `main`:
`npm ci` → `gh release download data --pattern '*.pmtiles' --pattern '*.sqlite.gz'` in `public/data/` →
`data:verify` (se la release non combacia con `regions.json` la build si ferma) → `tsc --noEmit` → `npm test` →
`npm run build` con `BASE_PATH=/percorso-scuolabus`, `SITE_URL=https://xyvanb.github.io/percorso-scuolabus` →
artefatto `dist/` → `actions/deploy-pages`. Una volta sola: Settings → Pages → Source = **GitHub Actions**
(serve il repo pubblico: su repo privato Pages non è gratis).

Cosa cambia con Pages:

- l'artefatto viene servito così com'è (niente Jekyll): `_astro/` con l'underscore funziona, `.nojekyll` non serve.
  Non passare a «Deploy from branch»: lì Jekyll ignorerebbe `_astro/`.
- Pages non legge `public/_headers`: resta la CSP in `<meta>` (più gli hash di Astro), ma `frame-ancestors 'none'`
  e `X-Frame-Options` in `<meta>` li ignora il browser. Per averli serve Netlify/Cloudflare Pages o un proxy.
- `*.sqlite.gz` viene servito com'è (nessun `Content-Encoding: gzip`): `geocoder.ts` controlla i byte magici e
  decomprime con `DecompressionStream`, quindi va bene; le Range dei `.pmtiles` le gestisce Fastly.
- limiti Pages: sito ≤ 1 GB (qui ~17 MB), ~100 GB/mese di banda morbidi; il primo giro scarica ~11 MB di
  dataset, poi li tiene il SW.
- `cleanUrls`/404: le pagine sono cartelle con `index.html`, quindi `/docs/calcolo/` va da sé; senza `404.html`
  un URL sbagliato mostra la 404 generica di GitHub.
- `localStorage` è per-origine, non per-cartella: le chiavi sono già tutte `scuolabus.*` (nessuna collisione con
  gli altri progetti su `xyvanb.github.io`). Per lo stesso motivo, chi pubblica con dati veri e vuole isolamento
  totale preferisce un dominio dedicato.

In `dist/` finiscono anche `/licenze/` e `/licenses/*.txt` (i testi completi).

## Limiti noti

- Il CAP dei civici è vuoto (non presente nelle tile); il comune è quello dei confini amministrativi OSM e la
  località mostrata è il centro abitato/frazione più vicino dentro quel comune (es. Ciano d'Enza per i civici
  sull'est, non più Bazzano).
- Le aree disponibili sono Neviano degli Arduini e Traversetolo: per un'altra zona servono `pmtiles extract` +
  `data-build/build.mjs` e i file pubblicati come asset di release (vedi «Aggiungere un comune»).
- ~19% dei civici OSM dell'area non ha una via con nome entro 40 m: va corretto a mano.
- La geometria segue il grafo stradale ma lo snap è al **nodo** più vicino entro 350 m (i brevi raccordi
  segnaposto→nodo sono dritti); niente svolte/indicazioni, solo la linea sulla strada. Sotto z12 le tile Protomaps
  non hanno i nomi delle strade: la mappa usa tile z12 in overzoom così le etichette ci sono anche nella vista d'insieme.
- Modello a una scuola/un orario per direzione, senza finestre orarie per tappa né attesa in rimessa; andata e
  ritorno sono ottimizzati in due solve separate (il numero di veicoli è per direzione, i flag disponibilità sono
  per veicolo).
- La ricerca locale ha un budget in ms: su istanze grandi l'esito può variare con la velocità della macchina
  (sulle istanze dei test il budget non viene mai toccato, quindi è deterministico).
- Dopo un reload restano configurazione e cache indirizzi (senza nomi), ma non le tappe/i bambini: i nomi si
  riaverano caricando lo scenario JSON o reimportando il file. Lo scenario JSON viene validato (tipi, intervalli,
  coordinate entro l'area, tetti a bambini/tappe/veicoli, 5 MB) e chiede conferma prima di scrivere le coordinate
  in cache (nuove o diverse); la chiave si ricalcola sempre dall'indirizzo, mai dal file.
- I nomi dei bambini non sono cifrati: chi usa lo stesso browser li vede (sono i suoi).
- Il foglio di marcia in PDF usa la stampa del browser (`window.print()`), non una libreria PDF.
- Il worker MapLibre va copiato in `public/` da `scripts/copy-vendor.mjs` (`npm run build`/`dev` lo fanno);
  aggiornando `maplibre-gl` va rieseguito.
- Le tappe finte sono visitate in entrambe le direzioni e non hanno orario/finestra proprio: servono solo a forzare
  un passaggio. Il calcolo resta a una scuola/un orario per direzione.
- Niente test di accessibilità automatici con axe: verifica Lighthouse + controlli manuali (label, focus, contrasto).

## Licenza

- **Codice**: **EUPL-1.2** — `LICENSE` (testo ufficiale in inglese) e `EUPL-1.2-IT.txt` (versione ufficiale in
  italiano), © 2026 Yvan (xYvanB). Copyleft: chi modifica e distribuisce lo fa con la stessa licenza; nell'Appendice EUPL
  ci sono le licenze compatibili (GPL/AGPL/MPL/LGPL/EPL/CC BY-SA) per le opere combinate.
- **Dati e mappa** (release `data`): **ODbL 1.0** (© OpenStreetMap contributors) + schema Protomaps BSD-3-Clause +
  layer `landcover` © ESA WorldCover **CC BY 4.0** (`CC-BY-4.0.txt`; il nostro stile non lo disegna, ma sta nel
  `.pmtiles`) + `earth` Natural Earth (pubblico dominio).
- **Librerie e caratteri**: BSD-3-Clause (MapLibre, PMTiles, pbf, vector-tile), MIT (sql.js, React, Astro runtime
  isole, Vite/Rolldown), Apache-2.0 (SheetJS), SIL OFL 1.1 (Noto Sans); più le 17 dipendenze indirette di MapLibre
  e PMTiles (ISC/MIT/BSD-2/MIT-Apache: elenco in `NOTICE`).

Elenco con le versioni: `NOTICE`. Testi completi in `public/licenses/`, pubblicati dal sito in `/licenze/`
(con il link al sorgente su GitHub richiesto dall'art. 5 EUPL, anche nel piè di pagina).
I commit fino al 22/12/2026 erano sotto MIT: dalla versione del 26/12 il codice è EUPL-1.2 (resta MIT chi prende quei commit).
Contributi: si accettano sotto EUPL-1.2 (inbound = outbound, nessun CLA) — vedi `CONTRIBUTING.md`.
