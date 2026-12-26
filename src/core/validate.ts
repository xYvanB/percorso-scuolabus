// Validazione e normalizzazione dei dati salvati/importati (scenari JSON e config locale).
import { DEFAULT_PARAMS, type Direction, type School, type SolveParams, type Vehicle } from './types';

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
  /** aree selezionate (facoltativo negli scenari vecchi: c'è solo regionId) */
  regionIds?: string[];
  school: School;
  vehicles: Vehicle[];
  params: SolveParams;
  stops: ScenarioStop[];
  /** tappe tecniche senza bambini: forzano il passaggio su certe strade */
  fakeStops?: FakeStop[];
  kids: ScenarioKid[];
  locks: Record<Direction, Record<string, string>>;
}

/** Tappa tecnica («finta»): nessun bambino, serve solo a far passare l'autobus da un punto preciso. */
export interface FakeStop {
  id: string;
  label: string;
  lat: number;
  lon: number;
}

/** bbox nel formato del manifest: [minLon, minLat, maxLon, maxLat] */
export type BBox = [number, number, number, number];

/** Tetti agli scenari importati: evitano file enormi che bloccherebbero il browser. */
export const MAX_KIDS = 3000;
export const MAX_STOPS = 3000;
export const MAX_VEHICLES = 50;
export const MAX_FAKE_STOPS = 500;
export const MAX_STRING = 300;
/** Limite di dimensione per i file importati (Excel/CSV e scenari JSON). */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

function checkCount(arr: unknown[], max: number, what: string): void {
  if (arr.length > max) throw new Error(`${what}: troppi elementi (${arr.length}, massimo ${max})`);
}

function checkLen(s: string, max: number, msg: string): string {
  if (s.length > max) throw new Error(`${msg}: testo troppo lungo (massimo ${max} caratteri)`);
  return s;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown, msg: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(msg);
  return v;
}

function intRange(v: unknown, min: number, max: number, msg: string): number {
  const n = num(v, `${msg}: numero non valido`);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${msg}: valore fuori intervallo (${min}–${max})`);
  return n;
}

function numRange(v: unknown, min: number, max: number, msg: string): number {
  const n = num(v, `${msg}: numero non valido`);
  if (n < min || n > max) throw new Error(`${msg}: valore fuori intervallo (${min}–${max})`);
  return n;
}

function str(v: unknown, fallback: string, msg: string): string {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string') throw new Error(msg);
  return checkLen(v, MAX_STRING, msg);
}

function requiredStr(v: unknown, msg: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(msg);
  return checkLen(v.trim(), MAX_STRING, msg);
}

function bool(v: unknown, fallback: boolean, msg: string): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') throw new Error(msg);
  return v;
}

function validLatLon(lat: number, lon: number): boolean {
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

export function assertWithinBounds(lat: number, lon: number, what: string, bbox?: BBox, areaName?: string): void {
  if (!bbox) return;
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const eps = 1e-6;
  if (lon < minLon - eps || lon > maxLon + eps || lat < minLat - eps || lat > maxLat + eps) {
    const area = areaName ? ` «${areaName}»` : '';
    throw new Error(`${what}: coordinate fuori dall'area${area} (${lat.toFixed(5)}, ${lon.toFixed(5)})`);
  }
}

export function parseSchool(raw: unknown, bbox?: BBox, areaName?: string): School {
  if (!isRecord(raw)) throw new Error('scuola mancante');
  const lat = num(raw.lat, 'scuola: latitudine non valida');
  const lon = num(raw.lon, 'scuola: longitudine non valida');
  if (!validLatLon(lat, lon)) throw new Error('scuola: coordinate non valide');
  const name = raw.name === undefined ? 'Scuola' : requiredStr(raw.name, 'scuola: nome non valido');
  assertWithinBounds(lat, lon, 'scuola', bbox, areaName);
  return { name, lat, lon };
}

