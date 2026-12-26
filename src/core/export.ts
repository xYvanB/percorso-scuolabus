// Export: scenario JSON, Excel (un foglio per veicolo e direzione), download file.
import * as XLSX from 'xlsx';
import type { Direction } from './types';
import type { ScheduleResult } from './schedule';
import type { DirResultsMap } from './print-types';
import { fmtTime } from './format';
import { kidsText, wcKidsText, type NameMode } from './names';
import {
  isRecord,
  parseFakeStops,
  parseKids,
  parseLocks,
  parseParams,
  parseSchool,
  parseStops,
  parseVehicles,
  type BBox,
  type FakeStop,
  type Scenario,
  type ScenarioKid,
  type ScenarioStop,
} from './validate';

export type { FakeStop, Scenario, ScenarioKid, ScenarioStop } from './validate';

export function scenarioJson(s: Scenario): string {
  return JSON.stringify(s, null, 2);
}

export interface ParseScenarioOptions {
  /** bbox dell'area ([minLon, minLat, maxLon, maxLat]): le coordinate devono starci dentro. */
  bbox?: BBox;
  areaName?: string;
}

export function parseScenario(text: string, opts?: ParseScenarioOptions): Scenario {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('il file non è un JSON valido');
  }
  if (!isRecord(raw)) throw new Error('formato non riconosciuto');
  if (raw.versione !== 1) throw new Error('versione scenario non supportata');
  const school = parseSchool(raw.school, opts?.bbox, opts?.areaName);
  const vehicles = parseVehicles(raw.vehicles, opts?.bbox, opts?.areaName);
  const params = parseParams(raw.params);
  if (!Array.isArray(raw.kids)) throw new Error('elenco bambini mancante');
  if (!Array.isArray(raw.stops)) throw new Error('elenco tappe mancante');
  const kids = parseKids(raw.kids);
  const stops = parseStops(raw.stops, opts?.bbox, opts?.areaName);
  const fakeStops = parseFakeStops(raw.fakeStops, opts?.bbox, opts?.areaName);
  const locks = parseLocks(raw.locks);
  if (raw.creato !== undefined && typeof raw.creato !== 'string') throw new Error('data di creazione non valida');
  if (raw.regionId !== undefined && typeof raw.regionId !== 'string') throw new Error('area non valida');
  if (raw.regionIds !== undefined) {
    if (!Array.isArray(raw.regionIds) || raw.regionIds.some((x) => typeof x !== 'string')) throw new Error('aree non valide');
  }
  const regionIds = Array.isArray(raw.regionIds) && raw.regionIds.length ? (raw.regionIds as string[]) : undefined;
  const regionId = raw.regionId || regionIds?.[0] || '';
  return {
    versione: 1,
    creato: raw.creato || new Date().toISOString(),
    regionId,
    ...(regionIds ? { regionIds } : {}),
    school,
    vehicles,
    params,
    stops,
    ...(fakeStops.length ? { fakeStops } : {}),
    kids,
    locks,
  };
}

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function sheetName(base: string, used: Set<string>): string {
  let name = base.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Foglio';
  let i = 2;
  while (used.has(name)) {
    const suffix = ` ${i++}`;
    name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(name);
  return name;
}

export interface ExportInput {
  scenario: Scenario;
  results: DirResultsMap;
  regionName: string;
  /** nomi completi, solo iniziali o solo numero di bambini (default: completi) */
  nameMode?: NameMode;
  /** mostra ♿ accanto ai bambini in carrozzina (default: sì) */
  showWc?: boolean;
}

/** Costruisce il workbook Excel: un foglio per veicolo e direzione + riepilogo + non serviti. */
export function buildWorkbook(input: ExportInput): XLSX.WorkBook {
  const { scenario, results, regionName } = input;
  const nameMode: NameMode = input.nameMode ?? 'full';
  const showWc = input.showWc ?? true;
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const dateStr = new Date().toLocaleString('it-IT');

  const summary: (string | number)[][] = [
    ['Percorso Scuolabus — riepilogo'],
    ['Area', regionName],
    ['Scuola', scenario.school.name, scenario.school.lat, scenario.school.lon],
    ['Calcolato il', dateStr],
    ['Obiettivo', scenario.params.objective === 'dist' ? 'km' : 'tempo'],
    ['Coefficiente tempi', scenario.params.coef],
    [],
    ['Direzione', 'Veicolo', 'Tappe', 'Km', 'Durata (min)', 'Posti', 'Posti disp.', 'WC', 'WC disp.', 'Partenza', 'Arrivo'],
  ];

  const unserved: (string | number)[][] = [['Direzione', 'Tappa', 'Bambini', 'Motivo']];

  for (const dir of ['andata', 'ritorno'] as Direction[]) {
    const dr = results[dir];
    if (!dr) continue;
    for (const r of dr.sched.routes) {
      summary.push([
        dir,
        r.vehicleName,
        r.stops.length,
        +(r.distM / 1000).toFixed(2),
        Math.round(r.durationSec / 60),
        r.seats,
        r.seatsCap - r.seats,
        r.wc,
        r.wcCap - r.wc,
        fmtTime(r.startMin),
        fmtTime(r.endMin),
      ]);
      const aoa: (string | number)[][] = [
        [`Foglio di marcia — ${dir === 'andata' ? 'Andata' : 'Ritorno'} — ${r.vehicleName}`],
        ['Area', regionName, 'Scuola', scenario.school.name],
        ['Partenza', fmtTime(r.startMin), 'Arrivo', fmtTime(r.endMin)],
        ['Km', +(r.distM / 1000).toFixed(2), 'Posti', `${r.seats}/${r.seatsCap}`, 'WC', `${r.wc}/${r.wcCap}`],
        [],
        ['#', 'Orario', 'Tappa', 'Bambini', 'Carrozzina', 'Km tratto', 'Min tratto', 'Min a bordo'],
      ];
      for (const s of r.stops) {
        aoa.push([
          s.order,
          fmtTime(s.arriveMin),
          s.label,
          kidsText(s.kids, nameMode, showWc),
          wcKidsText(s.kids, nameMode, showWc),
          +(s.legDistM / 1000).toFixed(2),
          +(s.legTimeSec / 60).toFixed(1),
          +(s.rideSec / 60).toFixed(1),
        ]);
      }
      aoa.push([]);
      aoa.push([
        '© OpenStreetMap contributors · ODbL 1.0 · openstreetmap.org/copyright · Protomaps · calcolato il',
        dateStr,
      ]);
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 4 }, { wch: 8 }, { wch: 42 }, { wch: 46 }, { wch: 18 }, { wch: 9 }, { wch: 9 }, { wch: 10 }];
      XLSX.utils.book_append_sheet(wb, ws, sheetName(`${dir === 'andata' ? 'Andata' : 'Ritorno'} ${r.vehicleName}`, used));
    }
    for (const u of dr.sched.unserved) {
      unserved.push([dir, u.label, kidsText(u.kids, nameMode, showWc), u.reason]);
    }
  }

  const wsSum = XLSX.utils.aoa_to_sheet(summary);
  wsSum['!cols'] = [{ wch: 10 }, { wch: 18 }, { wch: 7 }, { wch: 8 }, { wch: 12 }, { wch: 7 }, { wch: 11 }, { wch: 5 }, { wch: 9 }, { wch: 9 }, { wch: 8 }];
  XLSX.utils.book_append_sheet(wb, wsSum, sheetName('Riepilogo', used));
  if (unserved.length > 1) {
    const wsU = XLSX.utils.aoa_to_sheet(unserved);
    wsU['!cols'] = [{ wch: 10 }, { wch: 40 }, { wch: 50 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, wsU, sheetName('Non serviti', used));
  }
  return wb;
}

/** Scarica il file .xlsx (SheetJS writeFile). */
export function exportExcel(input: ExportInput): void {
  XLSX.writeFile(buildWorkbook(input), `percorso-scuolabus-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export type { ScheduleResult };
