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
import crypto from 'node:crypto';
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
// places: i nomi dei comuni compaiono ai zoom bassi (z10-14) come kind=locality + kind_detail=city/town/village.
// I centri abitati vengono cercati anche OLTRE il bbox (margine ~6 km): i civici sul bordo est (es. Ciano
// d'Enza, appena fuori bbox) devono trovare il proprio centro, non il primo rimasto dentro il bbox.
const PLACE_PAD = 0.06; // ~6 km
const placeBbox = [bbox[0] - PLACE_PAD, bbox[1] - PLACE_PAD, bbox[2] + PLACE_PAD, bbox[3] + PLACE_PAD];
for (let z = Math.max(header.minZoom, 10); z <= Z; z++) {
  const px0 = lon2x(placeBbox[0], z), px1 = lon2x(placeBbox[2], z);
  const py0 = lat2y(placeBbox[3], z), py1 = lat2y(placeBbox[1], z);
  for (let x = px0; x <= px1; x++) {
    for (let y = py0; y <= py1; y++) {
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
        if (lon < placeBbox[0] || lon > placeBbox[2] || lat < placeBbox[1] || lat > placeBbox[3]) continue;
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
const PLACE_PRIORITY = { city: 7, town: 6, village: 5, hamlet: 4, neighbourhood: 3, locality: 2 };
const PLACE_WEIGHT = { city: 1, town: 1.2, village: 2, hamlet: 2, locality: 2, neighbourhood: 2.5 };
// ---- confini comunali (opzionali): Overpass admin_level=8 con out geom ----
// Assegna a ogni civico il comune reale (point-in-polygon) e poi, DENTRO quel comune, il centro
// abitato più vicino. Senza confini resta l'euristica "centro più vicino" su tutti i places.
const boundariesPath = args.boundaries === undefined ? path.join(ROOT, '.tools', 'comuni.json') : args.boundaries ? path.resolve(ROOT, String(args.boundaries)) : '';
let comuni = [];

function stitchRings(ways) {
  // unisce i way (catene di [lon,lat]) in anelli chiusi, invertendoli se serve
  const left = ways.map((g) => g.slice());
  const rings = [];
  const key = (pt) => `${pt[0].toFixed(7)}|${pt[1].toFixed(7)}`;
  while (left.length) {
    let ring = left.shift();
    let guard = 0;
    while (key(ring[ring.length - 1]) !== key(ring[0]) && guard++ < 500) {
      const endKey = key(ring[ring.length - 1]);
      let found = -1;
      for (let i = 0; i < left.length; i++) {
        const w = left[i];
        if (key(w[0]) === endKey) { found = i; ring = ring.concat(w.slice(1)); break; }
        if (key(w[w.length - 1]) === endKey) { found = i; ring = ring.concat(w.slice(0, -1).reverse()); break; }
      }
      if (found < 0) break; // catena aperta: resta un anello aperto, va bene per il ray casting
      left.splice(found, 1);
    }
    if (ring.length > 2) rings.push(ring);
  }
  return rings;
}

function ringBbox(ring) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

function pointInRings(rings, lon, lat) {
  let inside = false;
  for (const ring of rings) {
    if (lon < ring.bbox[0] || lon > ring.bbox[2] || lat < ring.bbox[1] || lat > ring.bbox[3]) continue;
    const pts = ring.pts;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

if (boundariesPath && fs.existsSync(boundariesPath)) {
  const raw = JSON.parse(fs.readFileSync(boundariesPath, 'utf8'));
  for (const el of raw.elements || []) {
    const name = el.tags?.name;
    if (!name || !Array.isArray(el.members)) continue;
    const ways = el.members
      .filter((m) => m.geometry && m.geometry.length > 1)
      .map((m) => m.geometry.map((p) => [p.lon, p.lat]));
    const rings = stitchRings(ways).map((pts) => ({ pts, bbox: ringBbox(pts) }));
    if (!rings.length) continue;
    const [minLon, minLat, maxLon, maxLat] = el.bounds
      ? [el.bounds.minlon, el.bounds.minlat, el.bounds.maxlon, el.bounds.maxlat]
      : ringBbox(rings.flatMap((r) => r.pts));
    comuni.push({ name, rings, bbox: [minLon, minLat, maxLon, maxLat] });
  }
  console.log(`confini comunali: ${comuni.length} comuni da ${path.basename(boundariesPath)}`);
} else if (boundariesPath) {
  console.log(`confini comunali non trovati (${path.basename(boundariesPath)}): uso il centro abitato più vicino`);
}

function comuneOf(lon, lat) {
  for (const c of comuni) {
    if (lon < c.bbox[0] || lon > c.bbox[2] || lat < c.bbox[1] || lat > c.bbox[3]) continue;
    if (pointInRings(c.rings, lon, lat)) return c;
  }
  return null;
}

const placeByName = new Map();
for (const pl of places) {
  const pr = PLACE_PRIORITY[pl.kind] ?? -1;
  if (pr < 0) continue;
  const merged = { weight: PLACE_WEIGHT[pl.kind] ?? 4 };
  // stesso nome ma in un altro posto (es. due frazioni omonime) resta un centro distinto
  const key = `${pl.name}|${Math.round(pl.lon * 20)}|${Math.round(pl.lat * 20)}`;
  const prev = placeByName.get(key);
  if (!prev || pr > prev.pr) placeByName.set(key, { ...pl, pr, ...merged });
}
const placeList = [...placeByName.values()];
// assegna ogni place al proprio comune (se i confini ci sono) per non pescare centri di comuni vicini
if (comuni.length) {
  for (const pl of placeList) {
    const c = comuneOf(pl.lon, pl.lat);
    if (c) pl.comune = c.name;
  }
}

function nearestPlace(lon, lat, list) {
  let best = null;
  let bestScore = Infinity;
  for (const pl of list) {
    const d = Math.hypot((pl.lon - lon) * MET_LON, (pl.lat - lat) * MET_LAT);
    // i centri più importanti contano meno distanza: penalizza frazioni e località
    const score = d * (pl.weight || 3);
    if (score < bestScore) {
      bestScore = score;
      best = pl;
    }
  }
  return best;
}

function nearestCity(lon, lat) {
  const comune = comuni.length ? comuneOf(lon, lat) : null;
  if (comune) {
    const same = placeList.filter((pl) => pl.comune === comune.name);
    const best = nearestPlace(lon, lat, same.length ? same : placeList);
    if (best) return best.name;
  }
  const best = nearestPlace(lon, lat, placeList);
  return best ? best.name : '';
}

// ---- tabella places: nomi di comuni/frazioni/località con coordinate ----
// Serve al geocoder per risolvere il "comune" scritto dall'utente (spesso una frazione, es. Bazzano)
// in un punto geografico e giudicare i candidati per vicinanza invece che per uguaglianza di stringa.
function ringCentroid(pts) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [x1, y1] = pts[j], [x2, y2] = pts[i];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-12) {
    const n = pts.length || 1;
    return [pts.reduce((s, q) => s + q[0], 0) / n, pts.reduce((s, q) => s + q[1], 0) / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}
const placeRows = new Map(); // norm|lat|lon -> row
for (const pl of places) {
  const nm = norm(pl.name);
  if (!nm) continue;
  const c = comuni.length ? comuneOf(pl.lon, pl.lat) : null;
  const k = `${nm}|${pl.lon.toFixed(4)}|${pl.lat.toFixed(4)}`;
  if (!placeRows.has(k)) {
    placeRows.set(k, {
      name: pl.name,
      name_norm: nm,
      kind: pl.kind,
      comune: c ? c.name : '',
      lat: +pl.lat.toFixed(6),
      lon: +pl.lon.toFixed(6),
      is_comune: c && norm(c.name) === nm ? 1 : 0,
    });
  }
}
for (const c of comuni) {
  const nm = norm(c.name);
  const has = [...placeRows.values()].some((r) => r.name_norm === nm && (!r.comune || r.comune === c.name));
  if (has) {
    for (const r of placeRows.values()) if (r.name_norm === nm && (r.comune === c.name || !r.comune)) r.is_comune = 1;
    continue;
  }
  // comune senza un place omonimo nelle tile: punto interno al confine (centroide dell'anello più grande)
  let bestRing = null, bestArea = -1;
  for (const ring of c.rings) {
    let area = 0;
    for (let i = 0, j = ring.pts.length - 1; i < ring.pts.length; j = i++) {
      area += ring.pts[j][0] * ring.pts[i][1] - ring.pts[i][0] * ring.pts[j][1];
    }
    if (Math.abs(area) > bestArea) { bestArea = Math.abs(area); bestRing = ring.pts; }
  }
  if (!bestRing) continue;
  const [lon, lat] = ringCentroid(bestRing);
  placeRows.set(`${nm}|c|${c.name}`, {
    name: c.name,
    name_norm: nm,
    kind: 'comune',
    comune: c.name,
    lat: +lat.toFixed(6),
    lon: +lon.toFixed(6),
    is_comune: 1,
  });
}
const placeTable = [...placeRows.values()];

// ---- assembla righe ----
const rows = [];
const seen = new Set();
for (const a of addresses) {
  const streetRaw = nearestStreet(a.lon, a.lat, 40);
  const street = norm(streetRaw);
  const num = normNum(a.hn);
  if (!num) continue;
  const city = nearestCity(a.lon, a.lat);
  const comune = comuni.length ? comuneOf(a.lon, a.lat)?.name || '' : '';
  const key = `${street}|${num}|${city}|${a.lat.toFixed(5)}|${a.lon.toFixed(5)}`;
  if (seen.has(key)) continue;
  seen.add(key);
  rows.push({ street, num, cap: '', city, comune, lat: +a.lat.toFixed(7), lon: +a.lon.toFixed(7) });
}
rows.sort((a, b) => (a.street < b.street ? -1 : a.street > b.street ? 1 : a.num < b.num ? -1 : a.num > b.num ? 1 : a.city < b.city ? -1 : a.city > b.city ? 1 : a.lat - b.lat));

const withStreet = rows.filter((r) => r.street).length;
const quotaVia = rows.length ? withStreet / rows.length : 0;
const cities = new Set(rows.map((r) => r.city).filter(Boolean));
console.log(`civici ${rows.length} · con via ${withStreet} (${(quotaVia * 100).toFixed(1)}%) · località ${cities.size} · places ${placeTable.length}`);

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
  comune TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lon REAL NOT NULL
);
CREATE TABLE places (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  kind TEXT NOT NULL,
  comune TEXT NOT NULL DEFAULT '',
  is_comune INTEGER NOT NULL DEFAULT 0,
  lat REAL NOT NULL,
  lon REAL NOT NULL
);
CREATE INDEX idx_places_norm ON places(name_norm);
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
const ins = db.prepare('INSERT INTO addr (street_norm, num, cap, city, comune, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)');
const insertAll = db.transaction((list) => {
  for (const r of list) ins.run(r.street, r.num, r.cap, r.city, r.comune, r.lat, r.lon);
});
insertAll(rows);
const insPlace = db.prepare('INSERT INTO places (name, name_norm, kind, comune, is_comune, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)');
db.transaction((list) => {
  for (const p of list) insPlace.run(p.name, p.name_norm, p.kind, p.comune, p.is_comune, p.lat, p.lon);
})(placeTable);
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
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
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
  addrSha256: sha256(gzPath),
  mapSha256: sha256(path.join(outDir, mapName)),
};
const idx = manifest.regioni.findIndex((r) => r.id === id);
if (idx >= 0) manifest.regioni[idx] = entry;
else manifest.regioni.push(entry);
manifest.regioni.sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

// ---- tabella di prova: 30 indirizzi del comune campione (nomi bambini finti) ----
const cityCounts = new Map();
for (const r of rows) if (r.city) cityCounts.set(r.city, (cityCounts.get(r.city) || 0) + 1);
const rankedCities = [...cityCounts].sort((a, b) => b[1] - a[1]);
let sampleCity = args.sampleCity || rankedCities[0]?.[0] || 'Neviano degli Arduini';
if ((cityCounts.get(sampleCity) || 0) < 30) {
  // con i confini comunali il nome del comune capoluogo può avere pochi civici: si usa la località più grande
  const fallback = rankedCities.find(([c, n]) => c !== sampleCity && n >= 30)?.[0];
  if (fallback) sampleCity = fallback;
}
const PREFIX = /^(via|piazza|corso|viale|strada|largo)\s/;
// evita i civici doppi (due punti con stessa via+numero): il geocoder ne restituisce uno solo
const dupCount = new Map();
for (const r of rows) {
  const k = `${r.city}|${r.street}|${r.num}`;
  dupCount.set(k, (dupCount.get(k) || 0) + 1);
}
const uniqueAddr = (r) => dupCount.get(`${r.city}|${r.street}|${r.num}`) === 1;
const sampleRowsAll = rows.filter((r) => r.city === sampleCity && r.street && r.num && uniqueAddr(r));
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
fs.writeFileSync(path.join(outDir, `prova-30-${id}.json`), JSON.stringify({ comune: sampleCity, righe: sample }, null, 2) + '\n');

console.log(`scritto ${path.relative(ROOT, dbPath)} (${(sqliteSize / 1024 / 1024).toFixed(2)} MB, gz ${(gzSize / 1024 / 1024).toFixed(2)} MB) e ${mapName} (${(pmtilesSize / 1024 / 1024).toFixed(2)} MB)`);
console.log(`manifest: ${path.relative(ROOT, manifestPath)} · regione ${id} · build ${buildDate}`);
console.log(`tabella prova: public/data/prova-30-${id}.json (${sample.length} indirizzi di ${sampleCity})`);
