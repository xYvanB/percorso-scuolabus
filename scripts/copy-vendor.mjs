// Copia il worker di MapLibre nella stessa origine (serve a setWorkerUrl: nel bundle non c'è il file worker).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs');
const dst = path.join(root, 'public/maplibre-gl-worker.mjs');
fs.copyFileSync(src, dst);
console.log('copiato', path.relative(root, dst));
