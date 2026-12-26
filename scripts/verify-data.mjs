#!/usr/bin/env node
// Verifica (o scrive con --write) gli SHA-256 dei dataset in public/data/regions.json.
// Uso: node scripts/verify-data.mjs            → controlla i file locali e esce con errore se non combaciano
//      node scripts/verify-data.mjs --write    → ricalcola e scrive le impronte nel manifest
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(ROOT, 'public', 'data', 'regions.json');
const write = process.argv.includes('--write');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

let ok = 0;
let bad = 0;
for (const r of manifest.regioni || []) {
  for (const [field, hashField] of [
    ['addr', 'addrSha256'],
    ['map', 'mapSha256'],
  ]) {
    const rel = r[field];
    const file = path.join(ROOT, 'public', rel);
    if (!fs.existsSync(file)) {
      console.log(`- ${r.id} ${rel}: file assente (scaricalo dalla release)`);
      continue;
    }
    const hash = sha256(file);
    if (write) {
      r[hashField] = hash;
      ok++;
      continue;
    }
    if (!r[hashField]) {
      console.log(`? ${r.id} ${rel}: impronta mancante nel manifest (esegui --write)`);
      bad++;
    } else if (r[hashField] !== hash) {
      console.log(`✗ ${r.id} ${rel}: SHA-256 diverso dal manifest`);
      bad++;
    } else {
      console.log(`✓ ${r.id} ${rel}`);
      ok++;
    }
  }
}
if (write) {
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Impronte aggiornate: ${ok} file.`);
} else {
  console.log(`${ok} file verificati, ${bad} problemi.`);
  if (bad) process.exit(1);
}
