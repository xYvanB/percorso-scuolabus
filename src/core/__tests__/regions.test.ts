import { describe, it, expect } from 'vitest';
import { assetUrl, dataUrl } from '../regions';

// La base di GitHub Pages arriva da BASE_PATH senza slash finale: ogni URL costruito a mano
// deve metterlo, altrimenti si ottiene `/percorso-scuolabusmaplibre-gl-worker.mjs` (404).
describe('assetUrl / dataUrl: base dell\'app con o senza slash finale', () => {
  it('aggiunge lo slash mancante alla base', () => {
    expect(assetUrl('maplibre-gl-worker.mjs', '/percorso-scuolabus')).toBe('/percorso-scuolabus/maplibre-gl-worker.mjs');
    expect(assetUrl('data/regions.json', '/percorso-scuolabus')).toBe('/percorso-scuolabus/data/regions.json');
  });

  it('non raddoppia lo slash se c\'è già', () => {
    expect(assetUrl('maplibre-gl-worker.mjs', '/percorso-scuolabus/')).toBe('/percorso-scuolabus/maplibre-gl-worker.mjs');
    expect(assetUrl('data/regions.json', '/percorso-scuolabus/')).toBe('/percorso-scuolabus/data/regions.json');
  });

  it('base radice e percorsi con ./ o / iniziali', () => {
    expect(assetUrl('data/regions.json', '/')).toBe('/data/regions.json');
    expect(assetUrl('./data/regions.json', '/')).toBe('/data/regions.json');
    expect(assetUrl('/data/regions.json', '/percorso-scuolabus')).toBe('/percorso-scuolabus/data/regions.json');
  });

  it('dataUrl segue la base di build (qui "/" nei test, "/percorso-scuolabus" in CI)', () => {
    expect(dataUrl('data/regions.json')).toBe(assetUrl('data/regions.json'));
  });
});
