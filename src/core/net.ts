// Grafo stradale in memoria dalle tile PMTiles z15 (layer roads), snap su griglia ~110 m,
// matrice tempi/distanze con Dijkstra + heap binario. Funzioni pure + client del worker.
import { PMTiles, FetchSource, FileSource } from 'pmtiles';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';

export type BBox = [number, number, number, number]; // w,s,e,n

export interface NetProgress {
  phase: 'tiles' | 'graph' | 'snap' | 'matrix' | 'paths';
  done: number;
  total: number;
}

export interface RoadSeg {
  a: [number, number]; // lon,lat
  b: [number, number];
  kind: string;
  oneway?: string;
}

export const SPEED_KMH: Record<string, number> = {
  highway: 85,
  major_road: 60,
  medium_road: 45,
  minor_road: 30,
  service: 22,
};

const ZOOM = 15;
const SNAP_GRID_M = 110;
const SNAP_RADIUS_M = 350;
const MET_LAT = 110574;

export interface Graph {
  n: number;
  offsets: Uint32Array;
  to: Uint32Array;
  time: Float32Array; // secondi di percorrenza (senza coef)
  dist: Float32Array; // metri
  lon: Float32Array;
  lat: Float32Array;
  cellLat: number;
  cellLon: number;
  grid: Map<string, Uint32Array>;
  /** coordinate del centro bbox, per la conversione lon→metri */
  refLat: number;
  refLon: number;
}

const lon2x = (lon: number, z = ZOOM) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat: number, z = ZOOM) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
const tilePoint = (z: number, x: number, y: number, px: number, py: number, extent: number): [number, number] => {
  const n = 2 ** z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
  return [lon, lat];
};

/** Decodifica il layer roads di una tile MVT z15 (esclude path/other). */
export function decodeRoadsTile(data: Uint8Array | ArrayBuffer, z: number, x: number, y: number): RoadSeg[] {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const vt = new VectorTile(new PbfReader(bytes));
  const layer = vt.layers.roads;
  if (!layer) return [];
  const extent = layer.extent || 4096;
  const out: RoadSeg[] = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const kind = String(f.properties.kind || '');
    if (!SPEED_KMH[kind]) continue; // niente path/other/unknown
    const oneway = f.properties.oneway != null ? String(f.properties.oneway) : undefined;
    const lines = f.loadGeometry();
    for (const line of lines) {
      for (let k = 0; k + 1 < line.length; k++) {
        const a = tilePoint(z, x, y, line[k].x, line[k].y, extent);
        const b = tilePoint(z, x, y, line[k + 1].x, line[k + 1].y, extent);
        if (a[0] === b[0] && a[1] === b[1]) continue;
        out.push({ a, b, kind, oneway });
      }
    }
  }
  return out;
}

/** 1 = solo andata (A→B), -1 = solo B→A, 0 = bidirezionale. */
export function onewayDir(oneway?: string): number {
  if (!oneway) return 0;
  const v = oneway.toLowerCase();
  if (v === '-1' || v === 'reverse') return -1;
  if (v === 'yes' || v === '1' || v === 'true') return 1;
  return 0;
}

