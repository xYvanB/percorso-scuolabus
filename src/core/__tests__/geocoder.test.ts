import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs, { type SqlJsStatic } from 'sql.js-fts5';
import { Geocoder, MultiGeocoder, addressKey, parseQuery } from '../geocoder';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const FIXTURE = path.join(HERE, 'fixtures/addr-test.sqlite');

let SQL: SqlJsStatic;
let geo: Geocoder;

beforeAll(async () => {
  const wasm = fs.readFileSync(path.join(ROOT, 'node_modules/sql.js-fts5/dist/sql-wasm.wasm'));
  SQL = await initSqlJs({ wasmBinary: wasm });
  geo = Geocoder.fromBytes(new Uint8Array(fs.readFileSync(FIXTURE)), SQL);
});

afterAll(() => geo?.close());

describe('Geocoder.find() su fixture finto', () => {
  it('match esatto via+civico → trovato con conf 1', () => {
    const r = geo.find({ street: 'Via Prova', num: '12/A', city: 'Borgo Prova' });
    expect(r.status).toBe('found');
    expect(r.conf).toBe(1);
    expect(r.best?.street).toBe('via prova');
    expect(r.best?.num).toBe('12a');
    expect(r.best?.city).toBe('Borgo Prova');
    expect(r.best?.lat).toBeCloseTo(45.502, 3);
  });

  it('accetta abbreviazioni e "12 bis"', () => {
    const r = geo.find({ street: 'v. Prova', num: '12 bis', city: 'Borgo Prova' });
    expect(r.status).toBe('found');
    expect(r.best?.num).toBe('12bis');
    const p = geo.find({ street: 'P.za della Vittoria', num: '1', city: 'Borgo Prova' });
    expect(p.status).toBe('found');
    expect(p.best?.street).toBe('piazza della vittoria');
  });

  it('sceglie il comune giusto quando la via esiste in due comuni', () => {
    const a = geo.find({ street: 'Via Prova', num: '3', city: 'Borgo Prova' });
    const b = geo.find({ street: 'Via Prova', num: '3', city: 'Valle Finta' });
    expect(a.best?.city).toBe('Borgo Prova');
    expect(b.best?.city).toBe('Valle Finta');
    expect(a.best?.lat).not.toBeCloseTo(b.best!.lat, 2);
  });

  it('refuso lieve sulla via → trovato con conf >= 0.85', () => {
    const r = geo.find('Via Provaa 12/A');
    expect(r.status).toBe('found');
    expect(r.conf).toBeGreaterThanOrEqual(0.85);
  });

  it('civico sbagliato → mai "trovato" (dubbio o non trovato)', () => {
    const r = geo.find({ street: 'Via Prova', num: '999', city: 'Borgo Prova' });
    expect(r.status).not.toBe('found');
    expect(r.conf).toBeLessThan(0.85);
  });

  it('via inesistente → non_trovato', () => {
    const r = geo.find('Via completamente inesistente 5');
    expect(r.status).toBe('non_trovato');
    expect(r.best).toBeNull();
  });

  it('via senza civico → trovato 0.90', () => {
    const r = geo.find({ street: 'Via Galileo Galilei', city: 'Borgo Prova' });
    expect(r.status).toBe('found');
    expect(r.conf).toBeCloseTo(0.93, 2);
  });

  it('ambiguità tra comuni senza comune indicato → dubbio, non trovato', () => {
    const r = geo.find('Via Roma 1');
    expect(r.candidates.length).toBeGreaterThanOrEqual(2);
    expect(r.status).toBe('dubbio');
  });

  it('query vuota → non_trovato senza errori', () => {
    expect(geo.find('').status).toBe('non_trovato');
    expect(geo.find({ street: '', num: '' }).status).toBe('non_trovato');
  });

  it('suggest(): indirizzi con civico e strade per la ricerca sulla mappa', () => {
    const a = geo.suggest('Via Prova 12/A');
    expect(a[0].kind).toBe('address');
    expect(a[0].label).toBe('Via Prova 12a, Borgo Prova');
    const st = geo.suggest('Via Galilei');
    expect(st.some((x) => x.kind === 'street' && x.street === 'via galileo galilei' && x.city === 'Borgo Prova')).toBe(true);
    const filt = geo.suggest('Via Roma, Valle Finta');
    expect(filt.length).toBeGreaterThan(0);
    expect(filt.every((x) => x.city === 'Valle Finta')).toBe(true);
    expect(geo.suggest('')).toEqual([]);
    expect(geo.suggest('Piazza della Vittoria').some((x) => x.kind === 'street')).toBe(true);
    // la query parziale con la lettera «s» non deve spaccare i token (split su \s+)
    expect(geo.suggest('Strada Molino').some((x) => x.kind === 'street' && x.street === 'strada del molino')).toBe(true);
  });

  it('comune sbagliato: non dichiara trovato un indirizzo esatto altrove', () => {
    const bad = geo.find({ street: 'Via Prova', num: '12/A', city: 'Comune Inesistente' });
    expect(bad.status).toBe('dubbio');
    expect(bad.conf).toBeLessThan(0.85);
    // il comune indicato ma distante (altra città del fixture) declassa a dubbio
    const far = geo.find({ street: 'Piazza della Vittoria', num: '1', city: 'Valle Finta' });
    expect(far.status).not.toBe('found');
  });

  it('suggest() con località: propone il luogo e non svuota la lista', () => {
    const s = geo.suggest('Via Prova 12/A, Borgo Prova');
    expect(s[0].kind).toBe('address');
    const p = geo.suggest('Borgo Prova');
    expect(p.length).toBeGreaterThan(0);
    expect(p[0].kind).toBe('place');
    expect(p[0].label).toContain('Borgo Prova');
  });

  it('addressKey e parseQuery: solo indirizzo normalizzato, niente nomi', () => {
    expect(addressKey({ street: 'Via Prova', num: '12/A', city: 'Borgo Prova' })).toBe('via prova|12a|borgo prova');
    expect(parseQuery('Via Roma 12, Biella')).toEqual({ street: 'Via Roma', num: '12', city: 'Biella', cap: '' });
    expect(parseQuery('Via Roma 12, 00011 Borgo Prova')).toEqual({
      street: 'Via Roma',
      num: '12',
      city: 'Borgo Prova',
      cap: '00011',
    });
    expect(parseQuery({ street: 'Via Roma', num: '12', city: 'Biella', cap: '13900' }).cap).toBe('13900');
    const r = geo.find('Via Roma 1, Valle Finta');
    expect(r.best?.city).toBe('Valle Finta');
  });

  it('CAP: coerente premia, CAP di un altro comune declassa a «da confermare»', () => {
    // nel fixture Borgo Prova ha CAP 00011, Valle Finta 00022
    const ok = geo.find({ street: 'Via Prova', num: '3', city: 'Borgo Prova', cap: '00011' });
    expect(ok.status).toBe('found');
    expect(ok.conf).toBe(1);
    const wrong = geo.find({ street: 'Via Prova', num: '3', city: 'Borgo Prova', cap: '00022' });
    expect(wrong.status).toBe('dubbio');
    expect(wrong.conf).toBeLessThan(0.85);
    expect(wrong.best?.city).toBe('Borgo Prova');
    // con il CAP giusto si sceglie il comune giusto anche senza comune scritto
    const byCap = geo.find('Via Prova 3, 00022 Valle Finta');
    expect(byCap.status).toBe('found');
    expect(byCap.best?.city).toBe('Valle Finta');
    // CAP assente o placeholder: nessun effetto
    expect(geo.find({ street: 'Via Prova', num: '3', city: 'Borgo Prova', cap: '' }).status).toBe('found');
    expect(geo.find({ street: 'Via Prova', num: '3', city: 'Borgo Prova', cap: '00000' }).status).toBe('found');
    // la cache distingue query con CAP diverso
    expect(geo.find({ street: 'Via Prova', num: '3', city: 'Borgo Prova', cap: '00011' }).status).toBe('found');
  });
});

