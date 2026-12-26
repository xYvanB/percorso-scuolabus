import { describe, expect, it } from 'vitest';
import { basemapStyle } from '../basemapStyle';

describe('basemapStyle: un source per archivio PMTiles', () => {
  const bbox: [number, number, number, number] = [10.225, 44.464, 10.408, 44.61];
  const other: [number, number, number, number] = [10.325, 44.585, 10.455, 44.7];

  it('con 2 aree crea 2 source, ognuno con una sola URL (niente round-robin MapLibre)', () => {
    const st = basemapStyle(
      ['/data/a.pmtiles', '/data/b.pmtiles'],
      [bbox, other],
      '/fonts/{fontstack}/{range}.pbf',
      bbox,
      10,
      15,
    );
    const srcs = st.sources as Record<string, { tiles: string[]; bounds?: number[] }>;
    expect(Object.keys(srcs)).toEqual(['pm0', 'pm1']);
    expect(srcs.pm0.tiles).toEqual(['pmtiles:///data/a.pmtiles/{z}/{x}/{y}']);
    expect(srcs.pm1.tiles).toEqual(['pmtiles:///data/b.pmtiles/{z}/{x}/{y}']);
    expect(srcs.pm0.bounds).toEqual(bbox);
    expect(srcs.pm1.bounds).toEqual(other);
  });

  it('duplica i layer per source ma li raggruppa per tipo (lo sfondo di un\'area non copre le strade dell\'altra)', () => {
    const st = basemapStyle(
      ['/data/a.pmtiles', '/data/b.pmtiles'],
      [bbox, other],
      '/fonts/{fontstack}/{range}.pbf',
      bbox,
      10,
      15,
    );
    const ids = st.layers.map((l) => l.id);
    expect(ids[0]).toBe('bg');
    expect(ids).toContain('earth-0');
    expect(ids).toContain('earth-1');
    expect(ids).toContain('road-major-0');
    expect(ids).toContain('road-major-1');
    // ordine: tutte le earth prima di tutte le road
    expect(Math.max(ids.indexOf('earth-0'), ids.indexOf('earth-1'))).toBeLessThan(
      Math.min(ids.indexOf('road-major-0'), ids.indexOf('road-major-1')),
    );
    // una sola attribution (sul primo source)
    const srcs = st.sources as Record<string, { attribution?: string }>;
    expect(srcs.pm0.attribution).toContain('OpenStreetMap');
    expect(srcs.pm1.attribution).toBeUndefined();
    // ogni layer non-background punta al proprio source
    for (const l of st.layers) {
      if (l.id === 'bg') continue;
      expect(['pm0', 'pm1']).toContain((l as { source?: string }).source);
    }
  });

  it('con 1 area resta un solo source', () => {
    const st = basemapStyle(
      ['/data/a.pmtiles'],
      [bbox],
      '/fonts/{fontstack}/{range}.pbf',
      bbox,
      0,
      15,
    );
    expect(Object.keys(st.sources)).toEqual(['pm0']);
    expect(st.layers.some((l) => l.id === 'road-minor-0')).toBe(true);
    expect(st.layers.some((l) => l.id === 'road-minor-1')).toBe(false);
  });

  it('i layer fill prendono solo poligoni (le linee water diventano fiumi finti) e l’acqua ha le sue linee', () => {
    const st = basemapStyle(['/data/a.pmtiles'], [bbox], '/fonts/{fontstack}/{range}.pbf', bbox, 0, 15);
    const byId = new Map(st.layers.map((l) => [l.id as string, l as unknown as { type: string; filter?: unknown[] }]));
    for (const id of ['earth-0', 'landuse-0', 'water-0', 'buildings-0']) {
      const layer = byId.get(id)!;
      expect(layer.type).toBe('fill');
      // il filtro «solo Polygon» deve essere presente (anche dentro un ['all', …])
      const flat = JSON.stringify(layer.filter);
      expect(flat).toContain('"geometry-type"');
      expect(flat).toContain('"Polygon"');
    }
    const waterLine = byId.get('water-line-0') as { type: string; filter?: unknown[] } | undefined;
    expect(waterLine?.type).toBe('line');
    expect(JSON.stringify(waterLine?.filter)).toContain('river');
  });
});