/** Costruisce il grafo CSR (typed arrays) dai segmenti stradali. */
export function buildGraph(segs: RoadSeg[], refLat = 45.5, refLon = 8): Graph {
  const cosRef = Math.cos((refLat * Math.PI) / 180);
  const metLon = 111320 * cosRef;
  // 1) nodi = estremi dei segmenti, fusi con una griglia spaziale (~0.75 m): i punti di taglio ai
  //    bordi delle tile arrivano da tile diverse e possono differire di qualche decimetro.
  const MERGE_M = 0.75;
  const HASH_LAT = 2e-5; // ~2.2 m
  const HASH_LON = HASH_LAT / cosRef;
  const hash = new Map<string, number[]>();
  const lonArr: number[] = [];
  const latArr: number[] = [];
  const getId = (lon: number, lat: number): number => {
    const hx = Math.floor(lon / HASH_LON);
    const hy = Math.floor(lat / HASH_LAT);
    let best = -1;
    let bestD = MERGE_M;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = hash.get(`${hx + dx}:${hy + dy}`);
        if (!bucket) continue;
        for (const id of bucket) {
          const d = Math.hypot((lonArr[id] - lon) * metLon, (latArr[id] - lat) * MET_LAT);
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
      }
    }
    if (best >= 0) return best;
    const id = lonArr.length;
    lonArr.push(lon);
    latArr.push(lat);
    const key = `${hx}:${hy}`;
    let bucket = hash.get(key);
    if (!bucket) hash.set(key, (bucket = []));
    bucket.push(id);
    return id;
  };

  const endIds: [number, number][] = new Array(segs.length);
  // griglia dei nodi (~20 m) per la planarizzazione: ogni estremo che cade dentro un segmento
  // di un'altra tile lo spezza e diventa un nodo di giunzione.
  const NCELL_LAT = 20 / MET_LAT;
  const NCELL_LON = 20 / metLon;
  const nodeGrid = new Map<string, number[]>();
  const gridKey = (lon: number, lat: number, cellLon: number, cellLat: number) =>
    `${Math.floor(lon / cellLon)}:${Math.floor(lat / cellLat)}`;
  for (let i = 0; i < segs.length; i++) {
    const a = getId(segs[i].a[0], segs[i].a[1]);
    const b = getId(segs[i].b[0], segs[i].b[1]);
    endIds[i] = [a, b];
  }
  for (let i = 0; i < lonArr.length; i++) {
    const k = gridKey(lonArr[i], latArr[i], NCELL_LON, NCELL_LAT);
    let arr = nodeGrid.get(k);
    if (!arr) nodeGrid.set(k, (arr = []));
    arr.push(i);
  }

  const eFrom: number[] = [];
  const eTo: number[] = [];
  const eTime: number[] = [];
  const eDist: number[] = [];
  const SPLIT_TOL_M = 1.0;
  for (let si = 0; si < segs.length; si++) {
    const s = segs[si];
    const [na, nb] = endIds[si];
    if (na === nb) continue;
    const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
    const segX = (bx - ax) * metLon;
    const segY = (by - ay) * MET_LAT;
    const len2 = segX * segX + segY * segY;
    if (len2 <= 0) continue;
    // nodi interni vicini al segmento
    const cx0 = Math.floor((Math.min(ax, bx) - 0.00002) / NCELL_LON);
    const cx1 = Math.floor((Math.max(ax, bx) + 0.00002) / NCELL_LON);
    const cy0 = Math.floor((Math.min(ay, by) - 0.00002) / NCELL_LAT);
    const cy1 = Math.floor((Math.max(ay, by) + 0.00002) / NCELL_LAT);
    const cuts: { t: number; id: number }[] = [];
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) <= 400) {
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const arr = nodeGrid.get(`${cx}:${cy}`);
          if (!arr) continue;
          for (const id of arr) {
            if (id === na || id === nb) continue;
            const px = (lonArr[id] - ax) * metLon;
            const py = (latArr[id] - ay) * MET_LAT;
            const t = (px * segX + py * segY) / len2;
            if (t <= 0 || t >= 1) continue;
            const dx = px - t * segX;
            const dy = py - t * segY;
            if (Math.hypot(dx, dy) <= SPLIT_TOL_M) cuts.push({ t, id });
          }
        }
      }
    }
    cuts.sort((a, b) => a.t - b.t || a.id - b.id);
    const pts: number[] = [na];
    for (const c of cuts) {
      if (pts[pts.length - 1] !== c.id) pts.push(c.id);
    }
    if (pts[pts.length - 1] !== nb) pts.push(nb);
    const speed = (SPEED_KMH[s.kind] ?? 30) / 3.6;
    const dir = onewayDir(s.oneway);
    for (let k = 0; k + 1 < pts.length; k++) {
      const u = pts[k];
      const v = pts[k + 1];
      if (u === v) continue;
      const d = Math.hypot((lonArr[v] - lonArr[u]) * metLon, (latArr[v] - latArr[u]) * MET_LAT);
      if (d <= 0) continue;
      const t = d / speed;
      if (dir !== -1) {
        eFrom.push(u);
        eTo.push(v);
        eTime.push(t);
        eDist.push(d);
      }
      if (dir !== 1) {
        eFrom.push(v);
        eTo.push(u);
        eTime.push(t);
        eDist.push(d);
      }
    }
  }

  const n = lonArr.length;
  const m = eFrom.length;
  const order = Array.from({ length: m }, (_, i) => i);
  order.sort((i, j) => eFrom[i] - eFrom[j] || eTo[i] - eTo[j] || eTime[i] - eTime[j] || i - j);
  const offsets = new Uint32Array(n + 1);
  for (let i = 0; i < m; i++) offsets[eFrom[order[i]] + 1]++;
  for (let i = 0; i < n; i++) offsets[i + 1] += offsets[i];
  const to = new Uint32Array(m);
  const time = new Float32Array(m);
  const dist = new Float32Array(m);
  for (let k = 0; k < m; k++) {
    const i = order[k];
    to[k] = eTo[i];
    time[k] = eTime[i];
    dist[k] = eDist[i];
  }
  const lon = Float32Array.from(lonArr);
  const lat = Float32Array.from(latArr);
  const cellLat = SNAP_GRID_M / MET_LAT;
  const cellLon = SNAP_GRID_M / (111320 * cosRef);
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const key = cellKeyOf(lon[i], lat[i], refLon, refLat, cellLon, cellLat);
    let arr = buckets.get(key);
    if (!arr) buckets.set(key, (arr = []));
    arr.push(i);
  }
  const grid = new Map<string, Uint32Array>();
  for (const [k, arr] of buckets) grid.set(k, Uint32Array.from(arr));

  return { n, offsets, to, time, dist, lon, lat, cellLat, cellLon, grid, refLat, refLon };
}

