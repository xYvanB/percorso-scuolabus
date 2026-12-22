import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearGeocache,
  geoKey,
  loadConfig,
  loadGeocache,
  loadMappingPresets,
  saveConfig,
  saveDraft,
  loadDraft,
  saveGeocacheEntry,
  saveMappingPreset,
  listLocalKeys,
} from '../storage';
import { DEFAULT_PARAMS } from '../types';

class MemStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = new MemStorage() as unknown as Storage;
});

describe('storage: nessun dato personale in cache condivise', () => {
  it('la cache geocoding contiene solo indirizzo normalizzato → coordinate', () => {
    const key = geoKey('Via Prova', '12/A', 'Borgo Prova');
    expect(key).toBe('via prova|12a|borgo prova');
    saveGeocacheEntry(key, 45.50123456, 7.90123456);
    const cache = loadGeocache();
    expect(Object.keys(cache)).toEqual(['via prova|12a|borgo prova']);
    expect(cache[key]).toEqual([45.5012346, 7.9012346]);
    const raw = localStorage.getItem('scuolabus.geocache')!;
    expect(raw).not.toMatch(/Mario|Rossi|Bambino/i);
    expect(raw).toContain('via prova|12a');
    clearGeocache();
    expect(loadGeocache()).toEqual({});
  });

  it('config, preset e bozza si salvano e rileggono senza nomi', () => {
    saveConfig({ regionId: 'neviano', params: DEFAULT_PARAMS });
    expect(loadConfig().regionId).toBe('neviano');
    saveMappingPreset('Comune 2026', ['Nome', 'Via'], { nome: 0, via: 1 });
    expect(Object.keys(loadMappingPresets())).toContain('Comune 2026');
    saveDraft({
      regionId: 'neviano',
      direction: 'andata',
      stops: [{ id: 's1', label: 'Via Prova 12', lat: 45.5, lon: 8, seats: 2, wc: 1 }],
    });
    const d = loadDraft()!;
    expect(d.stops[0].seats).toBe(2);
    expect(d.updatedAt).toBeTruthy();
    const all = listLocalKeys();
    expect(all.every((k) => k.startsWith('scuolabus.'))).toBe(true);
    for (const k of all) {
      const v = localStorage.getItem(k) || '';
      expect(v).not.toMatch(/Mario|Rossi/);
    }
  });
});
