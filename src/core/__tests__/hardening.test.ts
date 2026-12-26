import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readWorkbook, MAX_SHEET_ROWS, MAX_FILE_BYTES } from '../workbook';
import { presetHeaders } from '../importer';
import { parseScenario } from '../export';
import { encryptScenarioText, decryptScenarioText, scenarioTextIsEncrypted, normalizeScenarioPassword } from '../crypto';
import { initials, kidsText, wcKidsText } from '../names';
import { dataUrl } from '../regions';
import { MAX_KIDS, MAX_STOPS, MAX_VEHICLES, MAX_STRING } from '../validate';
import { DEFAULT_PARAMS } from '../types';

function csvBuf(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('prima riga dubbia (fix 10)', () => {
  const casi = [
    'ROSSI MARIO;LOC. CASTELLO;BAZZANO',
    'Rossi;Mario;Castello;Bazzano',
  ];
  for (const riga of casi) {
    it(`«${riga}» resta tra i dati e le colonne sono Colonna N`, () => {
      const wb = readWorkbook(csvBuf(`${riga}\nBianchi Lucia;Via Roma 3;Bazzano`), 'dubbio.csv');
      const sh = wb.sheets[0];
      expect(sh.firstRowGuess).toBe('dubbio');
      expect(sh.headers).toHaveLength(riga.split(';').length);
      expect(sh.rows).toHaveLength(2);
      expect(sh.rows[0][0]).toBe(riga.split(';')[0]);
    });
  }

  it('con «Sì, sono titoli» la prima riga diventa intestazione, ma nel preset restano Colonna N', () => {
    const wb = readWorkbook(csvBuf('Rossi;Mario;Castello;Bazzano\nBianchi;Lucia;Via Roma;3'), 'dubbio.csv', {
      headers: 'yes',
    });
    const sh = wb.sheets[0];
    expect(sh.headers).toEqual(['Rossi', 'Mario', 'Castello', 'Bazzano']);
    expect(sh.rows).toHaveLength(1);
    // il preset non salva nomi: solo le intestazioni riconosciute, le altre «Colonna N»
    expect(presetHeaders(sh.headers)).toEqual(['Colonna 1', 'Colonna 2', 'Colonna 3', 'Colonna 4']);
    expect(presetHeaders(['Nome', 'Via', 'Cognome strano'])).toEqual(['Nome', 'Via', 'Colonna 3']);
  });
});

describe('limiti ai file importati (fix 12)', () => {
  it('file oltre 5 MB rifiutato prima di leggere', () => {
    const huge = new Uint8Array(MAX_FILE_BYTES + 1);
    expect(() => readWorkbook(huge, 'enorme.csv')).toThrow(/troppo grande/);
  });

  it('foglio che dichiara 16 384 colonne si legge in fretta e viene troncato', () => {
    const ws = XLSX.utils.aoa_to_sheet([['nome', 'via'], ['Mario Rossi', 'Via Prova 1']]);
    ws['!ref'] = 'A1:XFD200';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'S');
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const t0 = Date.now();
    const read = readWorkbook(out, 'bomba.xlsx');
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(read.truncated).toBe(true);
    expect(read.sheets[0].headers).toEqual(['nome', 'via']);
    expect(read.sheets[0].rows).toHaveLength(1);
  });

  it('CSV da 200 000 righe non va in stack overflow e si ferma al tetto', () => {
    const csv = ['nome;via', ...Array.from({ length: 200_000 }, () => 'B;V')].join('\n');
    const wb = readWorkbook(csvBuf(csv), 'grande.csv');
    const sh = wb.sheets[0];
    expect(wb.truncated).toBe(true);
    expect(sh.rows.length).toBeLessThanOrEqual(MAX_SHEET_ROWS);
    expect(sh.rows.length).toBeGreaterThan(1000);
  });

  it('scenari con troppi bambini, tappe, veicoli o testi lunghi vengono rifiutati', () => {
    const kid = {
      id: 'k1',
      nome: 'Mario Rossi',
      via: 'Via Prova',
      civico: '1',
      cap: '',
      comune: 'Borgo Prova',
      usaAndata: true,
      usaRitorno: true,
      viaRitorno: 'Via Prova',
      civicoRitorno: '1',
      capRitorno: '',
      comuneRitorno: 'Borgo Prova',
      wc: false,
    };
    const base = {
      versione: 1,
      school: { name: 'Scuola', lat: 45.5, lon: 8 },
      vehicles: [
        {
          id: 'v1',
          name: 'Bus',
          seats: 10,
          wc: 0,
          acc: false,
          depot: { lat: 45.49, lon: 7.99 },
          color: '#1d4ed8',
          forward: true,
          return: true,
        },
      ],
      params: DEFAULT_PARAMS,
      stops: [],
      kids: [kid],
      locks: { andata: {}, ritorno: {} },
    };
    const many = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i));
    expect(() => parseScenario(JSON.stringify({ ...base, kids: many(MAX_KIDS + 1, (i) => ({ ...kid, id: `k${i}` })) }))).toThrow(
      /troppi elementi/,
    );
    expect(() =>
      parseScenario(
        JSON.stringify({
          ...base,
          stops: many(MAX_STOPS + 1, (i) => ({ key: `k${i}`, via: 'Via Prova', civico: '1' })),
        }),
      ),
    ).toThrow(/troppi elementi/);
    expect(() =>
      parseScenario(JSON.stringify({ ...base, vehicles: many(MAX_VEHICLES + 1, (i) => ({ ...base.vehicles[0], id: `v${i}` })) })),
    ).toThrow(/troppi elementi/);
    expect(() => parseScenario(JSON.stringify({ ...base, kids: [{ ...kid, nome: 'x'.repeat(MAX_STRING + 1) }] }))).toThrow(
      /troppo lungo/,
    );
  });
});

