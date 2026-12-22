import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { buildWorkbook, parseScenario, scenarioJson, type Scenario } from '../export';
import type { ScheduleResult } from '../schedule';
import { DEFAULT_PARAMS } from '../types';

function makeScenario(): Scenario {
  return {
    versione: 1,
    creato: '2026-12-22T10:00:00.000Z',
    regionId: 'neviano',
    school: { name: 'Scuola Prova', lat: 45.5, lon: 8 },
    vehicles: [
      {
        id: 'v1',
        name: 'Bus 1',
        seats: 20,
        wc: 1,
        acc: true,
        depot: { lat: 45.49, lon: 7.99, label: 'Rimessa' },
        color: '#1d4ed8',
        forward: true,
        return: true,
      },
    ],
    params: DEFAULT_PARAMS,
    stops: [{ key: 'via prova|12a|borgo prova', via: 'Via Prova', civico: '12/A', cap: '', comune: 'Borgo Prova', lat: 45.5, lon: 8.0 }],
    kids: [
      {
        id: 'k1',
        nome: 'Mario Rossi',
        via: 'Via Prova',
        civico: '12/A',
        cap: '',
        comune: 'Borgo Prova',
        usaAndata: true,
        usaRitorno: true,
        viaRitorno: 'Via Prova',
        civicoRitorno: '12/A',
        capRitorno: '',
        comuneRitorno: 'Borgo Prova',
        wc: false,
      },
    ],
    locks: { andata: {}, ritorno: {} },
  };
}

const sched: ScheduleResult = {
  direction: 'andata',
  distM: 12345,
  durationSec: 2400,
  vehiclesUsed: 1,
  routes: [
    {
      vehicleId: 'v1',
      vehicleName: 'Bus 1',
      color: '#1d4ed8',
      direction: 'andata',
      startMin: 440,
      endMin: 480,
      distM: 12345,
      durationSec: 2400,
      onboardSec: 1500,
      seats: 1,
      seatsCap: 19,
      wc: 0,
      wcCap: 1,
      stops: [
        {
          stop: 0,
          order: 1,
          arriveMin: 455,
          departMin: 455.5,
          legDistM: 5000,
          legTimeSec: 600,
          rideSec: 1500,
          onboardSec: 1500,
          kids: [{ id: 'k1', nome: 'Mario Rossi', wc: false }],
          seats: 1,
          wc: 0,
          label: 'Via Prova 12/A, Borgo Prova',
          lat: 45.5,
          lon: 8.0,
        },
      ],
      line: [
        [7.99, 45.49],
        [8.0, 45.5],
        [8.0, 45.5],
      ],
    },
  ],
  unserved: [],
  geojson: { type: 'FeatureCollection', features: [] },
};

describe('scenario JSON', () => {
  it('roundtrip salva/riapre senza perdere nulla', () => {
    const sc = makeScenario();
    const back = parseScenario(scenarioJson(sc));
    expect(back).toEqual(sc);
    expect(back.kids[0].nome).toBe('Mario Rossi');
  });
  it('rifiuta file non validi con messaggi chiari', () => {
    expect(() => parseScenario('non json')).toThrow(/JSON valido/);
    expect(() => parseScenario(JSON.stringify({ versione: 2 }))).toThrow(/versione/);
    expect(() => parseScenario(JSON.stringify({ versione: 1 }))).toThrow(/scuola/);
  });
});

describe('buildWorkbook (Excel)', () => {
  it('un foglio per veicolo e direzione + riepilogo, con nomi e orari', () => {
    const sc = makeScenario();
    const wb = buildWorkbook({
      scenario: sc,
      results: { andata: { result: { direction: 'andata', routes: [], unserved: [], vehiclesUsed: 1, dist: 0, durationSec: 0, cost: 0, ms: 1 }, sched } },
      regionName: 'Neviano degli Arduini',
    });
    expect(wb.SheetNames).toContain('Riepilogo');
    expect(wb.SheetNames).toContain('Andata Bus 1');
    const ws = wb.Sheets['Andata Bus 1'];
    const aoa = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1 });
    const flat = aoa.map((r) => (Array.isArray(r) ? r.join(' | ') : '')).join('\n');
    expect(flat).toContain('Mario Rossi');
    expect(flat).toContain('Via Prova 12/A, Borgo Prova');
    expect(flat).toContain('07:35'); // partenza 440 min
    expect(flat).toContain('© OpenStreetMap contributors');
    // nomi foglio ≤ 31 caratteri
    for (const n of wb.SheetNames) expect(n.length).toBeLessThanOrEqual(31);
  });
});