function cellKeyOf(
  lon: number,
  lat: number,
  refLon: number,
  refLat: number,
  cellLon: number,
  cellLat: number,
): string {
  const cx = Math.round((lon - refLon) / cellLon);
  const cy = Math.round((lat - refLat) / cellLat);
  return `${cx}:${cy}`;
}

export interface Snap {
  node: number;
  /** metri dalla posizione richiesta al nodo del grafo */
  dist: number;
  lon: number;
  lat: number;
}

/** Aggancia un punto al nodo stradale più vicino entro maxRadius (default 350 m). */
export function snap(graph: Graph, lon: number, lat: number, maxRadiusM = SNAP_RADIUS_M): Snap | null {
  const cosRef = Math.cos((graph.refLat * Math.PI) / 180);
  const metLon = 111320 * cosRef;
  const cx = Math.round((lon - graph.refLon) / graph.cellLon);
  const cy = Math.round((lat - graph.refLat) / graph.cellLat);
  const maxRings = Math.ceil(maxRadiusM / SNAP_GRID_M) + 1;
  let best: Snap | null = null;
  for (let r = 0; r <= maxRings; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (r > 0 && Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const arr = graph.grid.get(`${cx + dx}:${cy + dy}`);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k++) {
          const i = arr[k];
          const d = Math.hypot((graph.lon[i] - lon) * metLon, (graph.lat[i] - lat) * MET_LAT);
          if (d <= maxRadiusM && (!best || d < best.dist || (d === best.dist && i < best.node))) {
            best = { node: i, dist: d, lon: graph.lon[i], lat: graph.lat[i] };
          }
        }
      }
    }
  }
  return best;
}

export interface MatrixOutput {
  snaps: (Snap | null)[];
  /** n*n, metri; NaN se non raggiungibile o punto non agganciato */
  dist: Float64Array;
  /** n*n, secondi già × coef; NaN se non raggiungibile */
  time: Float64Array;
}

