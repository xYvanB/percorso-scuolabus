import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, decodeRoadsTile, matrix, computePaths, snap, onewayDir, loadGraphFromFile, type RoadSeg } from '../net';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('buildGraph / snap / matrix (grafo sintetico)', () => {
  // linea di 3 nodi lungo un meridiano: A(8,45.5) - B(8,45.51) - C(8,45.52), ~1.1 km per tratto
  const segs: RoadSeg[] = [
    { a: [8, 45.5], b: [8, 45.51], kind: 'minor_road' }, // 30 km/h
    { a: [8, 45.51], b: [8, 45.52], kind: 'highway' }, // 85 km/h
  ];
  it('costruisce il CSR e rispetta i sensi unici', () => {
    const g = buildGraph(segs, 45.51, 8);
    expect(g.n).toBe(3);
    expect(g.to.length).toBe(4); // due strade bidirezionali
    const one = buildGraph([{ ...segs[0], oneway: 'yes' }], 45.5, 8);
    expect(one.to.length).toBe(1);
    const rev = buildGraph([{ ...segs[0], oneway: '-1' }], 45.5, 8);
    expect(rev.to.length).toBe(1);
    expect(onewayDir('yes')).toBe(1);
    expect(onewayDir('-1')).toBe(-1);
    expect(onewayDir(undefined)).toBe(0);
  });

  it('distanze e tempi sono coerenti con le velocità per kind', () => {
    const g = buildGraph(segs, 45.51, 8);
    // da A a C passando per B
    const out = matrix(g, [
      { lon: 8, lat: 45.5 },
      { lon: 8, lat: 45.52 },
    ], { coef: 1.2 });
    const d = out.dist[0 * 2 + 1];
    const t = out.time[0 * 2 + 1];
    expect(d).toBeGreaterThan(2100);
    expect(d).toBeLessThan(2350);
    // tempo: 1112m a 30 km/h + 1112m a 85 km/h, × coef 1.2
    const expected = (1112 / (30 / 3.6) + 1112 / (85 / 3.6)) * 1.2;
    expect(t).toBeGreaterThan(expected * 0.95);
    expect(t).toBeLessThan(expected * 1.08);
  });

  it('snap aggancia entro 350 m, altrimenti null', () => {
    const g = buildGraph(segs, 45.51, 8);
    const s = snap(g, 8.001, 45.5005);
    expect(s).not.toBeNull();
    expect(s!.dist).toBeLessThan(150);
    expect(s!.node).toBe(0);
    expect(snap(g, 8.1, 45.5005)).toBeNull();
  });

  it('punto non agganciato → NaN nella matrice, diagonale 0', () => {
    const g = buildGraph(segs, 45.51, 8);
    const out = matrix(g, [
      { lon: 8, lat: 45.5 },
      { lon: 8.1, lat: 45.5 },
    ]);
    expect(out.snaps[1]).toBeNull();
    expect(out.dist[1 * 2 + 1]).toBeNaN();
    expect(out.dist[0]).toBe(0);
  });

  it('decodeRoadsTile gestisce un buffer vuoto senza esplodere', () => {
    expect(decodeRoadsTile(new Uint8Array(0), 15, 0, 0)).toEqual([]);
  });
});

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/regions.json'), 'utf8')) as {
  regioni: { map: string }[];
};
const PM = path.join(ROOT, 'public/data', manifest.regioni[0].map.replace(/^data\//, ''));
describe.skipIf(!fs.existsSync(PM))('net.ts su PMTiles reale (area pubblicata)', () => {
  it('carica il grafo z15 e calcola una matrice', async () => {
    const bytes = new Uint8Array(fs.readFileSync(PM));
    const progress: string[] = [];
    const g = await loadGraphFromFile(bytes, [10.28, 44.55, 10.36, 44.61], {
      onProgress: (p) => progress.push(p.phase),
    });
    expect(g.n).toBeGreaterThan(200);
    expect(g.to.length).toBeGreaterThan(300);
    expect(progress).toContain('tiles');
    const pts = [
      { lon: 10.3157, lat: 44.5824 }, // Neviano capoluogo
      { lon: 10.33, lat: 44.57 },
      { lon: 10.29, lat: 44.59 },
    ];
    const out = matrix(g, pts, { coef: 1.15 });
    expect(out.snaps.every((s) => s && s.dist < 350)).toBe(true);
    expect(out.dist[0 * 3 + 1]).toBeGreaterThan(100);
    expect(out.time[0 * 3 + 1]).toBeGreaterThan(10);
    const paths = computePaths(g, out.snaps, [{ from: 0, to: 1 }]);
    expect(paths.offsets[1]).toBeGreaterThan(5); // polilinea con più nodi stradali, non una retta
  }, 30000);
});

describe('computePaths (geometria sulle strade)', () => {
  const segs: RoadSeg[] = [
    { a: [8, 45.5], b: [8.005, 45.5], kind: 'minor_road' },
    { a: [8.005, 45.5], b: [8.005, 45.505], kind: 'minor_road' },
    { a: [8.005, 45.505], b: [8.0, 45.505], kind: 'minor_road' },
  ];
  it('ricostruisce la polilinea seguendo i nodi del grafo', () => {
    const g = buildGraph(segs, 45.502, 8.002);
    const pts = [
      { lon: 8.0, lat: 45.5 },
      { lon: 8.0, lat: 45.505 },
    ];
    const m = matrix(g, pts, { coef: 1 });
    const out = computePaths(g, m.snaps, [{ from: 0, to: 1 }]);
    expect(out.offsets.length).toBe(2);
    expect(out.offsets[0]).toBe(0);
    expect(out.offsets[1]).toBeGreaterThanOrEqual(4); // A → B → C → D: almeno 4 nodi
    // la polilinea passa dal punto d'angolo (8.005, 45.505), non è una retta
    let hasCorner = false;
    for (let i = 0; i < out.offsets[1]; i++) {
      const lon = out.coords[i * 2];
      const lat = out.coords[i * 2 + 1];
      if (Math.abs(lon - 8.005) < 1e-6 && Math.abs(lat - 45.505) < 1e-6) hasCorner = true;
    }
    expect(hasCorner).toBe(true);
  });
  it('punto non agganciato → polilinea vuota (si resta sulla linea retta)', () => {
    const g = buildGraph(segs, 45.502, 8.002);
    const out = computePaths(g, [null, { node: 0, dist: 0, lon: 8, lat: 45.5 }], [{ from: 0, to: 1 }]);
    expect(out.offsets[1]).toBe(0);
  });
});
