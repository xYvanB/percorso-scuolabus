import { describe, it, expect } from 'vitest';
import {
  autoDetectMapping,
  buildChildren,
  childrenErrors,
  parseBool,
  previewRows,
  validChildren,
  type SheetData,
} from '../importer';
import { readWorkbook } from '../workbook';

function csvBuf(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('readWorkbook CSV', () => {
  it('legge un CSV con ; e accenti, salta righe vuote', () => {
    const csv = 'Nome;Bambino\r\n;Via;Civico;Comune;Usa andata;Usa ritorno\r\n' + '';
    void csv;
    const text = [
      'Nome;Via;Civico;Comune;Usa andata;Usa ritorno;WC',
      'Mario Rossi;Via Prova;12/A;Borgo Prova;sì;sì;no',
      ';;;;;;',
      'Luca Bianchi;V. Roma 3;;Valle Finta;sì;sì;sì',
    ].join('\n');
    const wb = readWorkbook(csvBuf(text), 'bambini.csv');
    expect(wb.sheets).toHaveLength(1);
    const sh = wb.sheets[0];
    expect(sh.headers).toEqual(['Nome', 'Via', 'Civico', 'Comune', 'Usa andata', 'Usa ritorno', 'WC']);
    expect(sh.rows).toHaveLength(2);
    expect(sh.rows[0][0]).toBe('Mario Rossi');
    expect(sh.rows[1][0]).toBe('Luca Bianchi');
  });

  it('file senza intestazioni: la prima riga resta un dato e le colonne sono «Colonna N»', () => {
    const text = [
      'Mario Rossi;Via Prova 12/A;Borgo Prova;sì;sì;no',
      'Luca Bianchi;V. Roma 3;Valle Finta;no;sì;sì',
    ].join('\n');
    const wb = readWorkbook(csvBuf(text), 'senza-intestazioni.csv');
    const sh = wb.sheets[0];
    expect(sh.headers).toEqual(['Colonna 1', 'Colonna 2', 'Colonna 3', 'Colonna 4', 'Colonna 5', 'Colonna 6']);
    expect(sh.rows).toHaveLength(2);
    expect(sh.rows[0][0]).toBe('Mario Rossi');
    expect(sh.rows[1][0]).toBe('Luca Bianchi');
  });
});

describe('autoDetectMapping', () => {
  it('riconosce le intestazioni italiane', () => {
    const m = autoDetectMapping(['Nome e cognome', 'Indirizzo', 'N. civico', 'CAP', 'Comune', 'Usa andata', 'Usa ritorno', 'Indirizzo ritorno', 'Carrozzina']);
    expect(m.nome).toBe(0);
    expect(m.via).toBe(1);
    expect(m.civico).toBe(2);
    expect(m.cap).toBe(3);
    expect(m.comune).toBe(4);
    expect(m.usa_andata).toBe(5);
    expect(m.usa_ritorno).toBe(6);
    expect(m.via_ritorno).toBe(7);
    expect(m.wc).toBe(8);
  });
});

describe('buildChildren', () => {
  const sheet: SheetData = {
    name: 'Foglio1',
    headers: ['nome', 'via', 'civico', 'comune', 'andata', 'ritorno', 'wc', 'via ritorno'],
    rows: [
      ['Mario Rossi', 'Via Prova 12/A', '', 'Borgo Prova', 'sì', 'sì', 'no', ''],
      ['Luca Bianchi', 'Via Prova', '14 bis', 'Borgo Prova', 'sì', 'no', 'sì', ''],
      ['Anna Verdi', 'P.za della Vittoria 3', '', 'Borgo Prova', 'no', 'no', 'no', ''],
      ['', '', '', '', '', '', '', ''],
      ['', 'Via Senza Nome', '1', 'Borgo Prova', 'sì', 'sì', 'no', ''],
      ['Sara Neri', 'Via Prova', '2', 'Borgo Prova', 'sì', 'sì', 'no', 'Via Ritorno 9'],
    ],
  };
  const mapping = autoDetectMapping(sheet.headers);

  it('divide via e civico, applica il fallback del ritorno e valida', () => {
    const children = buildChildren(sheet, mapping);
    expect(children).toHaveLength(5); // riga vuota saltata
    expect(children[0].via).toBe('Via Prova');
    expect(children[0].civico).toBe('12/A');
    expect(children[0].usaAndata).toBe(true);
    expect(children[0].usaRitorno).toBe(true);
    expect(children[0].viaRitorno).toBe('Via Prova');
    expect(children[0].civicoRitorno).toBe('12/A');
    expect(children[1].civico).toBe('14 bis');
    expect(children[1].wc).toBe(true);
    expect(children[1].usaRitorno).toBe(false);

    // errori in italiano
    expect(children[2].errors.join(' ')).toContain('usa_andata e usa_ritorno entrambi falsi');
    expect(children[3].errors.join(' ')).toContain('nome mancante');
    expect(children[4].viaRitorno).toBe('Via Ritorno');
    expect(children[4].civicoRitorno).toBe('9');
    expect(validChildren(children)).toHaveLength(3);
    expect(childrenErrors(children)).toHaveLength(2);
  });

  it('parseBool capisce sì/no/1/0/vuoto', () => {
    expect(parseBool('sì')).toBe(true);
    expect(parseBool('SÌ')).toBe(true);
    expect(parseBool('no')).toBe(false);
    expect(parseBool('0')).toBe(false);
    expect(parseBool('1')).toBe(true);
    expect(parseBool('', true)).toBe(true);
    expect(parseBool('', false)).toBe(false);
  });

  it('anteprima limitata a 20 righe', () => {
    const big: SheetData = {
      name: 'x',
      headers: sheet.headers,
      rows: Array.from({ length: 35 }, (_, i) => [`Bambino ${i}`, 'Via Prova 1', '', 'Borgo Prova', 'sì', 'sì', 'no', '']),
    };
    expect(previewRows(big, mapping)).toHaveLength(20);
  });
});
