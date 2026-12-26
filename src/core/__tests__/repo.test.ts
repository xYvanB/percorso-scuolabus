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
  it('nessun http(s):// in src/ tranne CSP/manifest e link di attribuzione OSM', () => {
    const files = walk(path.join(ROOT, 'src')).filter((f) => /\.(ts|tsx|mjs|astro|css)$/.test(f));
    const offenders: string[] = [];
    for (const f of files) {
      const rel = path.relative(ROOT, f).replace(/\\/g, '/');
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (!/https?:\/\//.test(line)) return;
        if (rel === 'src/core/csp.mjs') return; // origini dataset ammesse in connect-src
        if (line.includes('https://www.openstreetmap.org/copyright')) return; // link di attribuzione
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
    expect(pkg.license).toBe('MIT');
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
      'NOTICE',
      'README.md',
    ];
    for (const f of expected) {
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    }
  });
});
