// Tipi del dominio Percorso Scuolabus.
export interface LatLon {
  lat: number;
  lon: number;
}

export type Direction = 'andata' | 'ritorno';

export interface Kid {
  id: string;
  nome: string;
  wc: boolean;
}

/** Una tappa = un indirizzo (per direzione). Bambini allo stesso indirizzo = una tappa. */
export interface Stop {
  id: string;
  label: string;
  lat: number;
  lon: number;
  kids: Kid[];
  seats: number; // bambini senza carrozzina
  wc: number; // bambini in carrozzina
}

export interface Vehicle {
  id: string;
  name: string;
  seats: number;
  wc: number;
  acc: boolean; // accompagnatore: riduce seats di 1
  depot: LatLon & { label?: string };
  color: string;
  forward: boolean; // disponibile andata
  return: boolean; // disponibile ritorno
  returnToDepot?: boolean;
}

export interface School extends LatLon {
  name: string;
}

export interface SolveParams {
  /** sosta base per tappa, secondi */
  service: number;
  /** secondi in più per bambino alla sosta */
  servicePerKid: number;
  /** coefficiente sui tempi di percorrenza (default 1.15) */
  coef: number;
  /** minuti massimi a bordo per bambino; null = nessun limite */
  maxRide: number | null;
  /** obiettivo della fase 2 (fase 1 = numero veicoli) */
  objective: 'dist' | 'time';
  /** andata: prima salita consentita (minuti da mezzanotte); null = nessun limite */
  firstPickupMin: number | null;
  /** andata: ora di ingresso a scuola (minuti da mezzanotte) */
  arriveByMin: number;
  /** ritorno: ora di uscita da scuola (minuti da mezzanotte) */
  leaveAtMin: number;
  /** andata: finestra di partenza dalla rimessa (minuti da mezzanotte) */
  sLoMin: number;
  sHiMin: number;
  /** ritorno: rientro in rimessa a fine giro */
  returnDepot: boolean;
  /** budget ricerca locale in ms */
  budgetMs: number;
}

export const DEFAULT_PARAMS: SolveParams = {
  service: 20,
  servicePerKid: 8,
  coef: 1.15,
  maxRide: 45,
  objective: 'dist',
  firstPickupMin: 6 * 60 + 50,
  arriveByMin: 8 * 60,
  leaveAtMin: 13 * 60 + 30,
  sLoMin: 6 * 60 + 30,
  sHiMin: 8 * 60,
  returnDepot: true,
  budgetMs: 3000,
};

/** Matrice dei costi: nodi = tappe (0..stops-1), scuola (school), rimesse (depot[i] per veicolo i). */
export interface Matrix {
  n: number;
  stops: number;
  school: number;
  depot: number[];
  /** metri */
  dist: Float64Array | number[];
  /** secondi, già moltiplicati per coef */
  time: Float64Array | number[];
}

export interface SolveVehicle {
  id: string;
  name: string;
  /** posti effettivi per bambini normali (seats - acc) */
  seats: number;
  wc: number;
  depotIndex: number;
}

export interface SolveLock {
  stop: number;
  vehicleId: string;
}

export interface SolveInput {
  direction: Direction;
  stops: { seats: number; wc: number; kids?: number }[];
  vehicles: SolveVehicle[];
  matrix: Matrix;
  params: SolveParams;
  /** assegnazioni bloccate a mano (tappa → veicolo) */
  locks?: SolveLock[];
}

export type UnservedReason = 'capacita' | 'orario' | 'tempo_a_bordo' | 'nessun_veicolo' | 'da_correggere';

export interface RouteEval {
  feasible: boolean;
  reason?: UnservedReason;
  /** metri totali del giro */
  dist: number;
  /** secondi totali di servizio+sosta (D) */
  durationSec: number;
  /** partenza dalla rimessa / dalla scuola (minuti da mezzanotte) */
  startMin: number;
  /** arrivo a scuola (andata) o fine giro (ritorno), minuti */
  endMin: number;
  /** secondi a bordo massimi del giro */
  onboardSec: number;
  seats: number;
  wc: number;
  /** costo obiettivo (m o s) */
  cost: number;
}

export interface Unserved {
  stop: number;
  reason: UnservedReason;
}

export interface RoutePlan {
  vehicle: number;
  vehicleId: string;
  /** indici delle tappe in ordine di visita */
  stops: number[];
  eval: RouteEval;
}

export interface SolveResult {
  direction: Direction;
  routes: RoutePlan[];
  unserved: Unserved[];
  vehiclesUsed: number;
  dist: number;
  durationSec: number;
  cost: number;
  ms: number;
}

export interface RouteGeometry {
  vehicleId: string;
  color: string;
  line: [number, number][]; // [lon, lat]
}

export interface ScheduledStop {
  stop: number;
  order: number;
  arriveMin: number;
  departMin: number;
  legDistM: number;
  legTimeSec: number;
  rideSec: number;
  onboardSec: number;
  kids: Kid[];
  seats: number;
  wc: number;
  label: string;
  lat: number;
  lon: number;
}

export interface ScheduledRoute {
  vehicleId: string;
  vehicleName: string;
  color: string;
  direction: Direction;
  startMin: number;
  endMin: number;
  distM: number;
  durationSec: number;
  onboardSec: number;
  seats: number;
  seatsCap: number;
  wc: number;
  wcCap: number;
  stops: ScheduledStop[];
  line: [number, number][];
}