export function parseVehicles(raw: unknown, bbox?: BBox, areaName?: string): Vehicle[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('veicoli mancanti');
  checkCount(raw, MAX_VEHICLES, 'veicoli');
  const seen = new Set<string>();
  return raw.map((item, i) => {
    const where = `veicolo ${i + 1}`;
    if (!isRecord(item)) throw new Error(`${where}: formato non valido`);
    const id = requiredStr(item.id, `${where}: id mancante`);
    if (seen.has(id)) throw new Error(`${where}: id duplicato «${id}»`);
    seen.add(id);
    const name = requiredStr(item.name, `${where}: nome mancante`);
    const seats = intRange(item.seats, 0, 120, `${where}: posti`);
    const wc = intRange(item.wc, 0, 10, `${where}: posti carrozzina`);
    const acc = bool(item.acc, false, `${where}: accompagnatore non valido`);
    if (!isRecord(item.depot)) throw new Error(`${where}: rimessa mancante`);
    const depotLat = num(item.depot.lat, `${where}: rimessa, latitudine non valida`);
    const depotLon = num(item.depot.lon, `${where}: rimessa, longitudine non valida`);
    if (!validLatLon(depotLat, depotLon)) throw new Error(`${where}: coordinate rimessa non valide`);
    assertWithinBounds(depotLat, depotLon, `${where}: rimessa`, bbox, areaName);
    const depot: Vehicle['depot'] = { lat: depotLat, lon: depotLon };
    if (item.depot.label !== undefined) depot.label = str(item.depot.label, '', `${where}: etichetta rimessa non valida`);
    const color = requiredStr(item.color, `${where}: colore mancante`);
    if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) throw new Error(`${where}: colore non valido`);
    const forward = bool(item.forward, true, `${where}: disponibilità andata non valida`);
    const ret = bool(item.return, true, `${where}: disponibilità ritorno non valida`);
    const vehicle: Vehicle = { id, name, seats, wc, acc, depot, color, forward, return: ret };
    if (item.returnToDepot !== undefined) {
      vehicle.returnToDepot = bool(item.returnToDepot, false, `${where}: ritorno in rimessa non valido`);
    }
    return vehicle;
  });
}

export function parseParams(raw: unknown): SolveParams {
  if (!isRecord(raw)) throw new Error('parametri mancanti');
  const out: SolveParams = { ...DEFAULT_PARAMS };
  if (raw.service !== undefined) out.service = numRange(raw.service, 0, 3600, 'parametri: service');
  if (raw.servicePerKid !== undefined) out.servicePerKid = numRange(raw.servicePerKid, 0, 600, 'parametri: servicePerKid');
  if (raw.coef !== undefined) out.coef = numRange(raw.coef, 1, 2, 'parametri: coef');
  if (raw.arriveByMin !== undefined) out.arriveByMin = numRange(raw.arriveByMin, 0, 1439, 'parametri: arriveByMin');
  if (raw.leaveAtMin !== undefined) out.leaveAtMin = numRange(raw.leaveAtMin, 0, 1439, 'parametri: leaveAtMin');
  if (raw.sLoMin !== undefined) out.sLoMin = numRange(raw.sLoMin, 0, 1439, 'parametri: sLoMin');
  if (raw.sHiMin !== undefined) out.sHiMin = numRange(raw.sHiMin, 0, 1439, 'parametri: sHiMin');
  if (raw.budgetMs !== undefined) out.budgetMs = numRange(raw.budgetMs, 0, 60000, 'parametri: budgetMs');
  for (const key of ['maxRide', 'firstPickupMin'] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (v === null) {
      out[key] = null;
    } else {
      out[key] = key === 'maxRide' ? numRange(v, 1, 600, `parametri: ${key}`) : numRange(v, 0, 1439, `parametri: ${key}`);
    }
  }
  if (raw.objective !== undefined) {
    if (raw.objective !== 'dist' && raw.objective !== 'time') throw new Error('parametri: obiettivo non valido');
    out.objective = raw.objective;
  }
  if (raw.returnDepot !== undefined) {
    if (typeof raw.returnDepot !== 'boolean') throw new Error('parametri: ritorno in rimessa non valido');
    out.returnDepot = raw.returnDepot;
  }
  return out;
}

export function parseLocks(raw: unknown): Record<Direction, Record<string, string>> {
  const out: Record<Direction, Record<string, string>> = { andata: {}, ritorno: {} };
  if (raw === undefined || raw === null) return out;
  if (!isRecord(raw)) throw new Error('blocchi non validi');
  for (const dir of ['andata', 'ritorno'] as Direction[]) {
    const part = raw[dir];
    if (part === undefined || part === null) continue;
    if (!isRecord(part)) throw new Error(`blocchi ${dir} non validi`);
    for (const [stopKey, vehicleId] of Object.entries(part)) {
      if (typeof vehicleId !== 'string' || !vehicleId.trim()) {
        throw new Error(`blocchi ${dir}: valore non valido per «${stopKey}»`);
      }
      out[dir][stopKey] = vehicleId;
    }
  }
  return out;
}

