# data-build — dataset indirizzi e mappa offline

Due script Node (niente Python):

- `build.mjs`: da un PMTiles Protomaps ricava `public/data/addr-<id>.sqlite` (tabella `addr` + FTS5) e
  aggiorna `public/data/regions.json`; copia il `.pmtiles` in `public/data/map-<id>.pmtiles` e genera
  `public/data/prova-30.json` (30 indirizzi del comune campione, nomi bambini finti).
- `make-fixture.mjs`: crea il fixture SQLite finto per i test del geocoder.

## 1. Estrarre la mappa (comando usato)

Serve il CLI di Protomaps (`pmtiles`, v1.31.2 Windows x86_64 scaricato dalle release GitHub in `.tools/`):

```bash
curl -L -o pmtiles.zip https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Windows_x86_64.zip
unzip pmtiles.zip

# Build Protomaps del 2026-12-22, Provincia di Biella (bbox w,s,e,n), zoom 10..15:
./pmtiles.exe extract https://build.protomaps.com/20261222.pmtiles biella.pmtiles \
  --bbox=7.82,45.45,8.32,45.82 --minzoom=10 --maxzoom=15
```

Risultato: `biella.pmtiles` ~23 MB (z10–15, layer Protomaps basemaps v5: `roads`, `buildings`, `places`, …).

## 2. Costruire il dataset indirizzi

```bash
node data-build/build.mjs --id biella --nome "Provincia di Biella" \
  --bbox=7.82,45.45,8.32,45.82 --pmtiles .tools/biella.pmtiles
```

Cosa fa, in ordine:

1. legge le tile **z15** del bbox; layer `buildings` con `kind=address` → punto + `addr_housenumber`;
2. layer `roads` → segmenti con `name` (o `name:it`), inseriti in una griglia ~50 m;
3. per ogni civico, la via è la strada più vicina **entro 40 m**; se non c'è, `street_norm` resta vuota
   (nel dataset Biella succede al ~22% dei civici: sono tappe "da correggere a mano");
4. il comune è il `places` più vicino: i nomi dei comuni compaiono ai zoom bassi come
   `kind=locality` con `kind_detail=city|town|village` (letti da z10 a z15, con priorità city > town > village);
5. `cap` resta vuoto: le tile Protomaps non portano il CAP;
6. `norm()` è importata da `src/core/norm.mjs`, la stessa usata dal browser;
7. scrive SQLite con schema:
   `addr(id INTEGER PRIMARY KEY, street_norm, num, cap, city, lat, lon)` + `addr_fts` FTS5
   (`content='addr'`, `content_rowid='id'`) con trigger `addr_ai/ad/au`, indici su `(street_norm,num)` e `city`,
   `ANALYZE; VACUUM;`;
8. scrive anche `addr-<id>.sqlite.gz` (gzip -9: 8,1 MB → 2,6 MB) e `regions.json` con `{ id, nome, bbox, addr, map, minzoom, maxzoom, build, civici, quotaVia }`;
   `addr` punta al `.gz` (il browser lo decomprime con `DecompressionStream`, saltando la decompressione se il server l'ha già fatta).

Output Biella (2026-12-22): **73 846 civici**, 57 548 con via nota (77,9%), 145 comuni, SQLite 8,13 MB (gz 2,60 MB), PMTiles 23,75 MB.

### Dataset grandi e release

Gli asset pesanti (`.pmtiles`, `.sqlite`) sono in `.gitignore` e vengono pubblicati come **asset di release**
GitHub. Il workflow di Pages li scarica in `public/data/` prima della build:

```bash
gh release download data --pattern '*.pmtiles' --pattern '*.sqlite.gz' --dir public/data
```

`regions.json` usa URL relativi (`data/addr-biella.sqlite.gz`, `data/map-biella.pmtiles`): a runtime i file sono
serviti dalla stessa origine dell'app. Nella CSP restano comunque ammesse le origini delle release, per un
eventuale manifest con URL assoluti.

## 3. Test e fixture

```bash
node data-build/make-fixture.mjs   # src/core/__tests__/fixtures/addr-test.sqlite (indirizzi finti)
npx vitest run                      # norm, geocoder (fixture + 30 reali se presenti), net, solver
```
