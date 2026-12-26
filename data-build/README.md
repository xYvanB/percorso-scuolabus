# data-build — dataset indirizzi e mappa offline

Due script Node (niente Python):

- `build.mjs`: da un PMTiles Protomaps + i confini comunali Overpass ricava `public/data/addr-<id>.sqlite` (+ `.gz`),
  aggiorna `public/data/regions.json`; copia il `.pmtiles` in `public/data/map-<id>.pmtiles` e genera
  `public/data/prova-30-<id>.json` (30 indirizzi della località campione, senza civici doppi, nomi bambini finti).
- `make-fixture.mjs`: crea il fixture SQLite finto per i test del geocoder.

`make-mock.mjs` (in `scripts/`) rigenera `public/data/mock-bambini.xlsx` e il modello vuoto `public/data/modello-bambini.xlsx`.

## 1. Estrarre la mappa (comando usato)

CLI di Protomaps (`pmtiles` v1.31.2 Windows x86_64 dalle release GitHub, in `.tools/`):

```bash
curl -L -o pmtiles.zip https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Windows_x86_64.zip
unzip pmtiles.zip

# Build Protomaps del 2026-12-22, Neviano degli Arduini (Parma), bbox del comune + ~500 m, zoom 0..15:
./pmtiles.exe extract https://build.protomaps.com/20261222.pmtiles neviano.pmtiles \
  --bbox=10.225,44.464,10.408,44.610 --maxzoom=15
```

Risultato: `neviano.pmtiles` 4,85 MB (z0–15, layer Protomaps basemaps v5: `roads`, `buildings`, `places`, …).
Lo zoom 0–14 serve alla vista d'insieme della mappa; il grafo stradale usa le tile z15 (+3 km di margine nel worker).

