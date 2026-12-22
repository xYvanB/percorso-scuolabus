// Export: scenario JSON, Excel (un foglio per veicolo e direzione), download file.
import * as XLSX from 'xlsx';
import type { Direction, School, SolveParams, Vehicle } from './types';
import type { ScheduleResult } from './schedule';
import type { DirResultsMap } from './print-types';
import { fmtTime } from './format';

export interface ScenarioStop {
  key: string;
  via: string;
  civico: string;
  cap: string;
  comune: string;
  lat?: number;
  lon?: number;
}

export interface ScenarioKid {
  id: string;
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
}

export interface Scenario {
  versione: 1;
  creato: string;
  regionId: string;
  school: School;
  vehicles: Vehicle[];
  params: SolveParams;
  stops: ScenarioStop[];
  kids: ScenarioKid[];
  locks: Record<Direction, Record<string, string>>;
}

export function scenarioJson(s: Scenario): string {
  return JSON.stringify(s, null, 2);
}

export function parseScenario(text: string): Scenario {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('il file non è un JSON valido');
  }
  const s = raw as Partial<Scenario>;
  if (!s || typeof s !== 'object') throw new Error('formato non riconosciuto');
  if (s.versione !== 1) throw new Error('versione scenario non supportata');
  if (!s.school || !Number.isFinite(s.school.lat) || !Number.isFinite(s.school.lon)) throw new Error('scuola mancante');
  if (!Array.isArray(s.vehicles) || !s.vehicles.length) throw new Error('veicoli mancanti');
  if (!Array.isArray(s.kids)) throw new Error('elenco bambini mancante');
  if (!Array.isArray(s.stops)) throw new Error('elenco tappe mancante');
  if (!s.params) throw new Error('parametri mancanti');
  return {
    versione: 1,
    creato: s.creato || new Date().toISOString(),
    regionId: s.regionId || '',
    school: s.school,
    vehicles: s.vehicles,
    params: s.params,
    stops: s.stops,
    kids: s.kids,
    locks: s.locks || { andata: {}, ritorno: {} },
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
}

/** Costruisce il workbook Excel: un foglio per veicolo e direzione + riepilogo + non serviti. */
export function buildWorkbook(input: ExportInput): XLSX.WorkBook {
  const { scenario, results, regionName } = input;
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
          s.kids.map((k) => k.nome).join(', '),
          s.kids.filter((k) => k.wc).map((k) => k.nome).join(', '),
          +(s.legDistM / 1000).toFixed(2),
          +(s.legTimeSec / 60).toFixed(1),
          +(s.rideSec / 60).toFixed(1),
        ]);
      }
      aoa.push([]);
      aoa.push(['© OpenStreetMap contributors · Protomaps · calcolato il', dateStr]);
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 4 }, { wch: 8 }, { wch: 42 }, { wch: 46 }, { wch: 18 }, { wch: 9 }, { wch: 9 }, { wch: 10 }];
      XLSX.utils.book_append_sheet(wb, ws, sheetName(`${dir === 'andata' ? 'Andata' : 'Ritorno'} ${r.vehicleName}`, used));
    }
    for (const u of dr.sched.unserved) {
      unserved.push([dir, u.label, u.kids.map((k) => k.nome).join(', '), u.reason]);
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
