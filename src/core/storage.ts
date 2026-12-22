// Persistenza locale: configurazione, mappature, cache geocoding (solo coordinate), scenari.
// Nessun nome bambino viene scritto in localStorage/IndexedDB.
import { norm, normNum } from './norm.mjs';
import type { School, SolveParams, Vehicle } from './types';
import type { Mapping } from './importer';

const PREFIX = 'scuolabus.';
const K = {
  config: `${PREFIX}config`,
  geocache: `${PREFIX}geocache`,
  mappings: `${PREFIX}mappings`,
  draft: `${PREFIX}bozza`,
} as const;

function store(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string, fallback: T): T {
  const s = store();
  if (!s) return fallback;
  try {
    const raw = s.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  const s = store();
  if (!s) return;
  try {
    s.setItem(key, JSON.stringify(value));
  } catch {
    /* quota piena / storage disabilitato */
  }
}

// ---- cache geocoding: chiave = indirizzo normalizzato, valore = [lat, lon] ----
export type GeoCache = Record<string, [number, number]>;

export function geoKey(street: string, num: string, city: string): string {
  return `${norm(street)}|${normNum(num)}|${norm(city)}`;
}

export function loadGeocache(): GeoCache {
  return readJson<GeoCache>(K.geocache, {});
}

export function saveGeocacheEntry(key: string, lat: number, lon: number): void {
  const cache = loadGeocache();
  cache[key] = [+lat.toFixed(7), +lon.toFixed(7)];
  writeJson(K.geocache, cache);
}

export function clearGeocache(): void {
  const s = store();
  try {
    s?.removeItem(K.geocache);
  } catch {
    /* ignore */
  }
}

// ---- configurazione (senza nomi) ----
export interface StoredConfig {
  regionId?: string;
  vehicles?: Vehicle[];
  school?: School;
  params?: SolveParams;
  mapping?: Mapping;
}

export function loadConfig(): StoredConfig {
  return readJson<StoredConfig>(K.config, {});
}

export function saveConfig(cfg: StoredConfig): void {
  writeJson(K.config, cfg);
}

// ---- preset di mappatura colonne ----
export type MappingPresets = Record<string, { headers: string[]; mapping: Mapping }>;

export function loadMappingPresets(): MappingPresets {
  return readJson<MappingPresets>(K.mappings, {});
}

export function saveMappingPreset(name: string, headers: string[], mapping: Mapping): MappingPresets {
  const all = loadMappingPresets();
  all[name] = { headers, mapping };
  writeJson(K.mappings, all);
  return all;
}

export function deleteMappingPreset(name: string): MappingPresets {
  const all = loadMappingPresets();
  delete all[name];
  writeJson(K.mappings, all);
  return all;
}

// ---- bozza di lavoro tra i reload: tappe con conteggi, veicoli, scuola, parametri (senza nomi) ----
export interface DraftStop {
  id: string;
  label: string;
  lat: number;
  lon: number;
  seats: number;
  wc: number;
}

export interface Draft {
  regionId?: string;
  direction: 'andata' | 'ritorno';
  stops: DraftStop[];
  school?: School;
  vehicles?: Vehicle[];
  params?: SolveParams;
  updatedAt?: string;
}

export function saveDraft(draft: Draft): void {
  writeJson(K.draft, { ...draft, updatedAt: new Date().toISOString() });
}

export function loadDraft(): Draft | null {
  return readJson<Draft | null>(K.draft, null);
}

export function clearDraft(): void {
  try {
    store()?.removeItem(K.draft);
  } catch {
    /* ignore */
  }
}

/** Ispeziona tutte le chiavi `scuolabus.*` (serve ai test e alla pagina privacy). */
export function listLocalKeys(): string[] {
  const s = store();
  if (!s) return [];
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k && k.startsWith(PREFIX)) out.push(k);
  }
  return out.sort();
}
