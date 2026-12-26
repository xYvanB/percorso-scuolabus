#!/usr/bin/env node
// Crea il fixture SQLite con indirizzi FINTI per i test del geocoder (stesso schema del dataset reale).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { norm, normNum } from '../src/core/norm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'src/core/__tests__/fixtures/addr-test.sqlite');
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) fs.unlinkSync(out);

const db = new Database(out);
db.exec(`
CREATE TABLE addr (id INTEGER PRIMARY KEY, street_norm TEXT NOT NULL, num TEXT NOT NULL, cap TEXT NOT NULL, city TEXT NOT NULL, comune TEXT NOT NULL DEFAULT '', lat REAL NOT NULL, lon REAL NOT NULL);
CREATE TABLE places (id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_norm TEXT NOT NULL, kind TEXT NOT NULL, comune TEXT NOT NULL DEFAULT '', is_comune INTEGER NOT NULL DEFAULT 0, lat REAL NOT NULL, lon REAL NOT NULL);
CREATE INDEX idx_places_norm ON places(name_norm);
CREATE VIRTUAL TABLE addr_fts USING fts5(street_norm, content='addr', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER addr_ai AFTER INSERT ON addr BEGIN INSERT INTO addr_fts(rowid, street_norm) VALUES (new.id, new.street_norm); END;
CREATE TRIGGER addr_ad AFTER DELETE ON addr BEGIN INSERT INTO addr_fts(addr_fts, rowid, street_norm) VALUES ('delete', old.id, old.street_norm); END;
`);
const rows = [];
const add = (street, num, city, lat, lon, cap = '00000') => rows.push({ street: norm(street), num: normNum(num), cap, city, comune: city, lat, lon });

// comune finto "Borgo Prova"
let lat = 45.5;
for (let i = 1; i <= 12; i++) add('Via Prova', i === 2 ? '12/A' : i === 5 ? '12 bis' : String(i), 'Borgo Prova', lat + i * 0.001, 7.9 + i * 0.001, '00011');
add('Via Prova', '12/14A', 'Borgo Prova', 45.522, 7.922, '00011');
add('Via Prova', '12-14', 'Borgo Prova', 45.523, 7.923, '00011');
add('Piazza della Vittoria', '1', 'Borgo Prova', 45.510, 7.910, '00011');
add('Corso Italia', '10', 'Borgo Prova', 45.511, 7.911, '00011');
add('Corso Italia', '10A', 'Borgo Prova', 45.5115, 7.9115, '00011');
add('Strada del Molino', '5', 'Borgo Prova', 45.512, 7.912, '00011');
add('Frazione San Giovanni', '8', 'Borgo Prova', 45.530, 7.930, '00011');
add('Via Galileo Galilei', '1', 'Borgo Prova', 45.513, 7.913, '00011');
add('Via Galileo Galilei', '11', 'Borgo Prova', 45.5135, 7.9135, '00011');
// stessa via in un altro comune finto
for (let i = 1; i <= 6; i++) add('Via Prova', String(i), 'Valle Finta', 45.6 + i * 0.001, 8.1 + i * 0.001, '00022');
add('Via Roma', '1', 'Borgo Prova', 45.514, 7.914, '00011');
add('Via Roma', '2', 'Borgo Prova', 45.5145, 7.9145, '00011');
add('Via Roma', '1', 'Valle Finta', 45.610, 8.110, '00022');
add('Via Roma', '15', 'Valle Finta', 45.615, 8.115, '00022');
add('Via Roma', '15', 'Valle Finta', 45.616, 8.116, '00022'); // doppione in altro punto
add('Viale della Rimembranza', '3', 'Borgo Prova', 45.515, 7.915, '00011');
add('Largo Cavour', '2', 'Borgo Prova', 45.516, 7.916, '00011');
add('Località Belvedere', '4', 'Borgo Prova', 45.540, 7.940, '00011');
// civici senza via (da correggere a mano) come nel dataset reale
add('', '7', 'Borgo Prova', 45.550, 7.950, '00011');
add('', '7', 'Borgo Prova', 45.551, 7.951, '00011');

const ins = db.prepare('INSERT INTO addr (street_norm, num, cap, city, comune, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)');
db.transaction((list) => { for (const r of list) ins.run(r.street, r.num, r.cap, r.city, r.comune, r.lat, r.lon); })(rows);
const places = [
  ['Borgo Prova', 'borgo prova', 'village', 'Borgo Prova', 1, 45.512, 7.912],
  ['Valle Finta', 'valle finta', 'village', 'Valle Finta', 1, 45.605, 8.105],
  ['Frazione San Giovanni', 'frazione san giovanni', 'hamlet', 'Borgo Prova', 0, 45.53, 7.93],
  ['Località Belvedere', 'localita belvedere', 'locality', 'Borgo Prova', 0, 45.54, 7.94],
];
const insPlace = db.prepare('INSERT INTO places (name, name_norm, kind, comune, is_comune, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)');
for (const pl of places) insPlace.run(...pl);
db.exec('ANALYZE; VACUUM;');
db.close();
const size = fs.statSync(out).size;
console.log(`fixture: ${rows.length} righe · ${(size / 1024).toFixed(1)} KB → ${path.relative(ROOT, out)}`);
