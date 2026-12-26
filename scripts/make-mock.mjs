#!/usr/bin/env node
// Genera public/data/mock-bambini.xlsx: file di prova "sporco" per esercitare import, mappatura,
// validazione e geocoding (trovati, dubbio, non trovato, via+civico in una cella, ritorno diverso, wc).
// Usa indirizzi reali del dataset locale (Neviano) + nomi finti; righe con errori voluti.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import * as XLSX from 'xlsx';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = new Database(path.join(ROOT, 'public/data/addr-neviano.sqlite'), { readonly: true });
const PREFIX = /^(via|piazza|corso|viale|strada|largo) /;
const all = db.prepare("SELECT street_norm, num, city FROM addr WHERE street_norm <> '' AND num <> '' ORDER BY city, street_norm, num").all();
const uniq = [...new Map(all.filter((r) => PREFIX.test(r.street_norm)).map((r) => [`${r.street_norm}|${r.num}|${r.city}`, r])).values()];
const byCity = new Map();
for (const r of uniq) byCity.set(r.city, [...(byCity.get(r.city) || []), r]);
const tit = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const pick = (city, i) => byCity.get(city)[i % byCity.get(city).length];

const cities = [...byCity.entries()]
  .filter(([, list]) => list.length >= 4)
  .sort((a, b) => b[1].length - a[1].length)
  .slice(0, 4)
  .map(([c]) => c);
const picks = [];
for (let i = 0; i < 14; i++) picks.push(pick(cities[i % cities.length], Math.floor(i / cities.length)));
const refusoCity = tit(cities[1] || cities[0]);

const header = ['Bambino', 'Indirizzo andata', 'Civico', 'CAP', 'Comune', 'Usa andata', 'Usa ritorno', 'Indirizzo ritorno', 'Civico ritorno', 'Carrozzina'];
const rows = [header];
const nomi = ['Giulia Rossi', 'Marco Bianchi', 'Sara Verdi', 'Luca Neri', 'Anna Gialli', 'Paolo Blu', 'Elena Viola', 'Davide Marroni', 'Chiara Rosa', 'Simone Grigi', 'Marta Azzurri', 'Andrea Arancio', 'Ilaria Celeste', 'Tommaso Beige'];

picks.forEach((a, i) => {
  const nome = nomi[i];
  let via = tit(a.street_norm);
  let civico = a.num;
  let viaR = '';
  let civR = '';
  let usaR = 'sì';
  let wc = 'no';
  if (i === 2) {
    // via e civico nella stessa cella
    via = `${tit(a.street_norm)} ${a.num}`;
    civico = '';
  }
  if (i === 4) wc = 'sì';
  if (i === 6) usaR = 'no';
  if (i === 8 || i === 11) {
    const alt = (byCity.get(a.city) || []).find((x) => x.street_norm !== a.street_norm && x.num !== a.num && (!rows.some((r) => r[1] === tit(x.street_norm) && r[2] === x.num)));
    if (alt) {
      viaR = tit(alt.street_norm);
      civR = alt.num;
    }
  }
  rows.push([nome, via, civico, '', tit(a.city), 'sì', usaR, viaR, civR, wc]);
});

// righe "sporche" apposta
rows.push(['Paola Refuso', 'Piazza Mat', '14', '', refusoCity, 'sì', 'sì', '', '', 'no']); // refuso → dubbio
rows.push(['Nino Inesistente', 'Via Zzzqqq Inesistente', '99', '', tit(cities[0]), 'sì', 'sì', '', '', 'no']); // non trovato
rows.push(['', tit(picks[0].street_norm), picks[0].num, '', tit(picks[0].city), 'sì', 'sì', '', '', 'no']); // nome mancante
rows.push(['Senza Via', '', '', '', tit(cities[0]), 'sì', 'sì', '', '', 'no']); // via mancante
rows.push(['Doppio No', tit(picks[1].street_norm), picks[1].num, '', tit(picks[1].city), 'no', 'no', '', '', 'no']); // né andata né ritorno
rows.push(['', '', '', '', '', '', '', '', '', '']); // riga vuota: va ignorata