/** Matrice tempi (× coef) e distanze tra i punti dati (Dijkstra da ogni punto con heap binario). */
export function matrix(
  graph: Graph,
  points: { lon: number; lat: number }[],
  opts: { coef?: number; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): MatrixOutput {
  const coef = opts.coef ?? 1.15;
  const m = points.length;
  const n = graph.n;
  const snaps: (Snap | null)[] = points.map((p) => snap(graph, p.lon, p.lat));
  const dist = new Float64Array(m * m).fill(NaN);
  const time = new Float64Array(m * m).fill(NaN);
  for (let i = 0; i < m; i++) {
    const si = snaps[i];
    if (si) {
      dist[i * m + i] = 0;
      time[i * m + i] = 0;
    }
  }

  // mappa nodo → indici dei punti agganciati lì
  const targetAt = new Map<number, number[]>();
  snaps.forEach((s, idx) => {
    if (!s) return;
    let arr = targetAt.get(s.node);
    if (!arr) targetAt.set(s.node, (arr = []));
    arr.push(idx);
  });

  const dT = new Float64Array(n);
  const dD = new Float64Array(n);
  const seen = new Uint8Array(n);
  const heapN = new Int32Array(n + 1);
  const heapD = new Float64Array(n + 1);

  for (let src = 0; src < m; src++) {
    if (opts.signal?.aborted) throw new DOMException('annullato', 'AbortError');
    const ss = snaps[src];
    if (!ss) {
      opts.onProgress?.(src + 1, m);
      continue;
    }
    dT.fill(Infinity);
    dD.fill(Infinity);
    seen.fill(0);
    let remaining = 0;
    for (const [node] of targetAt) {
      if (node !== ss.node) remaining++;
    }
    let hs = 0;
    const push = (node: number, d: number) => {
      let i = ++hs;
      while (i > 1) {
        const p = i >> 1;
        if (heapD[p] <= d) break;
        heapN[i] = heapN[p];
        heapD[i] = heapD[p];
        i = p;
      }
      heapN[i] = node;
      heapD[i] = d;
    };
    const pop = () => {
      const topN = heapN[1];
      const topD = heapD[1];
      const lastN = heapN[hs];
      const lastD = heapD[hs];
      hs--;
      if (hs > 0) {
        let i = 1;
        for (;;) {
          let c = i << 1;
          if (c > hs) break;
          if (c + 1 <= hs && heapD[c + 1] < heapD[c]) c++;
          if (heapD[c] >= lastD) break;
          heapN[i] = heapN[c];
          heapD[i] = heapD[c];
          i = c;
        }
        heapN[i] = lastN;
        heapD[i] = lastD;
      }
      return [topN, topD] as const;
    };
    dT[ss.node] = 0;
    dD[ss.node] = 0;
    push(ss.node, 0);
    while (hs > 0) {
      const [u, du] = pop();
      if (seen[u]) continue;
      seen[u] = 1;
      if (targetAt.has(u) && u !== ss.node) {
        remaining--;
        if (remaining <= 0) break;
      }
      const startE = graph.offsets[u];
      const endE = graph.offsets[u + 1];
      for (let e = startE; e < endE; e++) {
        const v = graph.to[e];
        if (seen[v]) continue;
        const nd = du + graph.time[e];
        if (nd < dT[v]) {
          dT[v] = nd;
          dD[v] = dD[u] + graph.dist[e];
          push(v, nd);
        }
      }
    }
    for (const [node, idxs] of targetAt) {
      for (const j of idxs) {
        if (Number.isFinite(dT[node])) {
          time[src * m + j] = dT[node] * coef;
          dist[src * m + j] = dD[node];
        }
      }
    }
    opts.onProgress?.(src + 1, m);
  }
  return { snaps, dist, time };
}

export interface PathsOutput {
  /** coppie lon,lat interleaved per ogni gamba */
  coords: Float64Array;
  /** offset in coppie (non in float): offsets[i]..offsets[i+1]-1 è la gamba i */
  offsets: Uint32Array;
}

/** Ricostruisce la geometria stradale di un elenco di gambe (indici dei punti dell'ultima matrix). */
export function computePaths(
  graph: Graph,
  snaps: (Snap | null)[],
  legs: { from: number; to: number }[],
  opts: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): PathsOutput {
  const groups = new Map<number, number[]>();
  legs.forEach((lg, i) => {
    let arr = groups.get(lg.from);
    if (!arr) groups.set(lg.from, (arr = []));
    arr.push(i);
  });
  const paths: [number, number][][] = legs.map(() => []);
  const n = graph.n;
  const dT = new Float64Array(n);
  const prev = new Int32Array(n);
  const seen = new Uint8Array(n);
  const heapN = new Int32Array(n + 1);
  const heapD = new Float64Array(n + 1);
  const coordOf = (node: number): [number, number] => [
    Math.round(graph.lon[node] * 1e6) / 1e6,
    Math.round(graph.lat[node] * 1e6) / 1e6,
  ];
  let groupDone = 0;
  for (const [fromIdx, legIdxs] of groups) {
    if (opts.signal?.aborted) throw new DOMException('annullato', 'AbortError');
    const ss = snaps[fromIdx];
    if (!ss) {
      groupDone++;
      opts.onProgress?.(groupDone, groups.size);
      continue;
    }
    // nodi target di questo gruppo
    const targets = new Map<number, number[]>();
    for (const li of legIdxs) {
      const ts = snaps[legs[li].to];
      if (!ts) continue;
      if (ts.node === ss.node) {
        paths[li] = [coordOf(ss.node)];
        continue;
      }
      let arr = targets.get(ts.node);
      if (!arr) targets.set(ts.node, (arr = []));
      arr.push(li);
    }
    if (!targets.size) {
      groupDone++;
      opts.onProgress?.(groupDone, groups.size);
      continue;
    }
    dT.fill(Infinity);
    prev.fill(-1);
    seen.fill(0);
    let hs = 0;
    const push = (node: number, d: number) => {
      let i = ++hs;
      while (i > 1) {
        const p = i >> 1;
        if (heapD[p] <= d) break;
        heapN[i] = heapN[p];
        heapD[i] = heapD[p];
        i = p;
      }
      heapN[i] = node;
      heapD[i] = d;
    };
    const pop = () => {
      const topN = heapN[1];
      const topD = heapD[1];
      const lastN = heapN[hs];
      const lastD = heapD[hs];
      hs--;
      if (hs > 0) {
        let i = 1;
        for (;;) {
          let c = i << 1;
          if (c > hs) break;
          if (c + 1 <= hs && heapD[c + 1] < heapD[c]) c++;
          if (heapD[c] >= lastD) break;
          heapN[i] = heapN[c];
          heapD[i] = heapD[c];
          i = c;
        }
        heapN[i] = lastN;
        heapD[i] = lastD;
      }
      return [topN, topD] as const;
    };
    dT[ss.node] = 0;
    push(ss.node, 0);
    const pending = new Set(targets.keys());
    while (hs > 0 && pending.size > 0) {
      const [u, du] = pop();
      if (seen[u]) continue;
      seen[u] = 1;
      if (pending.has(u)) {
        pending.delete(u);
        if (pending.size === 0) break;
      }
      const startE = graph.offsets[u];
      const endE = graph.offsets[u + 1];
      for (let e = startE; e < endE; e++) {
        const v = graph.to[e];
        if (seen[v]) continue;
        const nd = du + graph.time[e];
        if (nd < dT[v]) {
          dT[v] = nd;
          prev[v] = u;
          push(v, nd);
        }
      }
    }
    for (const [node, lidxs] of targets) {
      if (!Number.isFinite(dT[node])) continue;
      const seq: number[] = [];
      let cur = node;
      let guard = 0;
      while (cur !== -1 && guard++ < n) {
        seq.push(cur);
        if (cur === ss.node) break;
        cur = prev[cur];
      }
      if (seq[seq.length - 1] !== ss.node) continue;
      seq.reverse();
      const coords = seq.map(coordOf);
      for (const li of lidxs) paths[li] = coords;
    }
    groupDone++;
    opts.onProgress?.(groupDone, groups.size);
  }
  let totalPts = 0;
  for (const p of paths) totalPts += p.length;
  const coords = new Float64Array(totalPts * 2);
  const offsets = new Uint32Array(legs.length + 1);
  let k = 0;
  for (let i = 0; i < legs.length; i++) {
    offsets[i] = k;
    for (const [lon, lat] of paths[i]) {
      coords[k * 2] = lon;
      coords[k * 2 + 1] = lat;
      k++;
    }
  }
  offsets[legs.length] = k;
  return { coords, offsets };
}

/** Espande un bbox di ~3 km. */
export function expandBBox(bbox: BBox, meters = 3000): BBox {
  const latMid = (bbox[1] + bbox[3]) / 2;
  const dLat = meters / MET_LAT;
  const dLon = meters / (111320 * Math.cos((latMid * Math.PI) / 180));
  return [bbox[0] - dLon, bbox[1] - dLat, bbox[2] + dLon, bbox[3] + dLat];
}

/** Legge le tile z15 del layer roads dal PMTiles e costruisce il grafo. */
export async function buildGraphFromPmtiles(
  pm: PMTiles,
  bbox: BBox,
  opts: { onProgress?: (p: NetProgress) => void; expandM?: number; signal?: AbortSignal } = {},
): Promise<Graph> {
  return buildGraphFromPmtilesList([pm], bbox, opts);
}

/** Come buildGraphFromPmtiles ma su più archivi (aree diverse): le tile si sommano, i doppioni si scartano. */
export async function buildGraphFromPmtilesList(
  pms: PMTiles[],
  bbox: BBox,
  opts: { onProgress?: (p: NetProgress) => void; expandM?: number; signal?: AbortSignal } = {},
): Promise<Graph> {
  const b = expandBBox(bbox, opts.expandM ?? 3000);
  const x0 = lon2x(b[0]), x1 = lon2x(b[2]);
  const y0 = lat2y(b[3]), y1 = lat2y(b[1]);
  const total = (x1 - x0 + 1) * (y1 - y0 + 1);
  const segs: RoadSeg[] = [];
  const seen = new Set<string>();
  let done = 0;
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (const pm of pms) {
        if (opts.signal?.aborted) throw new DOMException('annullato', 'AbortError');
        const tk = x + '/' + y;
        if (seen.has(tk)) continue;
        const tile = await pm.getZxy(ZOOM, x, y, opts.signal);
        if (tile?.data) {
          seen.add(tk);
          try {
            segs.push(...decodeRoadsTile(tile.data, ZOOM, x, y));
          } catch {
            /* tile corrotta: ignora */
          }
        }
      }
      done++;
      if (done % 25 === 0 || done === total) opts.onProgress?.({ phase: 'tiles', done, total });
    }
  }
  opts.onProgress?.({ phase: 'graph', done: 0, total: segs.length });
  const refLat = (bbox[1] + bbox[3]) / 2;
  const refLon = (bbox[0] + bbox[2]) / 2;
  const g = buildGraph(segs, refLat, refLon);
  opts.onProgress?.({ phase: 'graph', done: 1, total: 1 });
  return g;
}