export function parseStops(raw: unknown, bbox?: BBox, areaName?: string): ScenarioStop[] {
  if (!Array.isArray(raw)) throw new Error('elenco tappe mancante');
  checkCount(raw, MAX_STOPS, 'tappe');
  return raw.map((item, i) => {
    const where = `tappa ${i + 1}`;
    if (!isRecord(item)) throw new Error(`${where}: formato non valido`);
    const key = requiredStr(item.key, `${where}: chiave mancante`);
    const via = requiredStr(item.via, `${where}: via mancante`);
    const civico = str(item.civico, '', `${where}: civico non valido`);
    const cap = str(item.cap, '', `${where}: CAP non valido`);
    const comune = str(item.comune, '', `${where}: comune non valido`);
    const out: ScenarioStop = { key, via, civico, cap, comune };
    const hasLat = item.lat !== undefined && item.lat !== null;
    const hasLon = item.lon !== undefined && item.lon !== null;
    if (hasLat || hasLon) {
      if (!hasLat || !hasLon) throw new Error(`${where}: coordinate incomplete`);
      const lat = num(item.lat, `${where}: latitudine non valida`);
      const lon = num(item.lon, `${where}: longitudine non valida`);
      if (!validLatLon(lat, lon)) throw new Error(`${where}: coordinate non valide`);
      assertWithinBounds(lat, lon, where, bbox, areaName);
      out.lat = lat;
      out.lon = lon;
    }
    return out;
  });
}

export function parseFakeStops(raw: unknown, bbox?: BBox, areaName?: string): FakeStop[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('tappe finte: formato non valido');
  checkCount(raw, MAX_FAKE_STOPS, 'tappe finte');
  const seen = new Set<string>();
  return raw.map((item, i) => {
    const where = `tappa finta ${i + 1}`;
    if (!isRecord(item)) throw new Error(`${where}: formato non valido`);
    const id = requiredStr(item.id, `${where}: id mancante`);
    if (seen.has(id)) throw new Error(`${where}: id duplicato «${id}»`);
    seen.add(id);
    const label = item.label === undefined ? `Tappa tecnica ${i + 1}` : requiredStr(item.label, `${where}: etichetta non valida`);
    const lat = num(item.lat, `${where}: latitudine non valida`);
    const lon = num(item.lon, `${where}: longitudine non valida`);
    if (!validLatLon(lat, lon)) throw new Error(`${where}: coordinate non valide`);
    assertWithinBounds(lat, lon, where, bbox, areaName);
    return { id, label, lat, lon };
  });
}

export function parseKids(raw: unknown): ScenarioKid[] {
  if (!Array.isArray(raw)) throw new Error('elenco bambini mancante');
  checkCount(raw, MAX_KIDS, 'bambini');
  return raw.map((item, i) => {
    const where = `bambino ${i + 1}`;
    if (!isRecord(item)) throw new Error(`${where}: formato non valido`);
    const id = str(item.id, `s${i}`, `${where}: id non valido`);
    const nome = requiredStr(item.nome, `${where}: nome mancante`);
    const via = requiredStr(item.via, `${where}: via mancante`);
    const civico = str(item.civico, '', `${where}: civico non valido`);
    const cap = str(item.cap, '', `${where}: CAP non valido`);
    const comune = str(item.comune, '', `${where}: comune non valido`);
    const usaAndata = bool(item.usaAndata, true, `${where}: usa andata non valido`);
    const usaRitorno = bool(item.usaRitorno, true, `${where}: usa ritorno non valido`);
    if (!usaAndata && !usaRitorno) throw new Error(`${where}: né andata né ritorno`);
    const viaRitorno = item.viaRitorno === undefined ? via : str(item.viaRitorno, '', `${where}: via ritorno non valida`);
    const civicoRitorno = item.civicoRitorno === undefined ? '' : str(item.civicoRitorno, '', `${where}: civico ritorno non valido`);
    const capRitorno = item.capRitorno === undefined ? cap : str(item.capRitorno, '', `${where}: CAP ritorno non valido`);
    const comuneRitorno =
      item.comuneRitorno === undefined ? comune : str(item.comuneRitorno, '', `${where}: comune ritorno non valido`);
    if (usaRitorno && !viaRitorno.trim()) throw new Error(`${where}: via ritorno mancante`);
    const wc = bool(item.wc, false, `${where}: carrozzina non valida`);
    return {
      id,
      nome,
      via,
      civico,
      cap,
      comune,
      usaAndata,
      usaRitorno,
      viaRitorno,
      civicoRitorno,
      capRitorno,
      comuneRitorno,
      wc,
    };
  });
}
