// Manifest delle aree dati (public/data/regions.json) e risoluzione URL (stessa origine o release).

export interface RegionInfo {
  id: string;
  nome: string;
  bbox: [number, number, number, number];
  addr: string;
  map: string;
  minzoom?: number;
  maxzoom?: number;
  build: string;
  civici: number;
  quotaVia: number;
  /** impronte SHA-256 (esadecimale) dei due file, scritte da build.mjs */
  addrSha256?: string;
  mapSha256?: string;
}

export interface RegionsManifest {
  regioni: RegionInfo[];
}

/** bbox che contiene tutte le aree indicate: [minLon, minLat, maxLon, maxLat]. */
export function unionBbox(regions: RegionInfo[]): [number, number, number, number] {
  if (!regions.length) return [0, 0, 0, 0];
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const r of regions) {
    minLon = Math.min(minLon, r.bbox[0]);
    minLat = Math.min(minLat, r.bbox[1]);
    maxLon = Math.max(maxLon, r.bbox[2]);
    maxLat = Math.max(maxLat, r.bbox[3]);
  }
  return [minLon, minLat, maxLon, maxLat];
}

const BASE = import.meta.env.BASE_URL || '/';

/** Risolve un URL del manifest: solo file sulla stessa origine, sotto la base dell'app. */
export function dataUrl(url: string): string {
  const base = BASE.endsWith('/') ? BASE : `${BASE}/`;
  return `${base}${url.replace(/^(\.\/|\/)+/, '')}`;
}

export async function loadRegions(fetchImpl: typeof fetch = fetch): Promise<RegionInfo[]> {
  const res = await fetchImpl(dataUrl('data/regions.json'));
  if (!res.ok) throw new Error(`Manifest delle aree non disponibile (${res.status})`);
  const json = (await res.json()) as RegionsManifest;
  return Array.isArray(json.regioni) ? json.regioni : [];
}