Seconda area (Traversetolo, include Castione de' Baratti):

```bash
./pmtiles.exe extract https://build.protomaps.com/20261222.pmtiles traversetolo.pmtiles \
  --bbox=10.325,44.585,10.455,44.700 --maxzoom=15
```

## 1-bis. Confini comunali (Overpass)

Serve a dare a ogni civico il **comune reale** (prima era il centro abitato più vicino, che sbagliava i civici
sui bordi: es. Piazza Matteotti a Ciano d'Enza finiva a Bazzano). Il file è `.tools/comuni.json`:

```bash
curl -s -A "percorso-scuolabus-data-build/1.0" -X POST https://overpass-api.de/api/interpreter \
  --data-urlencode 'data=[out:json][timeout:60];rel["boundary"="administrative"]["admin_level"="8"](44.40,10.15,44.70,10.50);out geom;' \
  -o .tools/comuni.json
```

Se il file manca, `build.mjs` avvisa e ricade sul centro abitato più vicino (`--boundaries` per indicarne un altro).

## 2. Costruire il dataset indirizzi

```bash
node data-build/build.mjs --id neviano --nome "Neviano degli Arduini" \
  --bbox=10.225,44.464,10.408,44.610 --pmtiles .tools/neviano.pmtiles \
  --sampleCity "Neviano degli Arduini"

node data-build/build.mjs --id traversetolo --nome "Traversetolo" \
  --bbox=10.325,44.585,10.455,44.700 --pmtiles .tools/traversetolo.pmtiles
```

Cosa fa, in ordine:

1. legge le tile **z15** del bbox; layer `buildings` con `kind=address` → punto + `addr_housenumber`;
2. layer `roads` → segmenti con `name` (o `name:it`), inseriti in una griglia ~50 m;
3. per ogni civico, la via è la strada più vicina **entro 40 m**; se non c'è, `street_norm` resta vuota
   (~19% dei civici nell'area di Neviano: tappe "da correggere a mano");
4. il comune reale viene dai **confini amministrativi OSM** (Overpass `admin_level=8`, point-in-polygon);
   la località mostrata è il `places` più vicino (z10–15, `city|town|village|hamlet|locality|neighbourhood`) **dentro lo stesso comune**, cercato anche ~6 km oltre il bbox (così Ciano d'Enza vale anche per i
   civici sul bordo est). Senza `.tools/comuni.json` ricade sul centro abitato più vicino in assoluto;
5. `cap` resta vuoto: le tile Protomaps non portano il CAP (il browser però lo usa già come controllo di
   coerenza appena un dataset lo compila: vedi `applyCap` in `src/core/geocoder.ts`);
6. `norm()` è importata da `src/core/norm.mjs`, la stessa usata dal browser;
7. scrive SQLite con schema
   `addr(id INTEGER PRIMARY KEY, street_norm, num, cap, city, comune, lat, lon)` + `places(name, name_norm, kind, comune, is_comune, lat, lon)` (comuni, frazioni e località con coordinate: il browser risolve «Bazzano» in un punto e giudica i candidati per vicinanza) + `addr_fts` FTS5
   (`content='addr'`, `content_rowid='id'`) con trigger `addr_ai/ad/au`, indici su `(street_norm,num)` e `city`,
   `ANALYZE; VACUUM;`;
8. scrive anche `addr-<id>.sqlite.gz` (gzip -9: ~0,7 MB → ~0,23 MB) e `regions.json` con
   `{ id, nome, bbox, addr, map, minzoom, maxzoom, build, civici, quotaVia, addrSha256, mapSha256 }`; `addr`
   punta al `.gz` (il browser lo decomprime con `DecompressionStream`, saltando se il server l'ha già decompresso)
   e le due impronte SHA-256 si controllano con `npm run data:verify` (o `--write` per riscriverle).

Output Neviano (2026-12-25): **4 185 civici**, 3 381 con via nota (80,8%), 157 località, tabella `places` con
1 349 righe (29 comuni), SQLite 0,70 MB (gz 0,23 MB), PMTiles 4,85 MB. Output Traversetolo: **12 127 civici**,
10 457 con via (86,2%), 129 località, `places` 875 righe, SQLite 1,71 MB (gz 0,49 MB), PMTiles 3,87 MB.
La tabella di prova è per area: `prova-30-neviano.json`, `prova-30-traversetolo.json`.

### Dataset e release

Gli asset pesanti (`.pmtiles`, `.sqlite*`) sono in `.gitignore` e pubblicati nella **release GitHub** tag `data`
(licenza dei dati: **ODbL 1.0**, © OpenStreetMap contributors; layer `landcover` © ESA WorldCover, **CC BY 4.0**;
`earth` Natural Earth pubblico dominio — non la EUPL del codice; vedi `NOTICE`):

```bash
# scaricare (checkout nuovo)
gh release download data --pattern '*.pmtiles' --pattern '*.sqlite.gz' --dir public/data

# pubblicare/aggiornare un'area
gh release upload data public/data/addr-<id>.sqlite.gz public/data/map-<id>.pmtiles --clobber
```

La release ha anche le note con aree, numeri e licenza: aggiornale con `gh release edit data --notes-file …` quando
aggiungi un'area. Nelle note devono stare OSM (ODbL) **e** ESA WorldCover (CC BY 4.0) con la stringa di
attribuzione, più Natural Earth (pubblico dominio):

```
Attribuzione obbligatoria del layer landcover (z0–7) dentro i .pmtiles:
© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021)
processed by ESA WorldCover consortium — CC BY 4.0 (https://esa-worldcover.org)
Strato earth: © Natural Earth (pubblico dominio). Dati OSM: © OpenStreetMap contributors, ODbL 1.0.
``` `regions.json` usa URL relativi (`data/addr-neviano.sqlite.gz`, `data/map-neviano.pmtiles`): a
runtime i file sono serviti dalla stessa origine dell'app (lo SW li mette in cache). In locale stanno in
`public/data/` (gitignored); su GitHub Pages li scarica dalla release `data` il workflow `pages.yml` prima
della build, quindi restano sulla stessa origine anche con la base `/percorso-scuolabus`.

## 3. Test e fixture

```bash
node data-build/make-fixture.mjs   # src/core/__tests__/fixtures/addr-test.sqlite (indirizzi finti)
npx vitest run                      # norm, geocoder, net, solver, importer, storage, export, repo
```