describe('scenario cifrato (punto 20)', () => {
  it('cifra e decifra, e senza la password giusta non si apre', async () => {
    const plain = JSON.stringify({ versione: 1, kids: [{ nome: 'Mario Rossi' }] });
    const enc = await encryptScenarioText(plain, 'passera-2026');
    expect(enc).not.toContain('Mario Rossi');
    expect(scenarioTextIsEncrypted(enc)).toBe(true);
    expect(scenarioTextIsEncrypted(plain)).toBe(false);
    await expect(decryptScenarioText(enc, 'passera-2026')).resolves.toBe(plain);
    await expect(decryptScenarioText(enc, 'sbagliata')).rejects.toThrow(/password sbagliata/);
  });

  it('gli spazi iniziali/finali della password non contano né in salvataggio né in apertura', async () => {
    const plain = JSON.stringify({ versione: 1, kids: [] });
    expect(normalizeScenarioPassword('  ciao  ')).toBe('ciao');
    // salvata con lo spazio in coda, riaperta con quello in testa (e viceversa)
    const enc = await encryptScenarioText(plain, normalizeScenarioPassword('ciao '));
    await expect(decryptScenarioText(enc, normalizeScenarioPassword(' ciao'))).resolves.toBe(plain);
    await expect(decryptScenarioText(enc, normalizeScenarioPassword('ciao\t'))).resolves.toBe(plain);
    await expect(decryptScenarioText(enc, normalizeScenarioPassword('ciao!'))).rejects.toThrow(/password sbagliata/);
  });
});

