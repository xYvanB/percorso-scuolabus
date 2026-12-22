# data-build — dataset indirizzi e mappa offline

Due script Node (niente Python):

- `build.mjs`: da un PMTiles Protomaps ricava `public/data/addr-<id>.sqlite` (+ `.gz`), aggiorna
  `public/data/regions.json`; copia il `.pmtiles` in `public/data/map-<id>.pmtiles` e genera
  `public/data/prova-30.json` (30 indirizzi della località campione, nomi bambini finti).
- `make-fixture.mjs`: crea il fixture SQLite finto per i test del geocoder.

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

## 2. Costruire il dataset indirizzi

```bash
node data-build/build.mjs --id neviano --nome "Neviano degli Arduini" \
  --bbox=10.225,44.464,10.408,44.610 --pmtiles .tools/neviano.pmtiles \
  --sampleCity "Neviano degli Arduini"
```

Cosa fa, in ordine:

1. legge le tile **z15** del bbox; layer `buildings` con `kind=address` → punto + `addr_housenumber`;
2. layer `roads` → segmenti con `name` (o `name:it`), inseriti in una griglia ~50 m;
3. per ogni civico, la via è la strada più vicina **entro 40 m**; se non c'è, `street_norm` resta vuota
   (~19% dei civici nell'area di Neviano: tappe "da correggere a mano");
4. il comune/località è il `places` più vicino: i nomi compaiono ai zoom bassi come `kind=locality` con
   `kind_detail=city|town|village` (letti da z10 a z15, priorità city > town > village);
5. `cap` resta vuoto: le tile Protomaps non portano il CAP;
6. `norm()` è importata da `src/core/norm.mjs`, la stessa usata dal browser;
7. scrive SQLite con schema
   `addr(id INTEGER PRIMARY KEY, street_norm, num, cap, city, lat, lon)` + `addr_fts` FTS5
   (`content='addr'`, `content_rowid='id'`) con trigger `addr_ai/ad/au`, indici su `(street_norm,num)` e `city`,
   `ANALYZE; VACUUM;`;
8. scrive anche `addr-<id>.sqlite.gz` (gzip -9: 0,51 MB → 0,16 MB) e `regions.json` con
   `{ id, nome, bbox, addr, map, minzoom, maxzoom, build, civici, quotaVia }`; `addr` punta al `.gz`
   (il browser lo decomprime con `DecompressionStream`, saltando se il server l'ha già decompresso).

Output Neviano (2026-12-22): **4 185 civici**, 3 381 con via nota (80,8%), 17 località dell'intorno,
SQLite 0,51 MB (gz 0,16 MB), PMTiles 4,85 MB.

### Dataset e release

Gli asset pesanti (`.pmtiles`, `.sqlite*`) sono in `.gitignore` e pubblicati nella **release GitHub** tag `data`:

```bash
gh release download data --pattern '*.pmtiles' --pattern '*.sqlite.gz' --dir public/data
```

`regions.json` usa URL relativi (`data/addr-neviano.sqlite.gz`, `data/map-neviano.pmtiles`): a runtime i file sono
serviti dalla stessa origine dell'app (lo SW li mette in cache). Niente GitHub Pages.

## 3. Test e fixture

```bash
node data-build/make-fixture.mjs   # src/core/__tests__/fixtures/addr-test.sqlite (indirizzi finti)
npx vitest run                      # norm, geocoder, net, solver, importer, storage, export, repo
```
