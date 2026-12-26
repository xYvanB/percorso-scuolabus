import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

describe('igiene del repository', () => {
  const HOST_LINK_OK = [
    'www.openstreetmap.org',
    'eupl.eu',
    'github.com',
    'esa-worldcover.org',
    'protomaps.com',
  ];

  it('nessun http(s):// in src/ tranne link di attribuzione e licenza', () => {
    const files = walk(path.join(ROOT, 'src')).filter((f) => /\.(ts|tsx|mjs|astro|css)$/.test(f));
    const offenders: string[] = [];
    for (const f of files) {
      const rel = path.relative(ROOT, f).replace(/\\/g, '/');
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (!/https?:\/\//.test(line)) return;
        const urls = line.match(/https?:\/\/[^\s"'`<>)]+/g) || [];
        const allOk = urls.length > 0 && urls.every((u) => HOST_LINK_OK.includes(new URL(u).host));
        if (allOk && /href=/.test(line)) return; // link cliccabile, non una risorsa caricata
        offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('solver e rete non usano Math.random', () => {
    for (const f of ['solver.ts', 'schedule.ts', 'net.ts', 'geocoder.ts', 'importer.ts']) {
      const src = fs.readFileSync(path.join(ROOT, 'src/core', f), 'utf8');
      expect(src, f).not.toMatch(/Math\.random/);
    }
  });

  it('dipendenze spillate a versioni esatte', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const all = { ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>;
    for (const [name, ver] of Object.entries(all)) {
      if (name === 'xlsx') {
        // SheetJS aggiornato: su npm si ferma a 0.18.5, le versioni corrette stanno sul CDN
        expect(ver, name).toMatch(/^https:\/\/cdn\.sheetjs\.com\/xlsx-\d+\.\d+\.\d+\/xlsx-\d+\.\d+\.\d+\.tgz$/);
      } else {
        expect(ver, name).toMatch(/^\d+\.\d+\.\d+$/);
      }
    }
    expect(pkg.license).toBe('EUPL-1.2');
  });

  it('struttura attesa presente', () => {
    const expected = [
      'src/pages/index.astro',
      'src/pages/app.astro',
      'src/pages/privacy.astro',
      'src/pages/dati/[regione].astro',
      'src/pages/docs/[...slug].astro',
      'src/components/App.tsx',
      'src/components/MapView.tsx',
      'src/components/PrintSheet.astro',
      'src/components/Istruzioni.astro',
      'src/core/types.ts',
      'src/core/solver.ts',
      'src/core/net.ts',
      'src/core/net.worker.ts',
      'src/core/geocoder.ts',
      'src/core/importer.ts',
      'src/core/storage.ts',
      'src/core/schedule.ts',
      'public/sw.js',
      'public/manifest.webmanifest',
      'public/favicon.svg',
      'data-build/build.mjs',
      'data-build/README.md',
      'LICENSE',
      'EUPL-1.2-IT.txt',
      'NOTICE',
      'README.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CODE_OF_CONDUCT.md',
      'src/pages/licenze.astro',
      '.github/ISSUE_TEMPLATE/bug_report.yml',
      '.github/ISSUE_TEMPLATE/feature_request.yml',
    ];
    for (const f of expected) {
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    }
  });

  it('licenza EUPL-1.2 coerente: LICENSE, EUPL-1.2-IT.txt e pagina /licenze', () => {
    const en = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
    // LICENSE deve restare il testo puro: GitHub riconosce la licenza solo se non ci sono aggiunte
    expect(en.startsWith('EUROPEAN UNION PUBLIC LICENCE v. 1.2')).toBe(true);
    expect(en).toContain('EUPL © the European Union 2007, 2016');
    expect(en.trimEnd().endsWith('require the production of a new EUPL version.')).toBe(true);
    const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
    expect(notice).toContain('Licensed under the EUPL');
    expect(notice).toContain('Copyright (C) 2026 Yvan (xYvanB)');
    const it = fs.readFileSync(path.join(ROOT, 'EUPL-1.2-IT.txt'), 'utf8');
    expect(it).toContain("LICENZA PUBBLICA DELL'UNIONE EUROPEA v. 1.2");
    // la copia servita dal sito deve restare identica a EUPL-1.2-IT.txt
    expect(fs.readFileSync(path.join(ROOT, 'public/licenses/EUPL-1.2-IT.txt'), 'utf8')).toBe(it);
  });

  it('testi completi delle licenze di terzi in public/licenses/', () => {
    const attesi = [
      'OFL-1.1-NotoSans.txt',
      'CC-BY-4.0.txt',
      'ODbL-1.0.txt',
      'BSD-3-Clause-MapLibre-GL-JS.txt',
      'BSD-3-Clause-PMTiles.txt',
      'BSD-3-Clause-pbf.txt',
      'BSD-3-Clause-vector-tile.txt',
      'BSD-3-Clause-Protomaps-basemaps.txt',
      'MIT-sql.js-fts5.txt',
      'MIT-React.txt',
      'MIT-Astro.txt',
      'MIT-Vite-Rolldown.txt',
      'Apache-2.0-SheetJS-xlsx.txt',
      // dipendenze indirette di MapLibre GL JS (16) e PMTiles (fflate)
      'ISC-mapbox-point-geometry.txt',
      'ISC-maplibre-geojson-vt.txt',
      'ISC-maplibre-gl-style-spec.txt',
      'ISC-earcut.txt',
      'ISC-kdbush.txt',
      'ISC-potpack.txt',
      'ISC-quickselect.txt',
      'ISC-tinyqueue.txt',
      'MIT-maplibre-vt-pbf.txt',
      'MIT-bidi-js.txt',
      'MIT-gl-matrix.txt',
      'MIT-murmurhash-js.txt',
      'MIT-zustand.txt',
      'MIT-fflate.txt',
      'BSD-2-Clause-mapbox-tiny-sdf.txt',
      'BSD-2-Clause-mapbox-unitbezier.txt',
      'MIT-OR-Apache-2.0-maplibre-mlt.txt',
    ];
    const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
    const pagina = fs.readFileSync(path.join(ROOT, 'src/pages/licenze.astro'), 'utf8');
    for (const f of attesi) {
      const p = path.join(ROOT, 'public/licenses', f);
      expect(fs.existsSync(p), f).toBe(true);
      expect(fs.statSync(p).size, f).toBeGreaterThan(400); // i testi ISC sono ~730 byte
      expect(notice, f).toContain(f); // NOTICE rimanda al testo
    }
    for (const f of attesi) expect(pagina, f).toContain(f); // la pagina /licenze linka ogni testo
  });

  it('i 17 pacchetti indiretti sono davvero in node_modules con quelle licenze', () => {
    const attesi: Array<[string, RegExp]> = [
      ['@mapbox/point-geometry', /^ISC$/],
      ['@maplibre/geojson-vt', /^ISC$/],
      ['@maplibre/maplibre-gl-style-spec', /^ISC$/],
      ['earcut', /^ISC$/],
      ['kdbush', /^ISC$/],
      ['potpack', /^ISC$/],
      ['quickselect', /^ISC$/],
      ['tinyqueue', /^ISC$/],
      ['@maplibre/vt-pbf', /^MIT$/],
      ['bidi-js', /^MIT$/],
      ['gl-matrix', /^MIT$/],
      ['murmurhash-js', /^MIT$/],
      ['zustand', /^MIT$/],
      ['fflate', /^MIT$/],
      ['@mapbox/tiny-sdf', /^BSD-2-Clause$/],
      ['@mapbox/unitbezier', /^BSD-2-Clause$/],
      ['@maplibre/mlt', /^\(MIT OR Apache-2\.0\)$/],
    ];
    for (const [name, lic] of attesi) {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8'),
      ) as { license?: string };
      expect(pkg.license, name).toMatch(lic);
    }
  });

  it('sorgente linkato (EUPL art. 5) e attribuzione ESA WorldCover dove serve', () => {
    const repo = 'github.com/xYvanB/percorso-scuolabus'; // senza schema: il test sugli URL qui sopra
    const base = fs.readFileSync(path.join(ROOT, 'src/layouts/Base.astro'), 'utf8');
    const lic = fs.readFileSync(path.join(ROOT, 'src/pages/licenze.astro'), 'utf8');
    const dati = fs.readFileSync(path.join(ROOT, 'src/pages/dati/[regione].astro'), 'utf8');
    expect(base).toContain(repo); // piè di pagina, tutte le pagine
    expect(lic).toContain(repo);
    expect(dati).toContain(repo);
    const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
    for (const src of [notice, lic, dati]) {
      expect(src).toContain('ESA WorldCover');
      expect(src).toContain('CC BY 4.0');
    }
    expect(notice).toContain('CC-BY-4.0.txt');
    expect(lic).toContain('CC-BY-4.0.txt');
    expect(notice).toContain('Natural Earth');
  });

  it('attribuzione OSM su stampa ed Excel con la licenza, non solo il copyright', () => {
    const print = fs.readFileSync(path.join(ROOT, 'src/components/PrintSheet.tsx'), 'utf8');
    const exp = fs.readFileSync(path.join(ROOT, 'src/core/export.ts'), 'utf8');
    for (const src of [print, exp]) {
      expect(src).toContain('© OpenStreetMap contributors · ODbL 1.0 · openstreetmap.org/copyright');
    }
  });
});
