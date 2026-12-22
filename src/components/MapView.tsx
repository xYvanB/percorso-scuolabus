import { useEffect, useRef } from 'react';
import {
  Map as MlMap,
  Marker,
  NavigationControl,
  addProtocol,
  setWorkerUrl,
  type StyleSpecification,
  type GeoJSONSource,
  type MapMouseEvent,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import type { LatLon } from '../core/types';

let protocolAdded = false;
let workerUrlSet = false;

export interface MapMarker {
  lon: number;
  lat: number;
  label: string;
  color: string;
  kind: 'stop' | 'school' | 'depot';
  title?: string;
}

export interface MapViewProps {
  /** URL (già risolto) del pmtiles dell'area */
  mapUrl: string;
  bbox?: [number, number, number, number];
  minzoom?: number;
  maxzoom?: number;
  features?: unknown[];
  markers?: MapMarker[];
  /** inquadra i marker (risultati) invece del bbox dell'area */
  fitToContent?: boolean;
  pickMode?: boolean;
  pickPoint?: LatLon | null;
  /** punto evidenziato dalla ricerca mappa (lente) */
  focusPoint?: LatLon | null;
  onPick?: (p: LatLon) => void;
  onReady?: (map: MlMap) => void;
  height?: number;
  ariaLabel?: string;
}

const ROAD_FONT = ['Noto Sans Regular'];
const PLACE_FONT = ['Noto Sans Italic'];

function basemapStyle(
  absMapUrl: string,
  glyphsUrl: string,
  bbox: [number, number, number, number] | undefined,
  minzoom: number,
  maxzoom: number,
): StyleSpecification {
  // tiles espliciti + minzoom/maxzoom: niente TileJSON via protocollo (con MapLibre 6 il source url non veniva caricato)
  return {
    version: 8,
    glyphs: glyphsUrl,
    sources: {
      pm: {
        type: 'vector',
        tiles: [`pmtiles://${absMapUrl}/{z}/{x}/{y}`],
        minzoom,
        maxzoom,
        bounds: bbox,
        attribution: '© OpenStreetMap contributors · Protomaps',
      },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#f3f6f1' } },
      {
        id: 'earth',
        type: 'fill',
        source: 'pm',
        'source-layer': 'earth',
        paint: { 'fill-color': '#edf2e3' },
      },
      {
        id: 'landuse',
        type: 'fill',
        source: 'pm',
        'source-layer': 'landuse',
        paint: { 'fill-color': '#e4eddb', 'fill-opacity': 0.55 },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'pm',
        'source-layer': 'water',
        paint: { 'fill-color': '#bcdcf0' },
      },
      {
        id: 'buildings',
        type: 'fill',
        source: 'pm',
        'source-layer': 'buildings',
        minzoom: 14,
        filter: ['==', ['get', 'kind'], 'building'],
        paint: { 'fill-color': '#ddd8cf', 'fill-opacity': 0.85 },
      },
      {
        id: 'road-minor',
        type: 'line',
        source: 'pm',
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
        source: 'pm',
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
        source: 'pm',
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
        source: 'pm',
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
          'text-max-angle': 180,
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
        source: 'pm',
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
          'text-max-angle': 180,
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
        source: 'pm',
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
    ],
  };
}

export default function MapView({
  mapUrl,
  bbox,
  minzoom = 0,
  maxzoom = 15,
  features,
  markers,
  fitToContent,
  pickMode,
  pickPoint,
  focusPoint,
  onPick,
  onReady,
  height = 460,
  ariaLabel = 'Mappa dei percorsi',
}: MapViewProps) {
  const container = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markerObjs = useRef<Marker[]>([]);
  const pickMarker = useRef<Marker | null>(null);
  const focusMarker = useRef<Marker | null>(null);
  const pickModeRef = useRef(pickMode);
  pickModeRef.current = pickMode;
  const lastFitKey = useRef('');
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  // crea la mappa una volta
  useEffect(() => {
    if (!container.current) return;
    if (!protocolAdded) {
      const protocol = new Protocol();
      // MapLibre 6 vuole ArrayBuffer (non Uint8Array) e una Promise dal protocollo: adattatore minimo.
      addProtocol('pmtiles', (async (params: unknown, abort: AbortController) => {
        const res = (await protocol.tile(params as never, abort)) as {
          data?: Uint8Array | ArrayBuffer | null;
          cacheControl?: string;
          expires?: string;
        };
        const raw = res?.data;
        let data: ArrayBuffer;
        if (raw instanceof Uint8Array) data = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        else if (raw instanceof ArrayBuffer) data = raw;
        else data = new ArrayBuffer(0);
        return { data, cacheControl: res?.cacheControl, expires: res?.expires };
      }) as never);
      protocolAdded = true;
    }
    if (!workerUrlSet) {
      // MapLibre 6: il worker va servito dalla stessa origine (niente CDN, compatibile CSP)
      const base = import.meta.env.BASE_URL || '/';
      setWorkerUrl(new URL(`${base}maplibre-gl-worker.mjs`, window.location.href).href);
      workerUrlSet = true;
    }
    const abs = new URL(mapUrl, window.location.href).href;
    const base = import.meta.env.BASE_URL || '/';
    const glyphsUrl = `${window.location.origin}${base.endsWith('/') ? base : `${base}/`}fonts/{fontstack}/{range}.pbf`;
    const map = new MlMap({
      container: container.current,
      style: basemapStyle(abs, glyphsUrl, bbox, minzoom, maxzoom),
      center: bbox ? [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] : [10.3157, 44.5824],
      zoom: bbox ? 10.5 : 12,
      minZoom: 10,
      maxBounds: bbox
        ? [
            [bbox[0] - 0.15, bbox[1] - 0.15],
            [bbox[2] + 0.15, bbox[3] + 0.15],
          ]
        : undefined,
      // v6: le opzioni WebGL stanno in canvasContextAttributes; preserveDrawingBuffer serve a toDataURL()
      canvasContextAttributes: { preserveDrawingBuffer: true },
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    const initialBbox = bbox;
    map.on('click', (e: MapMouseEvent) => {
      onPickRef.current?.({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    });
    map.on('load', () => {
      // fitBounds dopo il load: prima il contenitore può avere dimensioni nulle
      if (initialBbox && !fitToContent) {
        if (pickModeRef.current) {
          map.jumpTo({
            center: [(initialBbox[0] + initialBbox[2]) / 2, (initialBbox[1] + initialBbox[3]) / 2],
            zoom: 13,
          });
        } else {
          map.fitBounds(
            [
              [initialBbox[0], initialBbox[1]],
              [initialBbox[2], initialBbox[3]],
            ],
            { padding: 16, animate: false },
          );
          // sotto z12 le tile Protomaps non hanno i nomi delle strade: vista iniziale almeno a z12
          if (map.getZoom() < 12) {
            map.jumpTo({
              center: [(initialBbox[0] + initialBbox[2]) / 2, (initialBbox[1] + initialBbox[3]) / 2],
              zoom: 12,
            });
          }
        }
      }
      map.addSource('overlay', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer({
        id: 'routes-line',
        type: 'line',
        source: 'overlay',
        filter: ['==', ['get', 'kind'], 'route'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#1d4ed8'],
          'line-width': 4,
          'line-opacity': 0.85,
        },
      });
      map.addLayer({
        id: 'stops-circle',
        type: 'circle',
        source: 'overlay',
        filter: ['match', ['get', 'kind'], ['stop', 'school', 'depot'], true, false],
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'stop', 7, 9],
          'circle-color': ['coalesce', ['get', 'color'], '#14532d'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });
    });
    const syncZoom = () => {
      if (container.current) container.current.dataset.zoom = map.getZoom().toFixed(1);
    };
    map.on('zoom', syncZoom);
    map.on('load', syncZoom);
    mapRef.current = map;
    onReadyRef.current?.(map);
    return () => {
      markerObjs.current.forEach((m) => m.remove());
      markerObjs.current = [];
      pickMarker.current?.remove();
      pickMarker.current = null;
      focusMarker.current?.remove();
      focusMarker.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapUrl]);

  // aggiorna overlay GeoJSON
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource('overlay') as GeoJSONSource | undefined;
      if (!src) return;
      src.setData({ type: 'FeatureCollection', features: (features ?? []) as never });
    };
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [features]);

  // marker HTML (numeri tappe, scuola, rimesse) + inquadratura contenuto
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      markerObjs.current.forEach((m) => m.remove());
      markerObjs.current = [];
      if (fitToContent && markers && markers.length) {
        const key = markers.map((m) => `${m.lon.toFixed(4)},${m.lat.toFixed(4)},${m.label}`).join(';');
        if (key !== lastFitKey.current) {
          lastFitKey.current = key;
          let w = Infinity,
            so = Infinity,
            e = -Infinity,
            n = -Infinity;
          for (const m of markers) {
            w = Math.min(w, m.lon);
            e = Math.max(e, m.lon);
            so = Math.min(so, m.lat);
            n = Math.max(n, m.lat);
          }
          map.fitBounds(
            [
              [w, so],
              [e, n],
            ],
            { padding: 48, maxZoom: 15, animate: false },
          );
        }
      }
      for (const mk of markers ?? []) {
        const el = document.createElement('div');
        el.className = `map-marker map-marker-${mk.kind}`;
        el.textContent = mk.label;
        el.style.borderColor = mk.color;
        if (mk.kind === 'stop') el.style.background = mk.color;
        if (mk.title) el.title = mk.title;
        const m = new Marker({ element: el, anchor: 'center' }).setLngLat([mk.lon, mk.lat]).addTo(map);
        markerObjs.current.push(m);
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [markers, fitToContent]);

  // marker del punto da correggere / scegliere: trascinabile + clic
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    pickMarker.current?.remove();
    pickMarker.current = null;
    if (pickPoint) {
      const el = document.createElement('div');
      el.className = 'map-marker map-marker-pick';
      el.textContent = '📍';
      el.title = 'Trascina per spostare il segnaposto';
      const marker = new Marker({ element: el, anchor: 'bottom', draggable: true })
        .setLngLat([pickPoint.lon, pickPoint.lat])
        .addTo(map);
      marker.on('dragend', () => {
        const ll = marker.getLngLat();
        onPickRef.current?.({ lat: ll.lat, lon: ll.lng });
      });
      pickMarker.current = marker;
      const b = map.getBounds();
      if (!b.contains([pickPoint.lon, pickPoint.lat])) {
        map.easeTo({ center: [pickPoint.lon, pickPoint.lat] });
      }
    }
  }, [pickPoint]);

  // marker della ricerca mappa (lente): centra e ingrandisce
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    focusMarker.current?.remove();
    focusMarker.current = null;
    if (focusPoint) {
      const el = document.createElement('div');
      el.className = 'map-marker map-marker-focus';
      el.textContent = '🔍';
      el.title = 'Risultato ricerca';
      focusMarker.current = new Marker({ element: el, anchor: 'center' })
        .setLngLat([focusPoint.lon, focusPoint.lat])
        .addTo(map);
      map.easeTo({ center: [focusPoint.lon, focusPoint.lat], zoom: Math.max(map.getZoom(), 15) });
    }
  }, [focusPoint]);

  // modalità picking: cursore + zoom da vicino se non c'è ancora un punto
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    el.style.cursor = pickMode ? 'crosshair' : '';
    const map = mapRef.current;
    if (pickMode && map && !pickPoint && map.getZoom() < 13) {
      map.jumpTo({ zoom: 13, center: map.getCenter() });
      if (container.current) container.current.dataset.zoom = map.getZoom().toFixed(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickMode]);

  const routePoints = (features ?? []).reduce<number>((n, f) => {
    const g = (f as { geometry?: { type?: string; coordinates?: unknown } }).geometry;
    if (g?.type === 'LineString' && Array.isArray(g.coordinates)) return n + g.coordinates.length;
    return n;
  }, 0);

  return (
    <div
      ref={container}
      className="map-view"
      style={{ height }}
      role="application"
      aria-label={ariaLabel}
      data-pick={pickMode ? '1' : '0'}
      data-route-points={routePoints}
    />
  );
}