const wb = XLSX.utils.book_new();
const ws = XLSX.utils.aoa_to_sheet(rows);
ws['!cols'] = [{ wch: 18 }, { wch: 32 }, { wch: 8 }, { wch: 7 }, { wch: 22 }, { wch: 10 }, { wch: 10 }, { wch: 32 }, { wch: 12 }, { wch: 11 }];
XLSX.utils.book_append_sheet(wb, ws, 'Bambini');
const wsNote = XLSX.utils.aoa_to_sheet([
  ['File di prova per Percorso Scuolabus'],
  ['Foglio "Bambini": 18 righe valide/da correggere + 1 vuota; 1 carrozzina, 1 senza ritorno, 2 con via di ritorno diversa,'],
  ['1 via+civico nella stessa cella, 1 refuso (dubbio da confermare), 1 indirizzo inesistente, 3 righe con errori.'],
]);
XLSX.utils.book_append_sheet(wb, wsNote, 'Note');
const out = path.join(ROOT, 'public/data/mock-bambini.xlsx');
fs.writeFileSync(out, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
console.log(`scritto ${path.relative(ROOT, out)} · ${rows.length - 1} righe dati (${rows[rows.length - 1].filter(Boolean).length === 0 ? 'ultima vuota' : ''})`);

// ---- modello/bocca da compilare: solo le colonne utili, due righe di esempio ----
const modelWb = XLSX.utils.book_new();
const modelHeader = [
  'Nome bambino',
  'Via (andata)',
  'Civico (andata)',
  'CAP',
  'Comune',
  'Usa andata',
  'Usa ritorno',
  'Via ritorno',
  'Civico ritorno',
  'CAP ritorno',
  'Comune ritorno',
  'Carrozzina',
];
const modelRows = [
  modelHeader,
  ['Mario Rossi', 'Via Roma', '12', '43024', 'Neviano degli Arduini', 'sì', 'sì', '', '', '', '', 'no'],
  ['Lucia Bianchi', 'Piazza Matteotti', '14', '43024', 'Neviano degli Arduini', 'sì', 'no', 'Via Roma', '3', '43024', 'Neviano degli Arduini', 'sì'],
];
const wsModel = XLSX.utils.aoa_to_sheet(modelRows);
wsModel['!cols'] = [
  { wch: 18 },
  { wch: 30 },
  { wch: 8 },
  { wch: 7 },
  { wch: 22 },
  { wch: 10 },
  { wch: 10 },
  { wch: 30 },
  { wch: 12 },
  { wch: 10 },
  { wch: 22 },
  { wch: 11 },
];
XLSX.utils.book_append_sheet(modelWb, wsModel, 'Bambini');
const wsModelNote = XLSX.utils.aoa_to_sheet([
  ['Modello da compilare — Percorso Scuolabus'],
  ['Una riga per bambino.', ''],
  ['Obbligatori', 'Nome bambino, Via (andata), Comune'],
  ['Facoltativi', 'CAP, Usa andata, Usa ritorno (vuoto = sì), Via/Civico/CAP/Comune ritorno (vuoto = uguali all’andata), Carrozzina (sì/no)'],
  ['Via e civico insieme', 'Puoi scrivere «Via Roma 12/A» anche nella sola colonna Via, lasciando vuoto Civico'],
  ['Poi', 'Salva il file e caricalo nella fase 1 · Importa: la mappatura delle colonne viene riconosciuta da sola.'],
]);
wsModelNote['!cols'] = [{ wch: 22 }, { wch: 110 }];
XLSX.utils.book_append_sheet(modelWb, wsModelNote, 'Note');
const modelOut = path.join(ROOT, 'public/data/modello-bambini.xlsx');
fs.writeFileSync(modelOut, XLSX.write(modelWb, { type: 'buffer', bookType: 'xlsx' }));
console.log(`scritto ${path.relative(ROOT, modelOut)}`);
