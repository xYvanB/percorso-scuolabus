#!/usr/bin/env node
// Costruisce public/data/addr-<id>.sqlite + aggiorna regions.json partendo da un PMTiles Protomaps.
// Uso:
//   node data-build/build.mjs --id biella --nome "Provincia di Biella" --bbox=7.82,45.45,8.32,45.82 \
//        --pmtiles .tools/biella-z10.pmtiles
// Vedi data-build/README.md per il comando pmtiles extract usato per ottenere il .pmtiles.
//
// Strategia:
//  - z15: buildings kind=address → punto + addr_housenumber; places → nome comune più vicino;
//  - z15: roads → segmenti con nome; la via di un civico è la strada più vicina entro 40 m (Protomaps non
//    porta il nome strada nelle feature address); se non c'è, street_norm resta vuota ("da correggere").
//  - CAP: non presente nelle tile → stringa vuota (documentato in README).
//  - norm() è importata da src/core/norm.mjs: identica al browser.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { PMTiles, FileSource } from 'pmtiles';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { norm, normNum } from '../src/core/norm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k.includes('=')) {
      const [kk, ...vv] = k.split('=');
      out[kk] = vv.join('=');
    } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out[k] = argv[++i];
    } else out[k] = true;
  }
  return out;
}

const args = parseArgs(process.argv);
const id = args.id || 'neviano';
const nome = args.nome || 'Neviano degli Arduini';
const bbox = String(args.bbox || '10.225,44.464,10.408,44.610').split(',').map(Number);
if (bbox.length !== 4 || bbox.some((n) => !Number.isFinite(n))) throw new Error('bbox non valida');
const pmtilesPath = path.resolve(ROOT, args.pmtiles || '.tools/neviano.pmtiles');
const outDir = path.resolve(ROOT, args.out || 'public/data');
const buildDate = args.date || new Date().toISOString().slice(0, 10);
fs.mkdirSync(outDir, { recursive: true });

const Z = 15;
const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
const tilePoint = (z, x, y, px, py, extent) => {
  const n = 2 ** z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
  return [lon, lat];
};

const p = new PMTiles(new FileSource(new Blob([fs.readFileSync(pmtilesPath)])));
const header = await p.getHeader();
if (header.maxZoom < Z) throw new Error(`Il pmtiles ha maxZoom ${header.maxZoom}: serve z${Z}`);
console.log(`pmtiles ${path.basename(pmtilesPath)} · z${header.minZoom}-${header.maxZoom} · bbox ${bbox.join(',')}`);

const x0 = lon2x(bbox[0], Z), x1 = lon2x(bbox[2], Z);
const y0 = lat2y(bbox[3], Z), y1 = lat2y(bbox[1], Z);
const total = (x1 - x0 + 1) * (y1 - y0 + 1);
console.log(`tile z${Z}: ${total}`);

// ---- raccolta da tile ----
const addresses = []; // { hn, lon, lat }
const places = []; // { name, kind, lon, lat }
const segs = { aLon: [], aLat: [], bLon: [], bLat: [], name: [] };
const placeKindCount = new Map();
const placeSeen = new Set();
let tilesRead = 0;
const t0 = Date.now();

