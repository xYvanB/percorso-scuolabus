// Persistenza locale: configurazione, mappature, cache geocoding (solo coordinate), scenari.
// Nessun nome bambino viene scritto in localStorage/IndexedDB.
import { norm, normNum } from './norm.mjs';
import { presetHeaders } from './importer';
import type { School, SolveParams, Vehicle } from './types';
import type { Mapping } from './importer';

const PREFIX = 'scuolabus.';
const K = {
  config: `${PREFIX}config`,
  geocache: `${PREFIX}geocache`,
  mappings: `${PREFIX}mappings`,
  remember: `${PREFIX}remember`,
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
// Ci finiscono solo le correzioni scelte a mano/confermate, con scadenza a fine anno scolastico.
export type GeoCache = Record<string, [number, number]>;

interface StoredGeocache {
  v: 2;
  /** epoch ms: dopo questa data la cache si butta (fine anno scolastico) */
  exp: number;
  e: GeoCache;
}

export function geoKey(street: string, num: string, city: string): string {
  return `${norm(street)}|${normNum(num)}|${norm(city)}`;
}

/** Scadenza predefinita: 1º settembre successivo (fine anno scolastico). */
export function cacheExpiry(now: Date = new Date()): number {
  const y = now.getFullYear();
  const sept = new Date(y, 8, 1, 0, 0, 0, 0);
  return (now.getTime() < sept.getTime() ? sept : new Date(y + 1, 8, 1, 0, 0, 0, 0)).getTime();
}

/** Preferenza «ricorda le correzioni su questo computer» (default sì). */
export function rememberCorrections(): boolean {
  const s = store();
  if (!s) return false;
  try {
    return s.getItem(K.remember) !== '0';
  } catch {
    return false;
  }
}

export function setRememberCorrections(on: boolean): void {
  const s = store();
  if (!s) return;
  try {
    if (on) s.removeItem(K.remember);
    else s.setItem(K.remember, '0');
  } catch {
    /* ignore */
  }
}

export function loadGeocache(): GeoCache {
  const s = store();
  if (!s) return {};
  const raw = readJson<unknown>(K.geocache, null);
  if (!raw || typeof raw !== 'object') {
    if (raw !== null) remove(K.geocache);
    return {};
  }
  const obj = raw as Partial<StoredGeocache> & GeoCache;
  // formato vecchio (mappa piatta, senza scadenza): si butta
  if (obj.v !== 2 || typeof obj.exp !== 'number' || !obj.e || typeof obj.e !== 'object') {
    remove(K.geocache);
    return {};
  }
  if (obj.exp <= Date.now()) {
    remove(K.geocache);
    return {};
  }
  const out: GeoCache = {};
  for (const [k, v] of Object.entries(obj.e)) {
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
      out[k] = [v[0], v[1]];
    }
  }
  return out;
}

function remove(key: string): void {
  try {
    store()?.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function saveGeocacheEntry(key: string, lat: number, lon: number): void {
  if (!rememberCorrections()) return;
  const s = store();
  if (!s) return;
  let exp = cacheExpiry();
  try {
    const raw = JSON.parse(s.getItem(K.geocache) || 'null') as Partial<StoredGeocache> | null;
    if (raw && raw.v === 2 && typeof raw.exp === 'number' && raw.exp > Date.now()) exp = raw.exp;
  } catch {
    /* riparte dalla scadenza predefinita */
  }
  const cache = loadGeocache();
  cache[key] = [+lat.toFixed(7), +lon.toFixed(7)];
  const stored: StoredGeocache = { v: 2, exp, e: cache };
  writeJson(K.geocache, stored);
}

export function removeGeocacheEntry(key: string): void {
  const cache = loadGeocache();
  if (!(key in cache)) return;
  delete cache[key];
  const s = store();
  let exp = cacheExpiry();
  try {
    const raw = JSON.parse(s?.getItem(K.geocache) || 'null') as Partial<StoredGeocache> | null;
    if (raw && raw.v === 2 && typeof raw.exp === 'number') exp = raw.exp;
  } catch {
    /* ignore */
  }
  writeJson(K.geocache, { v: 2, exp, e: cache } satisfies StoredGeocache);
}

export function clearGeocache(): void {
  remove(K.geocache);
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

/**
 * Rilegge i preset ripulendo le intestazioni: quelle non riconosciute diventano «Colonna N».
 * Serve anche per i preset salvati prima della correzione (in `scuolabus.mappings` possono
 * essere rimasti dei nomi): se qualcosa cambia, la versione ripulita viene riscritta subito.
 */
export function loadMappingPresets(): MappingPresets {
  const raw = readJson<unknown>(K.mappings, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (raw !== null) remove(K.mappings);
    return {};
  }
  const out: MappingPresets = {};
  let dirty = false;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      dirty = true;
      continue;
    }
    const p = value as Partial<{ headers: unknown; mapping: unknown }>;
    const headers = Array.isArray(p.headers) ? p.headers.map((h) => (typeof h === 'string' ? h : String(h ?? ''))) : [];
    const clean = presetHeaders(headers);
    if (!Array.isArray(p.headers) || clean.some((h, i) => h !== headers[i])) dirty = true;
    const mapping = p.mapping && typeof p.mapping === 'object' && !Array.isArray(p.mapping) ? (p.mapping as Mapping) : {};
    out[name] = { headers: clean, mapping };
  }
  if (dirty) writeJson(K.mappings, out);
  return out;
}

export function saveMappingPreset(name: string, headers: string[], mapping: Mapping): MappingPresets {
  const all = loadMappingPresets();
  all[name] = { headers: presetHeaders(headers), mapping };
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
