// Import Excel/CSV con SheetJS: fogli, anteprima 20 righe, mappatura colonne, validazione in italiano.
import type { SheetData } from './workbook';
export type { SheetData, WorkbookData } from './workbook';
import { splitCivico } from './norm.mjs';

/** Normalizza una cella per confrontarla con le etichette di colonna (minuscole, senza accenti/punteggiatura). */
function labelNorm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const HEADER_CELL_RE = [
  /^(nome|cognome|nome e cognome|nominativo|bambino|bambina|bambini|alunno|alunna|alunni|studente|studentessa|minore|utente)( (andata|ritorno))?$/,
  /^(via|indirizzo|strada|residenza)( (andata|ritorno))?$/,
  /^(civico|numero|numero civico|n civico|n|num)( (andata|ritorno))?$/,
  /^(cap|codice postale)( (andata|ritorno))?$/,
  /^(comune|citta|localita|paese)( (andata|ritorno))?$/,
  /^(usa|servizio|usufruisce|prende|prende il servizio|prend)( andata| ritorno)$/,
  /^(andata|ritorno)$/,
  /^(wc|carrozzina|carrozzine|disabilita|sedia a rotelle|wheelchair)$/,
  /^colonna \d+$/,
];

export function isHeaderCell(cell: string): boolean {
  const s = labelNorm(cell);
  if (!s || /\d/.test(s)) return false;
  if (/^(si|no|yes|y|n|true|false|vero|falso|x|ok)$/.test(s)) return false;
  return HEADER_CELL_RE.some((re) => re.test(s));
}

function dataCellScore(cell: string): number {
  const raw = cell.trim();
  if (!raw) return 0;
  if (isHeaderCell(raw)) return 0;
  if (/\d/.test(raw)) return 2; // civico, data, numero…
  const s = labelNorm(raw);
  if (/^(si|no|yes|y|n|true|false|vero|falso|x|ok)$/.test(s)) return 2;
  if (/^(via|viale|piazza|strada|corso|largo|vicolo|localita|frazione|borgo)\s+\S+/i.test(raw)) return 2;
  if (/^[A-ZÀ-Ý][a-zà-ý'’-]+\s+[A-ZÀ-Ý][a-zà-ý'’-]+/.test(raw)) return 1; // nome e cognome
  return 0;
}

/**
 * Capisce se la prima riga è di intestazioni, già di dati, o in dubbio
 * (nessuna cella che somigli a un titolo: es. «Rossi;Mario;Castello;Bazzano»).
 */
export function headerRowGuess(row: (string | number | boolean)[]): 'header' | 'data' | 'dubbio' {
  const cells = row.map((c) => String(c ?? '').trim()).filter((c) => c !== '');
  if (!cells.length) return 'data';
  let headerHits = 0;
  let dataScore = 0;
  for (const c of cells) {
    if (isHeaderCell(c)) headerHits++;
    else dataScore += dataCellScore(c);
  }
  if (headerHits > 0 && dataScore === 0) return 'header';
  if (dataScore > 0 && headerHits === 0) return 'data';
  if (headerHits > 0 && dataScore > 0) return headerHits >= dataScore ? 'header' : 'data';
  return 'dubbio';
}

/**
 * Capisce se la prima riga è di intestazioni o già di dati (file senza intestazioni).
 * In dubbio (nessuna cella riconosciuta) risponde false: la prima riga resta tra i dati
 * e l'app chiede se contiene i titoli.
 */
export function looksLikeHeaderRow(row: (string | number | boolean)[]): boolean {
  return headerRowGuess(row) === 'header';
}


export type FieldKey =
  | 'nome'
  | 'via'
  | 'civico'
  | 'cap'
  | 'comune'
  | 'usa_andata'
  | 'usa_ritorno'
  | 'via_ritorno'
  | 'civico_ritorno'
  | 'cap_ritorno'
  | 'comune_ritorno'
  | 'wc';

export interface FieldDef {
  key: FieldKey;
  label: string;
  hint?: string;
}

export const FIELDS: FieldDef[] = [
  { key: 'nome', label: 'Nome bambino' },
  { key: 'via', label: 'Via (andata)', hint: 'può includere il civico' },
  { key: 'civico', label: 'Civico (andata)' },
  { key: 'cap', label: 'CAP' },
  { key: 'comune', label: 'Comune' },
  { key: 'usa_andata', label: 'Usa andata', hint: 'vuoto = sì' },
  { key: 'usa_ritorno', label: 'Usa ritorno', hint: 'vuoto = sì' },
  { key: 'via_ritorno', label: 'Via ritorno', hint: 'vuoto = uguale all\'andata' },
  { key: 'civico_ritorno', label: 'Civico ritorno' },
  { key: 'cap_ritorno', label: 'CAP ritorno' },
  { key: 'comune_ritorno', label: 'Comune ritorno' },
  { key: 'wc', label: 'Carrozzina (wc)', hint: 'sì/no' },
];

export type Mapping = Partial<Record<FieldKey, number | null>>;

const MAX_PREVIEW = 20;