for (let x = x0; x <= x1; x++) {
  for (let y = y0; y <= y1; y++) {
    const tile = await p.getZxy(Z, x, y);
    tilesRead++;
    if (tilesRead % 200 === 0) console.log(`  tile ${tilesRead}/${total} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    if (!tile) continue;
    const vt = new VectorTile(new PbfReader(tile.data));
    const extent = vt.layers.roads?.extent || vt.layers.buildings?.extent || 4096;

    const bLayer = vt.layers.buildings;
    if (bLayer) {
      for (let i = 0; i < bLayer.length; i++) {
        const f = bLayer.feature(i);
        if (f.properties.kind !== 'address') continue;
        const hn = String(f.properties.addr_housenumber ?? '').trim();
        if (!hn) continue;
        const geom = f.loadGeometry();
        if (!geom.length || !geom[0].length) continue;
        const [lon, lat] = tilePoint(Z, x, y, geom[0][0].x, geom[0][0].y, bLayer.extent || extent);
        if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) continue;
        addresses.push({ hn, lon, lat });
      }
    }

    const rLayer = vt.layers.roads;
    if (rLayer) {
      for (let i = 0; i < rLayer.length; i++) {
        const f = rLayer.feature(i);
        const kind = String(f.properties.kind || '');
        if (kind === 'path' || kind === 'other') continue;
        const name = String(f.properties['name:it'] || f.properties.name || '').trim();
        if (!name) continue;
        const lines = f.loadGeometry();
        for (const line of lines) {
          for (let k = 0; k + 1 < line.length; k++) {
            const [aLon, aLat] = tilePoint(Z, x, y, line[k].x, line[k].y, rLayer.extent || extent);
            const [bLon, bLat] = tilePoint(Z, x, y, line[k + 1].x, line[k + 1].y, rLayer.extent || extent);
            if (aLon === bLon && aLat === bLat) continue;
            segs.aLon.push(aLon); segs.aLat.push(aLat); segs.bLon.push(bLon); segs.bLat.push(bLat); segs.name.push(name);
          }
        }
      }
    }
  }
}
// places: i nomi dei comuni compaiono ai zoom bassi (z10-14) come kind=locality + kind_detail=city/town/village
for (let z = Math.max(header.minZoom, 10); z <= Z; z++) {
  const px0 = lon2x(bbox[0], z), px1 = lon2x(bbox[2], z);
  const py0 = lat2y(bbox[3], z), py1 = lat2y(bbox[1], z);
  for (let x = px0; x <= px1; x++) {
    for (let y = py0; y <= py1; y++) {
      if (z === Z && x >= x0 && x <= x1 && y >= y0 && y <= y1) { /* già letti sopra? no: li rileggiamo solo per places, cache pmtiles */ }
      const tile = await p.getZxy(z, x, y);
      if (!tile) continue;
      const vt = new VectorTile(new PbfReader(tile.data));
      const pLayer = vt.layers.places;
      if (!pLayer) continue;
      for (let i = 0; i < pLayer.length; i++) {
        const f = pLayer.feature(i);
        const kind = String(f.properties.kind || '');
        const detail = String(f.properties.kind_detail || kind);
        placeKindCount.set(detail, (placeKindCount.get(detail) || 0) + 1);
        const name = String(f.properties['name:it'] || f.properties.name || '').trim();
        if (!name) continue;
        const geom = f.loadGeometry();
        if (!geom.length || !geom[0].length) continue;
        const [lon, lat] = tilePoint(z, x, y, geom[0][0].x, geom[0][0].y, pLayer.extent || 4096);
        if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) continue;
        const key = `${name}|${Math.round(lon * 100)}|${Math.round(lat * 100)}`;
        if (placeSeen.has(key)) continue;
        placeSeen.add(key);
        places.push({ name, kind: detail, lon, lat });
      }
    }
  }
}
console.log(`letti ${tilesRead} tile in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${addresses.length} civici, ${segs.name.length} segmenti strada, ${places.length} places`);
console.log('places kinds:', Object.fromEntries([...placeKindCount].sort((a, b) => b[1] - a[1])));

// ---- griglia segmenti (~50 m) per strada più vicina ----
const MET_LAT = 110574;
const latRef = (bbox[1] + bbox[3]) / 2;
const MET_LON = 111320 * Math.cos((latRef * Math.PI) / 180);
const CELL_LAT = 50 / MET_LAT;
const CELL_LON = 50 / MET_LON;
const segGrid = new Map();
const cellKey = (cx, cy) => `${cx}:${cy}`;
for (let i = 0; i < segs.name.length; i++) {
  const minLon = Math.min(segs.aLon[i], segs.bLon[i]);
  const maxLon = Math.max(segs.aLon[i], segs.bLon[i]);
  const minLat = Math.min(segs.aLat[i], segs.bLat[i]);
  const maxLat = Math.max(segs.aLat[i], segs.bLat[i]);
  const cx0 = Math.floor((minLon - bbox[0]) / CELL_LON), cx1 = Math.floor((maxLon - bbox[0]) / CELL_LON);
  const cy0 = Math.floor((minLat - bbox[1]) / CELL_LAT), cy1 = Math.floor((maxLat - bbox[1]) / CELL_LAT);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cy = cy0; cy <= cy1; cy++) {
      const k = cellKey(cx, cy);
      let arr = segGrid.get(k);
      if (!arr) segGrid.set(k, (arr = []));
      arr.push(i);
    }
  }
}

function nearestStreet(lon, lat, maxM = 40) {
  const cx = Math.floor((lon - bbox[0]) / CELL_LON);
  const cy = Math.floor((lat - bbox[1]) / CELL_LAT);
  let best = Infinity;
  let bestName = '';
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const arr = segGrid.get(cellKey(cx + dx, cy + dy));
      if (!arr) continue;
      for (const i of arr) {
        const ax = (segs.aLon[i] - lon) * MET_LON, ay = (segs.aLat[i] - lat) * MET_LAT;
        const bx = (segs.bLon[i] - lon) * MET_LON, by = (segs.bLat[i] - lat) * MET_LAT;
        const vx = bx - ax, vy = by - ay;
        const len2 = vx * vx + vy * vy;
        let t = len2 > 0 ? -(ax * vx + ay * vy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = ax + t * vx, py = ay + t * vy;
        const d = Math.hypot(px, py);
        if (d < best) {
          best = d;
          bestName = segs.name[i];
        }
      }
    }
  }
  return best <= maxM ? bestName : '';
}

// ---- comuni più vicini (places) ----
// Preferenza ai centri abitati (city/town/village), poi locality/hamlet/neighbourhood.
const PLACE_PRIORITY = { city: 6, town: 5, village: 4 };
const PLACE_WEIGHT = { city: 1, town: 1.2, village: 2 };
const placeByName = new Map();
for (const pl of places) {
  const pr = PLACE_PRIORITY[pl.kind] ?? -1;
  if (pr < 0) continue;
  const merged = { weight: PLACE_WEIGHT[pl.kind] ?? 4 };
  const prev = placeByName.get(pl.name);
  if (!prev || pr > prev.pr) placeByName.set(pl.name, { ...pl, pr, ...merged });
}
const placeList = [...placeByName.values()];
const placeGrid = new Map();
const PCELL = 2000; // metri, griglia grossolana per il comune più vicino
const PCELL_LAT = PCELL / MET_LAT;
const PCELL_LON = PCELL / MET_LON;
for (let i = 0; i < placeList.length; i++) {
  const pl = placeList[i];
  const cx = Math.floor((pl.lon - bbox[0]) / PCELL_LON), cy = Math.floor((pl.lat - bbox[1]) / PCELL_LAT);
  const k = cellKey(cx, cy);
  let arr = placeGrid.get(k);
  if (!arr) placeGrid.set(k, (arr = []));
  arr.push(i);
}

function nearestCity(lon, lat) {
  const cx = Math.floor((lon - bbox[0]) / PCELL_LON), cy = Math.floor((lat - bbox[1]) / PCELL_LAT);
  let best = null;
  let bestScore = Infinity;
  for (let r = 0; r <= 10; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (r > 0 && Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const arr = placeGrid.get(cellKey(cx + dx, cy + dy));
        if (!arr) continue;
        for (const i of arr) {
          const pl = placeList[i];
          const d = Math.hypot((pl.lon - lon) * MET_LON, (pl.lat - lat) * MET_LAT);
          // i centri più importanti contano meno distanza: penalizza frazioni e località
          const score = d * (pl.weight || 3);
          if (score < bestScore) {
            bestScore = score;
            best = pl;
          }
        }
      }
    }
    if (best && r >= 1) break;
  }
  return best ? best.name : '';
}

// ---- assembla righe ----
const rows = [];
const seen = new Set();
for (const a of addresses) {
  const streetRaw = nearestStreet(a.lon, a.lat, 40);
  const street = norm(streetRaw);
  const num = normNum(a.hn);
  if (!num) continue;
  const city = nearestCity(a.lon, a.lat);
  const key = `${street}|${num}|${city}|${a.lat.toFixed(5)}|${a.lon.toFixed(5)}`;
  if (seen.has(key)) continue;
  seen.add(key);
  rows.push({ street, num, cap: '', city, lat: +a.lat.toFixed(7), lon: +a.lon.toFixed(7) });
}
rows.sort((a, b) => (a.street < b.street ? -1 : a.street > b.street ? 1 : a.num < b.num ? -1 : a.num > b.num ? 1 : a.city < b.city ? -1 : a.city > b.city ? 1 : a.lat - b.lat));

const withStreet = rows.filter((r) => r.street).length;
const quotaVia = rows.length ? withStreet / rows.length : 0;
const cities = new Set(rows.map((r) => r.city).filter(Boolean));
console.log(`civici ${rows.length} · con via ${withStreet} (${(quotaVia * 100).toFixed(1)}%) · comuni ${cities.size}`);

// ---- SQLite ----
const dbPath = path.join(outDir, `addr-${id}.sqlite`);
if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
const db = new Database(dbPath);
db.pragma('journal_mode = OFF');
db.pragma('synchronous = OFF');
db.exec(`
CREATE TABLE addr (
  id INTEGER PRIMARY KEY,
  street_norm TEXT NOT NULL,
  num TEXT NOT NULL,
  cap TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL
);
CREATE VIRTUAL TABLE addr_fts USING fts5(
  street_norm,
  content='addr',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER addr_ai AFTER INSERT ON addr BEGIN
  INSERT INTO addr_fts(rowid, street_norm) VALUES (new.id, new.street_norm);
END;
CREATE TRIGGER addr_ad AFTER DELETE ON addr BEGIN
  INSERT INTO addr_fts(addr_fts, rowid, street_norm) VALUES ('delete', old.id, old.street_norm);
END;
CREATE TRIGGER addr_au AFTER UPDATE ON addr BEGIN
  INSERT INTO addr_fts(addr_fts, rowid, street_norm) VALUES ('delete', old.id, old.street_norm);
  INSERT INTO addr_fts(rowid, street_norm) VALUES (new.id, new.street_norm);
END;
`);
const ins = db.prepare('INSERT INTO addr (street_norm, num, cap, city, lat, lon) VALUES (?, ?, ?, ?, ?, ?)');
const insertAll = db.transaction((list) => {
  for (const r of list) ins.run(r.street, r.num, r.cap, r.city, r.lat, r.lon);
});
insertAll(rows);
db.exec(`CREATE INDEX idx_addr_street_num ON addr(street_norm, num);
CREATE INDEX idx_addr_city ON addr(city);
INSERT INTO addr_fts(addr_fts) VALUES('integrity-check');
ANALYZE;
VACUUM;`);
db.close();
const sqliteSize = fs.statSync(dbPath).size;
// copia compressa per il browser (8,5 MB → ~2,6 MB)
const gzPath = `${dbPath}.gz`;
fs.writeFileSync(gzPath, zlib.gzipSync(fs.readFileSync(dbPath), { level: 9 }));
const gzSize = fs.statSync(gzPath).size;
const pmtilesSize = fs.statSync(pmtilesPath).size;

// copia la mappa in public/data
const mapName = `map-${id}.pmtiles`;
fs.copyFileSync(pmtilesPath, path.join(outDir, mapName));

// ---- manifest ----
const manifestPath = path.join(outDir, 'regions.json');
let manifest = { regioni: [] };
if (fs.existsSync(manifestPath)) {
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!Array.isArray(manifest.regioni)) manifest.regioni = [];
  } catch {
    manifest = { regioni: [] };
  }
}
const entry = {
  id,
  nome,
  bbox,
  addr: `data/addr-${id}.sqlite.gz`,
  map: `data/${mapName}`,
  minzoom: header.minZoom,
  maxzoom: header.maxZoom,
  build: buildDate,
  civici: rows.length,
  quotaVia: +quotaVia.toFixed(4),
};
const idx = manifest.regioni.findIndex((r) => r.id === id);
if (idx >= 0) manifest.regioni[idx] = entry;
else manifest.regioni.push(entry);
manifest.regioni.sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

// ---- tabella di prova: 30 indirizzi del comune campione (nomi bambini finti) ----
const cityCounts = new Map();
for (const r of rows) if (r.city) cityCounts.set(r.city, (cityCounts.get(r.city) || 0) + 1);
const sampleCity = args.sampleCity || [...cityCounts].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Neviano degli Arduini';
const PREFIX = /^(via|piazza|corso|viale|strada|largo)\s/;
const sampleRowsAll = rows.filter((r) => r.city === sampleCity && r.street && r.num);
const sampleRows = sampleRowsAll.filter((r) => PREFIX.test(r.street));
const samplePool = sampleRows.length >= 15 ? sampleRows : sampleRowsAll;
const byStreet = new Map();
for (const r of samplePool) {
  if (!byStreet.has(r.street)) byStreet.set(r.street, []);
  byStreet.get(r.street).push(r);
}
const streets = [...byStreet.keys()].sort();
const picked = [];
for (let i = 0; i < streets.length && picked.length < 30; i++) {
  const list = byStreet.get(streets[i]);
  picked.push(list[Math.floor(list.length / 2)]);
}
for (let i = 0; picked.length < 30 && i < sampleRows.length; i++) {
  const r = sampleRows[(i * 37) % sampleRows.length];
  if (!picked.includes(r)) picked.push(r);
}
const sample = picked.slice(0, 30).map((r, i) => ({
  nome: `Bambino ${String(i + 1).padStart(2, '0')}`,
  via: r.street.replace(/\b\w/g, (c) => c.toUpperCase()),
  civico: r.num,
  comune: sampleCity,
  // coordinate attese: servono solo al playground/test
  atteso: { lat: r.lat, lon: r.lon },
}));
fs.writeFileSync(path.join(outDir, 'prova-30.json'), JSON.stringify({ comune: sampleCity, righe: sample }, null, 2) + '\n');

console.log(`scritto ${path.relative(ROOT, dbPath)} (${(sqliteSize / 1024 / 1024).toFixed(2)} MB, gz ${(gzSize / 1024 / 1024).toFixed(2)} MB) e ${mapName} (${(pmtilesSize / 1024 / 1024).toFixed(2)} MB)`);
console.log(`manifest: ${path.relative(ROOT, manifestPath)} · regione ${id} · build ${buildDate}`);
console.log(`tabella prova: public/data/prova-30.json (${sample.length} indirizzi di ${sampleCity})`);
