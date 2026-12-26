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
} as const;

/** Chiave della vecchia bozza di lavoro (rimossa: salvava indirizzi e conteggi in chiaro). */
const LEGACY_DRAFT_KEY = `${PREFIX}bozza`;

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

export function removeGeocacheEntry(key: string): void {
  const cache = loadGeocache();
  if (!(key in cache)) return;
  delete cache[key];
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
  /** aree selezionate (la prima è quella principale: mappa e caricamento base) */
  regionIds?: string[];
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

/** Rimuove la bozza salvata dalle versioni precedenti (all'avvio). */
export function clearLegacyLocalData(): void {
  try {
    store()?.removeItem(LEGACY_DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

/** Cancella tutte le chiavi `scuolabus.*` (config, preset, cache indirizzi e bozza legacy). */
export function clearAllLocalData(): void {
  const s = store();
  if (!s) return;
  try {
    for (const k of listLocalKeys()) s.removeItem(k);
    s.removeItem(LEGACY_DRAFT_KEY);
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