const HEADER_RULES: { field: FieldKey; re: RegExp }[] = [
  { field: 'nome', re: /(nome|cognome|bambin|alunn|student|minore|utente)/ },
  { field: 'via_ritorno', re: /(via|indirizzo|strada).*(ritorno|uscita)|(ritorno|uscita).*(via|indirizzo|strada)/ },
  { field: 'civico_ritorno', re: /(civico|numero|n\.?)\s*(ritorno|uscita)|(ritorno|uscita).*(civico|numero)/ },
  { field: 'cap_ritorno', re: /cap.*(ritorno|uscita)/ },
  { field: 'comune_ritorno', re: /(comune|citt|localit).*(ritorno|uscita)/ },
  { field: 'usa_andata', re: /(usa|servizio|usufruisce|prend).*andata|^andata$/ },
  { field: 'usa_ritorno', re: /(usa|servizio|usufruisce|prend).*ritorno|^ritorno$/ },
  { field: 'civico', re: /(civico|numero civico|^num(ero)?$|^n\.?$)/ },
  { field: 'cap', re: /^cap$|codice postale/ },
  { field: 'comune', re: /(comune|citt[aà]|localit[aà]|paese)/ },
  { field: 'via', re: /(^via$|indirizzo|strada|residenza)/ },
  { field: 'wc', re: /(wc|carrozzin|disabil|sedia|wheelchair)/ },
];

/** Riconosce le colonne dalle intestazioni (euristica semplice, sempre modificabile a mano). */
export function autoDetectMapping(headers: string[]): Mapping {
  const mapping: Mapping = {};
  const used = new Set<number>();
  const normHeader = headers.map((h) =>
    String(h ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim(),
  );
  for (const rule of HEADER_RULES) {
    for (let i = 0; i < normHeader.length; i++) {
      if (used.has(i)) continue;
      if (rule.re.test(normHeader[i])) {
        mapping[rule.field] = i;
        used.add(i);
        break;
      }
    }
  }
  // se non c'è una colonna via distinta ma c'è "indirizzo completo"
  return mapping;
}

export function previewRows(sheet: SheetData, mapping: Mapping, limit = MAX_PREVIEW): string[][] {
  const out: string[][] = [];
  for (const row of sheet.rows.slice(0, limit)) {
    out.push(FIELDS.map((f) => cellAt(row, mapping[f.key])));
  }
  return out;
}

function cellAt(row: (string | number | boolean)[], col: number | null | undefined): string {
  if (col == null || col < 0 || col >= row.length) return '';
  const v = row[col];
  return v == null ? '' : String(v).trim();
}

export function parseBool(v: string, fallback = true): boolean {
  const s = String(v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!s) return fallback;
  if (['si', 's', 'yes', 'y', '1', 'true', 'x', 'ok', 'vero'].includes(s)) return true;
  if (['no', 'n', '0', 'false', 'falso'].includes(s)) return false;
  return fallback;
}

export interface ChildRecord {
  id: string;
  sourceRow: number;
  nome: string;
  via: string;
  civico: string;
  cap: string;
  comune: string;
  usaAndata: boolean;
  usaRitorno: boolean;
  viaRitorno: string;
  civicoRitorno: string;
  capRitorno: string;
  comuneRitorno: string;
  wc: boolean;
  errors: string[];
}

function splitAddress(viaRaw: string, civicoRaw: string): { via: string; civico: string } {
  let via = viaRaw.trim();
  let civico = civicoRaw.trim();
  if (via && !civico) {
    const sp = splitCivico(via);
    if (sp.num) {
      via = sp.street;
      civico = sp.num;
    }
  }
  return { via, civico };
}

/** Costruisce i bambini validati riga per riga. Le righe con errori restano con `errors` non vuoto. */
export function buildChildren(sheet: SheetData, mapping: Mapping): ChildRecord[] {
  const out: ChildRecord[] = [];
  for (let r = 0; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    if (!row || row.every((c) => String(c ?? '').trim() === '')) continue; // riga vuota: ignorata
    const get = (k: FieldKey) => cellAt(row, mapping[k]);
    const errors: string[] = [];
    const nome = get('nome');
    if (!nome) errors.push('nome mancante');
    const addr = splitAddress(get('via'), get('civico'));
    if (!addr.via) errors.push('via mancante');
    const usaAndata = parseBool(get('usa_andata'), true);
    const usaRitorno = parseBool(get('usa_ritorno'), true);
    if (!usaAndata && !usaRitorno) errors.push('usa_andata e usa_ritorno entrambi falsi: nessun servizio da calcolare');

    const viaRitRaw = get('via_ritorno');
    const civRitRaw = get('civico_ritorno');
    let rit = { via: '', civico: '' };
    if (viaRitRaw) rit = splitAddress(viaRitRaw, civRitRaw);
    else if (civRitRaw) rit = { via: addr.via, civico: civRitRaw };
    else rit = { via: addr.via, civico: addr.civico };
    if (usaRitorno && !rit.via) errors.push('via ritorno mancante');

    const wcRaw = get('wc');
    const wc = parseBool(wcRaw, false);
    const cap = get('cap') || get('cap_ritorno');
    const comune = get('comune') || get('comune_ritorno');
    const capRitorno = get('cap_ritorno') || cap;
    const comuneRitorno = get('comune_ritorno') || comune;

    out.push({
      id: `r${r + 1}`,
      sourceRow: r + 2, // riga del foglio (1 = intestazioni)
      nome,
      via: addr.via,
      civico: addr.civico,
      cap,
      comune,
      usaAndata,
      usaRitorno,
      viaRitorno: rit.via || addr.via,
      civicoRitorno: usaRitorno ? rit.civico || addr.civico : '',
      capRitorno,
      comuneRitorno,
      wc,
      errors,
    });
  }
  return out;
}

export function validChildren(children: ChildRecord[]): ChildRecord[] {
  return children.filter((c) => c.errors.length === 0);
}

export function childrenErrors(children: ChildRecord[]): ChildRecord[] {
  return children.filter((c) => c.errors.length > 0);
}

/** Intestazioni da salvare in un preset: solo quelle riconosciute, le altre diventano «Colonna N». */
export function presetHeaders(headers: string[]): string[] {
  return headers.map((h, i) => (isHeaderCell(h) ? h.trim() : `Colonna ${i + 1}`));
}
