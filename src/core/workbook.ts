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