export async function loadGraphFromUrl(
  url: string,
  bbox: BBox,
  opts: { onProgress?: (p: NetProgress) => void; expandM?: number; signal?: AbortSignal } = {},
): Promise<Graph> {
  const pm = new PMTiles(new FetchSource(url));
  return buildGraphFromPmtiles(pm, bbox, opts);
}

/** Carica il grafo stradale da più PMTiles (aree selezionate) e lo unisce in un unico grafo. */
export async function loadGraphFromUrls(
  urls: string[],
  bbox: BBox,
  opts: { onProgress?: (p: NetProgress) => void; expandM?: number; signal?: AbortSignal } = {},
): Promise<Graph> {
  if (!urls.length) throw new Error('nessuna mappa disponibile');
  if (urls.length === 1) return loadGraphFromUrl(urls[0], bbox, opts);
  const pms = urls.map((u) => new PMTiles(new FetchSource(u)));
  return buildGraphFromPmtilesList(pms, bbox, opts);
}

/** Come loadGraphFromUrl ma da un file locale (Node / test). */
export async function loadGraphFromFile(
  bytes: Uint8Array,
  bbox: BBox,
  opts: { onProgress?: (p: NetProgress) => void; expandM?: number; signal?: AbortSignal } = {},
): Promise<Graph> {
  const blob = new Blob([bytes as unknown as BlobPart]);
  const pm = new PMTiles(new FileSource(blob as unknown as File));
  return buildGraphFromPmtiles(pm, bbox, opts);
}

