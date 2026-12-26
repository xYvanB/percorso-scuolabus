import type { StyleSpecification } from 'maplibre-gl';

const ROAD_FONT = ['Noto Sans Regular'];
const PLACE_FONT = ['Noto Sans Italic'];

export type Bbox = [number, number, number, number];

type LayerDef = {
  id: string;
  type: 'background' | 'fill' | 'line' | 'symbol';
  'source-layer'?: string;
  minzoom?: number;
  filter?: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};

export function basemapStyle(
  absMapUrls: string[],
  sourceBounds: (Bbox | undefined)[],
  glyphsUrl: string,
  bbox: Bbox | undefined,
  minzoom: number,
  maxzoom: number,
): StyleSpecification {
  // Un source per archivio PMTiles: con più URL nello stesso source MapLibre sceglie
  // urls[(x+y) % n] (round-robin), quindi metà delle tile arriverebbe dall'archivio
  // sbagliato → buchi grigi sulla mappa. Un source per area + layer duplicati per
  // source (raggruppati per tipo, così lo sfondo di un'area non copre le strade
  // dell'altra dove i bbox si sovrappongono).
  const sources: StyleSpecification['sources'] = {};
  absMapUrls.forEach((u, i) => {
    sources[`pm${i}`] = {
      type: 'vector',
      tiles: [`pmtiles://${u}/{z}/{x}/{y}`],
      minzoom,
      maxzoom,
      bounds: sourceBounds[i] ?? bbox,
      ...(i === 0
        ? {
            attribution:
              '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL) · landcover © <a href="https://esa-worldcover.org" target="_blank" rel="noopener">ESA WorldCover</a> · <a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a>',
          }
        : {}),
    } as never;
  });

  // MapLibre 6 triangola nel bucket «fill» TUTTE le geometrie del source-layer, comprese le
  // LineString (le chiude come anelli!): i torrenti/fiumi del layer water (kind stream/river/canal)
  // diventavano laghi enormi a seconda di tile/zoom. I layer fill accettano solo poligoni.
  const POLYGONS_ONLY: unknown[] = ['==', ['geometry-type'], 'Polygon'];
  const waterLineFilter: unknown[] = [
    'match',
    ['get', 'kind'],
    ['river', 'canal', 'stream', 'drain', 'ditch'],
    true,
    false,
  ];

  const defs: LayerDef[] = [
    { id: 'bg', type: 'background', paint: { 'background-color': '#f3f6f1' } },
    {
      id: 'earth',
      type: 'fill',
      'source-layer': 'earth',
      filter: POLYGONS_ONLY,
      paint: { 'fill-color': '#edf2e3' },
    },
    {
      id: 'landuse',
      type: 'fill',
      'source-layer': 'landuse',
      filter: POLYGONS_ONLY,
      paint: { 'fill-color': '#e4eddb', 'fill-opacity': 0.55 },
    },
    {
      id: 'water',
      type: 'fill',
      'source-layer': 'water',
      filter: POLYGONS_ONLY,
      paint: { 'fill-color': '#bcdcf0' },
    },
    // fiumi, torrenti e canali arrivano come linee: si disegnano come linee (prima il fill li
    // trasformava in poligoni chiusi → «fiumi/laghi» inesistenti)
    {
      id: 'water-line',
      type: 'line',
      'source-layer': 'water',
      filter: waterLineFilter,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#a9d2ea',
        'line-width': [
          'interpolate',
          ['exponential', 1.5],
          ['zoom'],
          11,
          ['match', ['get', 'kind'], ['river', 'canal'], 0.8, 0.3],
          14,
          ['match', ['get', 'kind'], ['river', 'canal'], 2.6, 0.9],
          17,
          ['match', ['get', 'kind'], ['river', 'canal'], 12, 4.5],
          20,
          ['match', ['get', 'kind'], ['river', 'canal'], 50, 18],
        ],
      },
    },
    {
      id: 'buildings',
      type: 'fill',
      'source-layer': 'buildings',
      minzoom: 14,
      filter: ['all', POLYGONS_ONLY, ['==', ['get', 'kind'], 'building']],
      paint: { 'fill-color': '#ddd8cf', 'fill-opacity': 0.85 },
    },
    {
      id: 'road-minor',
      type: 'line',
      'source-layer': 'roads',
      filter: ['match', ['get', 'kind'], ['minor_road', 'service'], true, false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 11, 0.8, 15, 4, 18, 14],
      },
    },
    {
      id: 'road-medium',
      type: 'line',
      'source-layer': 'roads',
      filter: ['==', ['get', 'kind'], 'medium_road'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#f3efe4',
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10, 1.2, 15, 6, 18, 20],
      },
    },
    {
      id: 'road-major',
      type: 'line',
      'source-layer': 'roads',
      filter: ['match', ['get', 'kind'], ['major_road', 'highway'], true, false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#f0d184',
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 9, 1.5, 14, 7, 18, 26],
      },
    },
    // ---- etichette strade principali ----
    {
      id: 'road-labels-major',
      type: 'symbol',
      'source-layer': 'roads',
      minzoom: 11,
      filter: [
        'all',
        ['has', 'name'],
        ['match', ['get', 'kind'], ['highway', 'major_road', 'medium_road'], true, false],
      ],
      layout: {
        'symbol-placement': 'line',
        'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name'], ''],
        'text-font': ROAD_FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 13, 12, 16, 14],
        'text-max-angle': 60,
        'symbol-spacing': 180,
        'text-padding': 1,
        'text-rotation-alignment': 'map',
        'text-pitch-alignment': 'map',
      },
      paint: {
        'text-color': '#3f3f46',
        'text-halo-color': 'rgba(255,255,255,0.95)',
        'text-halo-width': 1.5,
      },
    },
    // ---- etichette strade secondarie (solo da vicino) ----
    {
      id: 'road-labels-minor',
      type: 'symbol',
      'source-layer': 'roads',
      minzoom: 13,
      filter: [
        'all',
        ['has', 'name'],
        ['match', ['get', 'kind'], ['minor_road', 'service'], true, false],
      ],
      layout: {
        'symbol-placement': 'line',
        'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name'], ''],
        'text-font': ROAD_FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 17, 12.5],
        'text-max-angle': 60,
        'symbol-spacing': 140,
        'text-padding': 1,
        'text-rotation-alignment': 'map',
        'text-pitch-alignment': 'map',
      },
      paint: {
        'text-color': '#52525b',
        'text-halo-color': 'rgba(255,255,255,0.95)',
        'text-halo-width': 1.4,
      },
    },
    // ---- etichette luoghi (comuni, frazioni, località) ----
    {
      id: 'place-labels',
      type: 'symbol',
      'source-layer': 'places',
      minzoom: 9,
      filter: [
        'all',
        ['has', 'name'],
        ['match', ['get', 'kind_detail'], ['isolated_dwelling', 'farm', 'neighbourhood', 'quarter', 'suburb'], false, true],
      ],
      layout: {
        'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name'], ''],
        'text-font': PLACE_FONT,
        'text-size': [
          'match',
          ['get', 'kind_detail'],
          ['city'],
          17,
          ['town'],
          15,
          ['village'],
          13.5,
          ['hamlet'],
          12.5,
          11.5,
        ],
        'text-max-width': 8,
        'text-padding': 4,
        'text-allow-overlap': false,
      },
      paint: {
        'text-color': '#1f2937',
        'text-halo-color': 'rgba(255,255,255,0.92)',
        'text-halo-width': 1.8,
      },
    },
  ];

  const layers: StyleSpecification['layers'] = [];
  for (const def of defs) {
    if (def.type === 'background' || absMapUrls.length === 0) {
      layers.push({ ...def } as never);
      continue;
    }
    absMapUrls.forEach((_, i) => {
      layers.push({ ...def, id: `${def.id}-${i}`, source: `pm${i}` } as never);
    });
  }
  return { version: 8, glyphs: glyphsUrl, sources, layers };
}