describe('MultiGeocoder (più aree insieme)', () => {
  it('unisce i risultati di più indici senza duplicare i candidati', () => {
    const a = Geocoder.fromBytes(new Uint8Array(fs.readFileSync(FIXTURE)), SQL);
    const b = Geocoder.fromBytes(new Uint8Array(fs.readFileSync(FIXTURE)), SQL);
    const multi = new MultiGeocoder([a, b]);
    const r = multi.find({ street: 'Via Prova', num: '12/A', city: 'Borgo Prova' });
    expect(r.status).toBe('found');
    expect(r.conf).toBe(1);
    expect(r.best?.street).toBe('via prova');
    // stesso indirizzo presente nei due indici: un solo candidato
    const dup = r.candidates.filter((c) => c.street === 'via prova' && c.num === '12a' && c.city === 'Borgo Prova');
    expect(dup).toHaveLength(1);
    expect(multi.suggest('Via Prova 12/A', 8)[0].kind).toBe('address');
    const s = multi.suggest('Via Galilei', 8);
    expect(s.filter((x) => x.street === 'via galileo galilei')).toHaveLength(1);
    expect(multi.find('Via completamente inesistente 5').status).toBe('non_trovato');
    expect(multi.size).toBe(a.size + b.size);
  });
});

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/regions.json'), 'utf8')) as {
  regioni: { id: string; addr: string }[];
};
const REAL_DB = path.join(ROOT, 'public/data', manifest.regioni[0].addr.replace(/^data\//, '').replace(/\.gz$/, ''));
const SAMPLE = path.join(ROOT, 'public/data', `prova-30-${manifest.regioni[0].id}.json`);
const hasReal = fs.existsSync(REAL_DB) && fs.existsSync(SAMPLE);

describe.skipIf(!hasReal)('Geocoder.find() su dataset reale (30 indirizzi campione dell area)', () => {
  it('ne trova almeno 28 su 30 entro 60 m dalle coordinate attese', () => {
    const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')) as {
      righe: { via: string; civico: string; comune: string; atteso: { lat: number; lon: number } }[];
    };
    const g = Geocoder.fromBytes(new Uint8Array(fs.readFileSync(REAL_DB)), SQL);
    let found = 0;
    let near = 0;
    for (const row of sample.righe) {
      const r = g.find({ street: row.via, num: row.civico, city: row.comune });
      if (r.status === 'found') found++;
      if (r.best && r.status !== 'non_trovato') {
        const dLat = Math.abs(r.best.lat - row.atteso.lat) * 111320;
        const dLon = Math.abs(r.best.lon - row.atteso.lon) * 111320 * Math.cos((row.atteso.lat * Math.PI) / 180);
        if (Math.hypot(dLat, dLon) < 60) near++;
      }
    }
    expect(found).toBeGreaterThanOrEqual(28);
    expect(near).toBeGreaterThanOrEqual(28);
    g.close();
  });

  it('dataset reale: «Piazza Matteotti 32, Bazzano» non viene spacciato per Ciano d’Enza', () => {
    // la via esiste solo a Ciano d'Enza (Canossa), ~4 km da Bazzano (Neviano): resta dubbio,
    // con il centro di Bazzano come candidato per posizionarlo e Ciano solo come alternativa
    const g = Geocoder.fromBytes(new Uint8Array(fs.readFileSync(REAL_DB)), SQL);
    const r = g.find({ street: 'Piazza Matteotti', num: '32', city: 'Bazzano' });
    expect(r.status).toBe('dubbio');
    expect(r.best?.city).toBe('Bazzano');
    expect(r.best?.lat).toBeCloseTo(44.571, 2);
    const ciano = r.candidates.find((c) => c.street === 'piazza matteotti' && c.num === '32');
    expect(ciano?.city).toBe("Ciano d'Enza");
    expect(ciano!.conf).toBeLessThan(0.85);
    // senza il comune sbagliato, Ciano d'Enza resta un match pieno
    const ok = g.find({ street: 'Piazza Matteotti', num: '32', city: "Ciano d'Enza" });
    expect(ok.status).toBe('found');
    expect(ok.conf).toBe(1);
    g.close();
  });

  it('dataset reale: «Bazzano» come frazione tollera i civici della zona (Castione de’ Baratti)', () => {
    const g = Geocoder.fromBytes(new Uint8Array(fs.readFileSync(REAL_DB)), SQL);
    const r = g.find({ street: 'Strada dei Baratti', num: '1', city: 'Bazzano' });
    expect(r.status).toBe('found');
    expect(r.best?.lat).toBeCloseTo(44.6003, 3);
    // ma un civico in un altro paese lontano resta dubbio
    const far = g.find({ street: 'Piazza Matteotti', num: '3', city: 'Bazzano' });
    expect(far.status).toBe('dubbio');
    expect(far.best?.city).toBe('Bazzano');
    g.close();
  });
});
