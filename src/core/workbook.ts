// Lettura fogli Excel/CSV con SheetJS (modulo separato: xlsx si carica solo all'import del file).
import * as XLSX from 'xlsx';

export interface SheetData {
  name: string;
  headers: string[];
  rows: (string | number | boolean)[][];
}

export interface WorkbookData {
  sheets: SheetData[];
  fileName: string;
}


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
    // intestazioni: prima riga non vuota (se è una riga di dati, la teniamo tra i dati)
    let headerIdx = rows.findIndex((r) => r.some((c) => c !== ''));
    if (headerIdx < 0) {
      sheets.push({ name, headers: [], rows: [] });
      continue;
    }
    const firstRow = rows[headerIdx];
    const hasHeaders = looksLikeHeaderRow(firstRow);
    const maxCols = Math.max(...rows.map((r) => r.length), 1);
    const headers = hasHeaders
      ? firstRow.map((h, i) => (h || `Colonna ${i + 1}`).toString().trim())
      : Array.from({ length: maxCols }, (_, i) => `Colonna ${i + 1}`);
    const bodyRows = hasHeaders ? rows.slice(headerIdx + 1) : rows.slice(headerIdx);
    const body = bodyRows.filter((r) => r.some((c) => c !== ''));
    sheets.push({ name, headers, rows: body });
  }
  // foglio attivo per primo (quello con più righe)
  sheets.sort((a, b) => b.rows.length - a.rows.length);
  return { sheets, fileName };
}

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

function isHeaderCell(cell: string): boolean {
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
 * Capisce se la prima riga è di intestazioni o già di dati (file senza intestazioni).
 * In dubbio resta il comportamento storico: prima riga = intestazioni.
 */
export function looksLikeHeaderRow(row: (string | number | boolean)[]): boolean {
  const cells = row.map((c) => String(c ?? '').trim()).filter((c) => c !== '');
  if (!cells.length) return false;
  let headerHits = 0;
  let dataScore = 0;
  for (const c of cells) {
    if (isHeaderCell(c)) headerHits++;
    else dataScore += dataCellScore(c);
  }
  if (headerHits > 0 && dataScore === 0) return true;
  if (dataScore > 0 && headerHits === 0) return false;
  if (headerHits > 0 && dataScore > 0) return headerHits >= dataScore;
  return true;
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