describe('più fogli: risposta sulla prima riga foglio per foglio (fix 10)', () => {
  function xlsxBuf(): ArrayBuffer {
    const wb = XLSX.utils.book_new();
    // foglio «Dubbio»: 3 righe senza intestazioni riconoscibili
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['ROSSI MARIO', 'LOC. CASTELLO', 'BAZZANO'],
        ['BIANCHI LUCIA', 'LOC. CASTELLO', 'BAZZANO'],
        ['VERDI ANNA', 'LOC. COLLE', 'BAZZANO'],
      ]),
      'Dubbio',
    );
    // foglio «Chiaro»: prima riga già riconosciuta come titoli
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['nome', 'via', 'comune']]), 'Chiaro');
    return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  }

  it('la risposta «Sì, sono titoli» vale solo per il foglio su cui si è risposto', () => {
    const buf = xlsxBuf();
    const auto = readWorkbook(buf, 'fogli.xlsx');
    const dubbioAuto = auto.sheets.find((s) => s.name === 'Dubbio')!;
    expect(dubbioAuto.firstRowGuess).toBe('dubbio');
    expect(dubbioAuto.headers).toEqual(['Colonna 1', 'Colonna 2', 'Colonna 3']);
    expect(dubbioAuto.rows).toHaveLength(3); // la prima riga resta tra i dati

    const wb = readWorkbook(buf, 'fogli.xlsx', { headers: { Dubbio: 'yes' } });
    const d = wb.sheets.find((s) => s.name === 'Dubbio')!;
    expect(d.headers).toEqual(['ROSSI MARIO', 'LOC. CASTELLO', 'BAZZANO']);
    expect(d.rows).toHaveLength(2);
    // l'altro foglio resta in automatico
    const c = wb.sheets.find((s) => s.name === 'Chiaro')!;
    expect(c.headers).toEqual(['nome', 'via', 'comune']);
    expect(c.rows).toHaveLength(0);
  });

  it('la risposta «No, è già un bambino» vale solo per quel foglio', () => {
    const buf = xlsxBuf();
    const wb = readWorkbook(buf, 'fogli.xlsx', { headers: { Dubbio: 'no' } });
    const d = wb.sheets.find((s) => s.name === 'Dubbio')!;
    expect(d.headers).toEqual(['Colonna 1', 'Colonna 2', 'Colonna 3']);
    expect(d.rows).toHaveLength(3);
    expect(wb.sheets.find((s) => s.name === 'Chiaro')!.headers).toEqual(['nome', 'via', 'comune']);

    // rispondendo sul foglio «Chiaro» il foglio dubbio resta com'era
    const wb2 = readWorkbook(buf, 'fogli.xlsx', { headers: { Chiaro: 'no' } });
    expect(wb2.sheets.find((s) => s.name === 'Chiaro')!.headers).toEqual(['Colonna 1', 'Colonna 2', 'Colonna 3']);
    expect(wb2.sheets.find((s) => s.name === 'Chiaro')!.rows).toHaveLength(1);
    const d2 = wb2.sheets.find((s) => s.name === 'Dubbio')!;
    expect(d2.firstRowGuess).toBe('dubbio');
    expect(d2.rows).toHaveLength(3);
  });

  it('con una mappa il foglio non nominato resta in automatico, con una stringa vale per tutti', () => {
    const buf = xlsxBuf();
    const wb = readWorkbook(buf, 'fogli.xlsx', { headers: { Altro: 'yes' } });
    expect(wb.sheets.find((s) => s.name === 'Dubbio')!.rows).toHaveLength(3);
    const tutti = readWorkbook(buf, 'fogli.xlsx', { headers: 'yes' });
    expect(tutti.sheets.find((s) => s.name === 'Dubbio')!.rows).toHaveLength(2);
    expect(tutti.sheets.find((s) => s.name === 'Chiaro')!.headers).toEqual(['nome', 'via', 'comune']);
  });
});

describe('nomi su stampa ed Excel (punto 21)', () => {
  const kids = [
    { nome: 'Mario Rossi', wc: false },
    { nome: 'Lucia Bianchi', wc: true },
  ];
  it('iniziali, completi e conteggio', () => {
    expect(initials('Mario Rossi')).toBe('M. R.');
    expect(kidsText(kids, 'full')).toBe('Mario Rossi, Lucia Bianchi ♿');
    expect(kidsText(kids, 'initials')).toBe('M. R., L. B. ♿');
    expect(kidsText(kids, 'count')).toBe('2 bambini (1 ♿)');
    expect(kidsText(kids, 'count', false)).toBe('2 bambini');
    expect(kidsText(kids.slice(0, 1), 'count')).toBe('1 bambino');
    expect(wcKidsText(kids, 'full')).toBe('Lucia Bianchi');
    expect(wcKidsText(kids, 'count')).toBe('1');
    expect(wcKidsText(kids, 'count', false)).toBe('');
  });
});

describe('dataset sulla stessa origine (punto 24)', () => {
  it('dataUrl accetta solo percorsi relativi', () => {
    expect(dataUrl('data/addr-neviano.sqlite.gz')).toBe('/data/addr-neviano.sqlite.gz');
    expect(dataUrl('/data/map.pmtiles')).toBe('/data/map.pmtiles');
    const ext = 'http' + 's://esempio.test/x.pmtiles';
    expect(dataUrl(ext)).toBe(`/${ext}`);
    expect(dataUrl('blob:xyz')).toBe('/blob:xyz');
    expect(dataUrl('data:text/plain,x')).toBe('/data:text/plain,x');
  });
});

describe('integrità dei dataset (punto 24)', () => {
  it('regions.json porta gli SHA-256 e i file locali combaciano', () => {
    const root = process.cwd();
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/data/regions.json'), 'utf8')) as {
      regioni: { id: string; addr: string; map: string; addrSha256?: string; mapSha256?: string }[];
    };
    expect(manifest.regioni.length).toBeGreaterThan(0);
    for (const r of manifest.regioni) {
      expect(r.addrSha256, `${r.id} addrSha256`).toMatch(/^[0-9a-f]{64}$/);
      expect(r.mapSha256, `${r.id} mapSha256`).toMatch(/^[0-9a-f]{64}$/);
      for (const [rel, expected] of [
        [r.addr, r.addrSha256],
        [r.map, r.mapSha256],
      ] as const) {
        const file = path.join(root, 'public', rel);
        if (!fs.existsSync(file)) continue; // dataset non scaricato in questo checkout
        const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        expect(got, rel).toBe(expected);
      }
    }
  });
});
