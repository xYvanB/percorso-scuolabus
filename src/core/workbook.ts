// Lettura fogli Excel/CSV con SheetJS (modulo separato: xlsx si carica solo all'import del file).
import * as XLSX from 'xlsx';
import { headerRowGuess, looksLikeHeaderRow, isHeaderCell } from './importer';

export { headerRowGuess, looksLikeHeaderRow, isHeaderCell };

export interface SheetData {
  name: string;
  headers: string[];
  rows: (string | number | boolean)[][];
  /** come è stata letta la prima riga: intestazione, dati, o dubbio (nessuna cella riconosciuta) */
  firstRowGuess?: 'header' | 'data' | 'dubbio';
  /** true se il foglio è stato tagliato ai limiti (righe/colonne) */
  truncated?: boolean;
}

export interface WorkbookData {
  sheets: SheetData[];
  fileName: string;
  /** true se almeno un foglio è stato tagliato ai limiti */
  truncated?: boolean;
}

/** Limiti di lettura: file più grandi si rifiutano, fogli più lunghi/larghi si troncano. */
export { MAX_FILE_BYTES } from './validate';
import { MAX_FILE_BYTES } from './validate';
export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLS = 200;

export type HeaderMode = 'auto' | 'yes' | 'no';

export interface ReadWorkbookOptions {
  /**
   * 'auto' = decide dalle celle; 'yes' = prima riga = titoli; 'no' = prima riga = dati.
   * Con una mappa per nome foglio la risposta vale solo per quel foglio.
   */
  headers?: HeaderMode | Partial<Record<string, HeaderMode>>;
}

/** Legge .xlsx/.xls/.csv (SheetJS, cellDates + raw:false → celle formattate come testo). */
export function readWorkbook(
  data: ArrayBuffer | Uint8Array,
  fileName = 'file',
  opts: ReadWorkbookOptions = {},
): WorkbookData {
  const byteLength = data.byteLength;
  if (byteLength > MAX_FILE_BYTES) {
    throw new Error(`file troppo grande (${(byteLength / 1024 / 1024).toFixed(1)} MB): massimo ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  }
  const headerOpt = opts.headers ?? 'auto';
  /** risposta valida per il singolo foglio (nome) oppure per tutti */
  const modeFor = (sheetName: string): HeaderMode =>
    typeof headerOpt === 'string' ? headerOpt : (headerOpt[sheetName] ?? 'auto');
  const isCsv = /\.(csv|txt|tsv)$/i.test(fileName);
  let wb: XLSX.WorkBook;
  let csvTruncated = false;
  if (isCsv) {
    let text = new TextDecoder('utf-8').decode(data);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    // SheetJS con sheetRows taglia in silenzio: contiamo gli a-capo per sapere se è successo
    let lines = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10 && ++lines > MAX_SHEET_ROWS + 1) {
        csvTruncated = true;
        break;
      }
    }
    wb = XLSX.read(text, { type: 'string', cellDates: true, raw: false, sheetRows: MAX_SHEET_ROWS + 1 });
  } else {
    wb = XLSX.read(data instanceof Uint8Array ? data : new Uint8Array(data), {
      type: 'array',
      cellDates: true,
      raw: false,
      sheetRows: MAX_SHEET_ROWS + 1,
    });
  }
  const sheets: SheetData[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const headerMode = modeFor(name);
    const rawRef = ws['!ref'];
    const fullRef = ws['!fullref'] || rawRef;
    if (!rawRef) {
      sheets.push({ name, headers: [], rows: [] });
      continue;
    }
    // range limitato: un file che dichiara A1:XFD2000 non deve espandere 32M di celle
    const dec = XLSX.utils.decode_range(rawRef);
    const decFull = XLSX.utils.decode_range(fullRef || rawRef);
    const lastRow = Math.min(dec.e.r, dec.s.r + MAX_SHEET_ROWS); // +1 riga per l'eventuale intestazione
    const lastCol = Math.min(dec.e.c, dec.s.c + MAX_SHEET_COLS - 1);
    const truncated =
      csvTruncated || decFull.e.r > lastRow || decFull.e.c > lastCol || dec.e.r > lastRow || dec.e.c > lastCol;
    const range = { s: { r: dec.s.r, c: dec.s.c }, e: { r: lastRow, c: lastCol } };
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: false,
      defval: '',
      blankrows: false,
      range,
    });
    // toglie le celle vuote in coda: un foglio che dichiara 16 384 colonne non deve generarle tutte
    const trimRow = (r: unknown[]) => {
      const cells = (r || []).map((c) => cellText(c));
      let end = cells.length;
      while (end > 0 && cells[end - 1] === '') end--;
      return cells.slice(0, end);
    };
    const rows = matrix.map(trimRow);
    // intestazioni: prima riga non vuota (se è una riga di dati, la teniamo tra i dati)
    const headerIdx = rows.findIndex((r) => r.some((c) => c !== ''));
    if (headerIdx < 0) {
      sheets.push({ name, headers: [], rows: [], ...(truncated ? { truncated } : {}) });
      continue;
    }
    const firstRow = rows[headerIdx];
    const guess: 'header' | 'data' | 'dubbio' = headerRowGuess(firstRow);
    const hasHeaders = headerMode === 'yes' ? true : headerMode === 'no' ? false : guess === 'header';
    let maxCols = 1;
    for (const r of rows) if (r.length > maxCols) maxCols = r.length;
    const headers = hasHeaders
      ? firstRow.map((h, i) => (h || `Colonna ${i + 1}`).toString().trim())
      : Array.from({ length: maxCols }, (_, i) => `Colonna ${i + 1}`);
    const bodyRows = hasHeaders ? rows.slice(headerIdx + 1) : rows.slice(headerIdx);
    const body = bodyRows.filter((r) => r.some((c) => c !== ''));
    sheets.push({
      name,
      headers,
      rows: body,
      firstRowGuess: guess,
      ...(truncated ? { truncated } : {}),
    });
  }
  // foglio attivo per primo (quello con più righe)
  sheets.sort((a, b) => b.rows.length - a.rows.length);
  const anyTruncated = sheets.some((s) => s.truncated);
  return { sheets, fileName, ...(anyTruncated ? { truncated: true } : {}) };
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

