import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearAllLocalData,
  clearGeocache,
  clearLegacyLocalData,
  geoKey,
  loadConfig,
  loadGeocache,
  loadMappingPresets,
  removeGeocacheEntry,
  saveConfig,
  saveGeocacheEntry,
  saveMappingPreset,
  setRememberCorrections,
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

  it('removeGeocacheEntry toglie solo la correzione di un indirizzo', () => {
    saveGeocacheEntry('via uno|1|borgo', 45.5, 8.1);
    saveGeocacheEntry('via due|2|borgo', 45.6, 8.2);
    removeGeocacheEntry('via uno|1|borgo');
    const cache = loadGeocache();
    expect(Object.keys(cache)).toEqual(['via due|2|borgo']);
    // chiave inesistente: nessun errore e cache intatta
    removeGeocacheEntry('via tre|3|borgo');
    expect(Object.keys(loadGeocache())).toEqual(['via due|2|borgo']);
  });

  it('config e preset si salvano e rileggono senza nomi', () => {
    saveConfig({ regionId: 'neviano', regionIds: ['neviano', 'traversetolo'], params: DEFAULT_PARAMS });
    expect(loadConfig().regionId).toBe('neviano');
    expect(loadConfig().regionIds).toEqual(['neviano', 'traversetolo']);
    saveMappingPreset('Comune 2026', ['Nome', 'Via'], { nome: 0, via: 1 });
    expect(Object.keys(loadMappingPresets())).toContain('Comune 2026');
    const all = listLocalKeys();
    expect(all.every((k) => k.startsWith('scuolabus.'))).toBe(true);
    expect(all).not.toContain('scuolabus.bozza');
    for (const k of all) {
      const v = localStorage.getItem(k) || '';
      expect(v).not.toMatch(/Mario|Rossi/);
    }
  });

  it('i preset vecchi con nomi nelle intestazioni vengono ripuliti alla lettura', () => {
    // preset salvato prima di presetHeaders(): le intestazioni sono quelle grezze del file
    localStorage.setItem(
      'scuolabus.mappings',
      JSON.stringify({
        Vecchio: { headers: ['ROSSI MARIO', 'Via', 'Comune'], mapping: { nome: 0, via: 1, comune: 2 } },
        Riconosciuto: { headers: [' Nome ', 'Via'], mapping: { nome: 0, via: 1 } },
        Rotto: 'boh',
      }),
    );
    const all = loadMappingPresets();
    expect(Object.keys(all).sort()).toEqual(['Riconosciuto', 'Vecchio']);
    expect(all.Vecchio.headers).toEqual(['Colonna 1', 'Via', 'Comune']);
    expect(all.Vecchio.mapping).toEqual({ nome: 0, via: 1, comune: 2 });
    expect(all.Riconosciuto.headers).toEqual(['Nome', 'Via']);
    // la versione ripulita è già in localStorage: i nomi non restano lì
    const raw = localStorage.getItem('scuolabus.mappings')!;
    expect(raw).not.toMatch(/ROSSI|MARIO/);
    // e rileggere non cambia più nulla (idempotente)
    const again = loadMappingPresets();
    expect(again).toEqual(all);
    expect(localStorage.getItem('scuolabus.mappings')).toBe(raw);
  });

  it('anche saveMappingPreset ripulisce le intestazioni', () => {
    saveMappingPreset('Grezzo', ['Mario Rossi', 'Via'], { nome: 0, via: 1 });
    const raw = localStorage.getItem('scuolabus.mappings')!;
    expect(raw).not.toContain('Mario');
    expect(loadMappingPresets().Grezzo.headers).toEqual(['Colonna 1', 'Via']);
  });

  it('la bozza legacy viene rimossa all’avvio e «cancella tutti i dati locali» svuota scuolabus.*', () => {
    localStorage.setItem('scuolabus.bozza', JSON.stringify({ stops: [{ label: 'Via Prova 12' }] }));
    localStorage.setItem('altro', 'resta');
    clearLegacyLocalData();
    expect(localStorage.getItem('scuolabus.bozza')).toBeNull();
    saveConfig({ regionId: 'neviano' });
    saveGeocacheEntry('via prova|1|borgo prova', 45.5, 8);
    saveMappingPreset('p', ['Nome'], { nome: 0 });
    clearAllLocalData();
    expect(listLocalKeys()).toEqual([]);
    expect(localStorage.getItem('altro')).toBe('resta');
  });
});

describe('cache geocoding con scadenza e preferenza (punto 19)', () => {
  it('scade al 1º settembre e le voci vecchie (mappa piatta) vengono buttate', () => {
    localStorage.setItem('scuolabus.geocache', JSON.stringify({ 'via vecchia|1|borgo': [45.5, 8] }));
    expect(loadGeocache()).toEqual({});
    expect(localStorage.getItem('scuolabus.geocache')).toBeNull();
    saveGeocacheEntry('via nuova|2|borgo', 45.5, 8);
    const raw = JSON.parse(localStorage.getItem('scuolabus.geocache')!);
    expect(raw.v).toBe(2);
    expect(raw.exp).toBeGreaterThan(Date.now());
    // scadenza passata: cache svuotata
    raw.exp = Date.now() - 1000;
    localStorage.setItem('scuolabus.geocache', JSON.stringify(raw));
    expect(loadGeocache()).toEqual({});
  });

  it('con «non ricordare» non salva nulla', () => {
    setRememberCorrections(false);
    saveGeocacheEntry('via prova|1|borgo', 45.5, 8);
    expect(loadGeocache()).toEqual({});
    expect(localStorage.getItem('scuolabus.geocache')).toBeNull();
    setRememberCorrections(true);
    saveGeocacheEntry('via prova|1|borgo', 45.5, 8);
    expect(Object.keys(loadGeocache())).toEqual(['via prova|1|borgo']);
  });
});
