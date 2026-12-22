// Import Excel/CSV con SheetJS: fogli, anteprima 20 righe, mappatura colonne, validazione in italiano.
import * as XLSX from 'xlsx';
import { splitCivico } from './norm.mjs';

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

export interface SheetData {
  name: string;
  headers: string[];
  rows: (string | number | boolean)[][];
}

export interface WorkbookData {
  sheets: SheetData[];
  fileName: string;
}

const MAX_PREVIEW = 20;

/** Legge .xlsx/.xls/.csv (SheetJS, cellDates + raw:false → celle formattate come testo). */
export function readWorkbook(data: ArrayBuffer | Uint8Array, fileName = 'file'): WorkbookData {
  const isCsv = /\.(csv|txt|tsv)$/i.test(fileName);
  let wb: XLSX.WorkBook;
  if (isCsv) {
    let text = new TextDecoder('utf-8').decode(data);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    wb = XLSX.read(text, { type: 'string', cellDates: true, raw: false });
  } else {
    wb = XLSX.read(data instanceof Uint8Array ? data : new Uint8Array(data), {
      type: 'array',
      cellDates: true,
      raw: false,
    });
  }
  const sheets: SheetData[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: false });
    const rows = matrix.map((r) => (r || []).map((c) => cellText(c)));
    // intestazioni: prima riga non vuota
    let headerIdx = rows.findIndex((r) => r.some((c) => c !== ''));
    if (headerIdx < 0) {
      sheets.push({ name, headers: [], rows: [] });
      continue;
    }
    const headers = rows[headerIdx].map((h, i) => (h || `Colonna ${i + 1}`).toString().trim());
    const body = rows.slice(headerIdx + 1).filter((r) => r.some((c) => c !== ''));
    sheets.push({ name, headers, rows: body });
  }
  // foglio attivo per primo (quello con più righe)
  sheets.sort((a, b) => b.rows.length - a.rows.length);
  return { sheets, fileName };
}

function cellText(c: unknown): string {
  if (c == null) return '';
  if (c instanceof Date) {
    const d = c;
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  }
  if (typeof c === 'boolean') return c ? 'sì' : 'no';
  return String(c).replace(/\u00a0/g, ' ').trim();
}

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
