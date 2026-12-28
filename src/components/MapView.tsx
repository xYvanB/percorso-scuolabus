import { useEffect, useRef } from 'react';
import {
  Map as MlMap,
  Marker,
  NavigationControl,
  addProtocol,
  setWorkerUrl,
  type GeoJSONSource,
  type MapMouseEvent,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import type { LatLon } from '../core/types';
import { assetUrl } from '../core/regions';
import { basemapStyle } from './basemapStyle';

let protocolAdded = false;
let workerUrlSet = false;

// icone SVG dei marker (niente emoji: stesso tratto delle icone dell'interfaccia)
const SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const ICON_SCHOOL =
  SVG_OPEN +
  '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></svg>';
const ICON_PIN =
  SVG_OPEN +
  '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
const ICON_SEARCH = SVG_OPEN + '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>';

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
  /** più mappe di aree diverse da mostrare insieme (se presente vince su mapUrl) */
  mapUrls?: string[];
  /** bbox di ogni archivio (stesso ordine di mapUrls) */
  mapBounds?: [number, number, number, number][];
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

export default function MapView({
  mapUrl,
  mapUrls,
  mapBounds,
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
      // MapLibre 6: il worker va servito dalla stessa origine (niente CDN, compatibile CSP).
      // assetUrl aggiunge lo slash: con base `/percorso-scuolabus` (senza slash finale) usciva
      // `/percorso-scuolabusmaplibre-gl-worker.mjs` → 404 e mappa senza tile.
      setWorkerUrl(new URL(assetUrl('maplibre-gl-worker.mjs'), window.location.href).href);
      workerUrlSet = true;
    }
    const urls = mapUrls && mapUrls.length ? mapUrls : [mapUrl];
    const absList = urls.map((u) => new URL(u, window.location.href).href);
    const base = import.meta.env.BASE_URL || '/';
    const glyphsUrl = `${window.location.origin}${base.endsWith('/') ? base : `${base}/`}fonts/{fontstack}/{range}.pbf`;
    const map = new MlMap({
      container: container.current,
      style: basemapStyle(absList, mapBounds ?? [], glyphsUrl, bbox, minzoom, maxzoom),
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
          'line-color': ['coalesce', ['get', 'color'], '#0066cc'],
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
          'circle-color': ['coalesce', ['get', 'color'], '#004080'],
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
  }, [(mapUrls && mapUrls.length ? mapUrls.join('|') : mapUrl)]);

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
        if (mk.kind === 'school') el.innerHTML = ICON_SCHOOL;
        else el.textContent = mk.label;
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

  // marker del punto da correggere / scegliere: trascinabile solo in modalità picking + clic
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    pickMarker.current?.remove();
    pickMarker.current = null;
    let raf = 0;
    let dragging = false;
    let lastT = 0;
    if (pickPoint) {
      const el = document.createElement('div');
      el.className = 'map-marker map-marker-pick';
      el.innerHTML = ICON_PIN;
      el.title = pickMode ? 'Trascina per spostare il segnaposto' : 'Posizione attuale (usa «Segna sulla mappa» per spostarla)';
      const marker = new Marker({ element: el, anchor: 'bottom', draggable: !!pickMode })
        .setLngLat([pickPoint.lon, pickPoint.lat])
        .addTo(map);

      // Trascinando il segnaposto verso il bordo, la mappa scorre da sola (come nelle mappe
      // «vere»): così si può portare il pin anche fuori dalla vista senza mollarlo.
      const autoPan = (t: number) => {
        raf = 0;
        if (!dragging) return;
        const box = map.getContainer();
        const w = box.clientWidth;
        const h = box.clientHeight;
        const dt = lastT ? Math.min(0.05, Math.max(0, (t - lastT) / 1000)) : 1 / 60;
        lastT = t;
        const edge = Math.max(28, Math.min(72, Math.min(w, h) * 0.2));
        const maxSpeed = 650; // px al secondo
        const speed = (penetration: number) => Math.min(1, penetration / edge) * maxSpeed;
        const p = map.project(marker.getLngLat());
        let vx = 0;
        let vy = 0;
        if (p.x < edge) vx = speed(edge - p.x);
        else if (p.x > w - edge) vx = -speed(p.x - (w - edge));
        if (p.y < edge) vy = speed(edge - p.y);
        else if (p.y > h - edge) vy = -speed(p.y - (h - edge));
        if (vx || vy) {
          // il contenuto scorre di (dx, dy) px: il nuovo centro è il punto che ora sta lì
          const dx = vx * dt;
          const dy = vy * dt;
          const next = map.unproject([w / 2 - dx, h / 2 - dy]);
          map.jumpTo({ center: next });
          // il segnaposto resta sotto il puntatore: aggiorna il punto geografico
          marker.setLngLat(map.unproject(p));
        }
        raf = requestAnimationFrame(autoPan);
      };
      marker.on('dragstart', () => {
        dragging = true;
        lastT = 0;
        if (!raf) raf = requestAnimationFrame(autoPan);
      });
      marker.on('drag', () => {
        if (dragging && !raf) raf = requestAnimationFrame(autoPan);
      });
      marker.on('dragend', () => {
        dragging = false;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        const ll = marker.getLngLat();
        onPickRef.current?.({ lat: ll.lat, lon: ll.lng });
      });
      pickMarker.current = marker;
      const b = map.getBounds();
      if (!b.contains([pickPoint.lon, pickPoint.lat])) {
        map.easeTo({ center: [pickPoint.lon, pickPoint.lat] });
      }
    }
    return () => {
      dragging = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
  }, [pickPoint, pickMode]);

  // marker della ricerca mappa (lente): centra e ingrandisce
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    focusMarker.current?.remove();
    focusMarker.current = null;
    if (focusPoint) {
      const el = document.createElement('div');
      el.className = 'map-marker map-marker-focus';
      el.innerHTML = ICON_SEARCH;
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
