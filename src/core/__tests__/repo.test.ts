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
  const HOST_LINK_OK = ['www.openstreetmap.org', 'eupl.eu'];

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
    expect(notice).toContain('Copyright (C) 2026 Yvan');
    const it = fs.readFileSync(path.join(ROOT, 'EUPL-1.2-IT.txt'), 'utf8');
    expect(it).toContain("LICENZA PUBBLICA DELL'UNIONE EUROPEA v. 1.2");
    // la copia servita dal sito deve restare identica a EUPL-1.2-IT.txt
    expect(fs.readFileSync(path.join(ROOT, 'public/licenses/EUPL-1.2-IT.txt'), 'utf8')).toBe(it);
  });

  it('testi completi delle licenze di terzi in public/licenses/', () => {
    const attesi = [
      'OFL-1.1-NotoSans.txt',
      'ODbL-1.0.txt',
      'BSD-3-Clause-MapLibre-GL-JS.txt',
      'BSD-3-Clause-PMTiles.txt',
      'BSD-3-Clause-pbf.txt',
      'BSD-3-Clause-vector-tile.txt',
      'BSD-3-Clause-Protomaps-basemaps.txt',
      'MIT-sql.js-fts5.txt',
      'MIT-React.txt',
      'Apache-2.0-SheetJS-xlsx.txt',
    ];
    const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
    const pagina = fs.readFileSync(path.join(ROOT, 'src/pages/licenze.astro'), 'utf8');
    for (const f of attesi) {
      const p = path.join(ROOT, 'public/licenses', f);
      expect(fs.existsSync(p), f).toBe(true);
      expect(fs.statSync(p).size, f).toBeGreaterThan(1000);
      expect(notice, f).toContain(f); // NOTICE rimanda al testo
    }
    for (const f of attesi) expect(pagina, f).toContain(f); // la pagina /licenze linka ogni testo
  });
});