// ---- sessione worker: carica il grafo una volta, poi matrix e paths ----
export interface NetSessionOptions {
  mapUrl?: string;
  /** più mappe (una per area): le tile vengono unite nello stesso grafo */
  mapUrls?: string[];
  bbox: BBox;
  onProgress?: (p: NetProgress) => void;
  signal?: AbortSignal;
}

/** Sessione sul worker del grafo: load → matrix → paths (riusata per le correzioni manuali). */
export class NetSession {
  private worker: Worker;
  private reqId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private readyResolve?: () => void;
  private readyReject?: (e: unknown) => void;
  readonly ready: Promise<void>;
  private onProgress?: (p: NetProgress) => void;
  private onAbort?: () => void;
  private signal?: AbortSignal;
  private closed = false;

  constructor(opts: NetSessionOptions) {
    this.onProgress = opts.onProgress;
    this.signal = opts.signal;
    this.worker = new Worker(new URL('./net.worker.ts', import.meta.url), { type: 'module' });
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.onAbort = () => {
      this.failAll(new DOMException('annullato', 'AbortError'));
      this.terminate();
    };
    if (this.signal?.aborted) {
      this.onAbort();
      return;
    }
    this.signal?.addEventListener('abort', this.onAbort, { once: true });
    this.worker.onerror = (e) => this.failAll(new Error(e.message || 'errore nel worker del grafo'));
    this.worker.onmessage = (ev: MessageEvent) => {
      const m = ev.data as
        | { type: 'progress'; progress: NetProgress }
        | { type: 'ready'; nodes: number }
        | { type: 'matrix'; id: number; snaps: (Snap | null)[]; dist: ArrayBuffer; time: ArrayBuffer }
        | { type: 'paths'; id: number; offsets: ArrayBuffer; coords: ArrayBuffer }
        | { type: 'error'; id?: number; message: string };
      if (m.type === 'progress') {
        this.onProgress?.(m.progress);
      } else if (m.type === 'ready') {
        this.readyResolve?.();
      } else if (m.type === 'matrix') {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        p.resolve({ snaps: m.snaps, dist: new Float64Array(m.dist), time: new Float64Array(m.time) } satisfies MatrixOutput);
      } else if (m.type === 'paths') {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        p.resolve({ offsets: new Uint32Array(m.offsets), coords: new Float64Array(m.coords) } satisfies PathsOutput);
      } else if (m.type === 'error') {
        const err = new Error(m.message);
        if (m.id != null) {
          const p = this.pending.get(m.id);
          if (p) {
            this.pending.delete(m.id);
            p.reject(err);
          }
        } else {
          this.failAll(err);
        }
      }
    };
    this.onProgress?.({ phase: 'tiles', done: 0, total: 1 });
    const urls = opts.mapUrls?.length ? opts.mapUrls : opts.mapUrl ? [opts.mapUrl] : [];
    this.worker.postMessage({ type: 'load', urls, bbox: opts.bbox });
  }

  private request<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    if (this.closed) return Promise.reject(new DOMException('annullato', 'AbortError'));
    const id = this.reqId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  async matrix(points: { lat: number; lon: number }[], coef: number): Promise<MatrixOutput> {
    await this.ready;
    return this.request<MatrixOutput>({ type: 'matrix', points, coef });
  }

  async paths(legs: { from: number; to: number }[]): Promise<PathsOutput> {
    await this.ready;
    return this.request<PathsOutput>({ type: 'paths', legs });
  }

  private failAll(err: unknown): void {
    this.readyReject?.(err);
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  terminate(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener('abort', this.onAbort!);
    try {
      this.worker.terminate();
    } catch {
      /* ignore */
    }
    this.failAll(new DOMException('annullato', 'AbortError'));
  }
}
