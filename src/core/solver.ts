// Solver euristico deterministico per una scuola / un orario per direzione.
// Fasi: inserimento regret-2 → "svuota il giro più corto se riesci a reinfilare tutte le tappe"
// → ricerca locale (relocate + swap) con budget in ms. Obiettivo: (1) veicoli usati, (2) km o tempo.
// Nessun generatore casuale: a parità di input e budget il risultato è lo stesso.
import { normNum } from './norm.mjs';
import type {
  Matrix,
  RouteEval,
  RoutePlan,
  SolveInput,
  SolveParams,
  SolveResult,
  Unserved,
  UnservedReason,
} from './types';

export interface Ctx {
  direction: 'andata' | 'ritorno';
  params: SolveParams;
  matrix: Matrix;
  stops: { seats: number; wc: number; kids: number }[];
  vehicles: { id: string; name: string; seats: number; wc: number; depotIndex: number }[];
}

export interface RouteSim extends RouteEval {
  startSec: number;
  endSec: number;
  arriveSec: number[];
  departSec: number[];
  legDist: number[];
  legTime: number[];
}

export function ctxFromInput(input: SolveInput): Ctx {
  return {
    direction: input.direction,
    params: input.params,
    matrix: input.matrix,
    stops: input.stops.map((s) => ({
      seats: s.seats,
      wc: s.wc,
      kids: s.kids ?? s.seats + s.wc,
    })),
    vehicles: input.vehicles.map((v) => ({
      id: v.id,
      name: v.name,
      seats: v.seats + 0,
      wc: v.wc,
      depotIndex: v.depotIndex,
    })),
  };
}

function tTime(m: Matrix, a: number, b: number): number {
  return Number(m.time[a * m.n + b]);
}
function tDist(m: Matrix, a: number, b: number): number {
  return Number(m.dist[a * m.n + b]);
}

/** Simula un giro: tempi, distanze, fattibilità. Unica fonte di verità per evalRoute e schedule. */
export function simulateRoute(stopSeq: number[], vehicleIdx: number, ctx: Ctx): RouteSim {
  const { matrix: M, params: P, direction } = ctx;
  const v = ctx.vehicles[vehicleIdx];
  const n = stopSeq.length;
  let seats = 0;
  let wc = 0;
  for (const s of stopSeq) {
    seats += ctx.stops[s].seats;
    wc += ctx.stops[s].wc;
  }
  const capOk = seats <= v.seats && wc <= v.wc;
  const empty: RouteSim = {
    feasible: capOk,
    reason: capOk ? undefined : 'capacita',
    dist: 0,
    durationSec: 0,
    cost: 0,
    startMin: P.sLoMin,
    endMin: P.sLoMin,
    onboardSec: 0,
    seats,
    wc,
    startSec: P.sLoMin * 60,
    endSec: P.sLoMin * 60,
    arriveSec: [],
    departSec: [],
    legDist: [],
    legTime: [],
  };
  if (n === 0) return empty;

  const serv = stopSeq.map((s) => P.service + P.servicePerKid * ctx.stops[s].kids);
  const arriveRel: number[] = [];
  const departRel: number[] = [];
  const legDist: number[] = [];
  const legTime: number[] = [];
  let cur = 0;
  let dist = 0;
  let tDepotFirst = 0;
  let servFirst = 0;
  let tLastEnd = 0;

  if (direction === 'andata') {
    const depot = M.depot[v.depotIndex];
    let prev = depot;
    for (let i = 0; i < n; i++) {
      const s = stopSeq[i];
      const tt = tTime(M, prev, s);
      const dd = tDist(M, prev, s);
      if (i === 0) tDepotFirst = tt;
      cur += tt;
      dist += dd;
      arriveRel.push(cur);
      cur += serv[i];
      if (i === 0) servFirst = serv[i];
      departRel.push(cur);
      legTime.push(tt);
      legDist.push(dd);
      prev = s;
    }
    const tt = tTime(M, prev, M.school);
    const dd = tDist(M, prev, M.school);
    cur += tt;
    dist += dd;
    legTime.push(tt);
    legDist.push(dd);
  } else {
    const start = M.school;
    let prev = start;
    for (let i = 0; i < n; i++) {
      const s = stopSeq[i];
      const tt = tTime(M, prev, s);
      const dd = tDist(M, prev, s);
      cur += tt;
      dist += dd;
      arriveRel.push(cur);
      cur += serv[i];
      departRel.push(cur);
      legTime.push(tt);
      legDist.push(dd);
      prev = s;
    }
    if (P.returnDepot) {
      const depot = M.depot[v.depotIndex];
      const tt = tTime(M, prev, depot);
      const dd = tDist(M, prev, depot);
      cur += tt;
      dist += dd;
      legTime.push(tt);
      legDist.push(dd);
      tLastEnd = tt;
    }
  }

  const D = cur;
  let startSec: number;
  let timeOk = true;
  let onboardSec: number;
  if (direction === 'andata') {
    const sLo = P.sLoMin * 60;
    const sHi = P.sHiMin * 60;
    const arriveBy = P.arriveByMin * 60;
    startSec = Math.min(sHi, arriveBy - D);
    const earliest =
      P.firstPickupMin == null
        ? sLo
        : Math.max(sLo, P.firstPickupMin * 60 - (tDepotFirst + servFirst));
    timeOk = startSec >= earliest - 1e-6;
    onboardSec = D - tDepotFirst - servFirst;
  } else {
    startSec = P.leaveAtMin * 60;
    onboardSec = D - tLastEnd;
  }
  const maxRideSec = P.maxRide == null ? null : P.maxRide * 60;
  const rideOk = maxRideSec == null || onboardSec <= maxRideSec + 1e-6;
  const feasible = capOk && timeOk && rideOk;
  const reason: UnservedReason | undefined = capOk
    ? timeOk
      ? rideOk
        ? undefined
        : 'tempo_a_bordo'
      : 'orario'
    : 'capacita';
  const cost = P.objective === 'dist' ? dist : D;
  return {
    feasible,
    reason,
    dist,
    durationSec: D,
    cost,
    startMin: startSec / 60,
    endMin: (startSec + D) / 60,
    onboardSec: Math.max(0, onboardSec),
    seats,
    wc,
    startSec,
    endSec: startSec + D,
    arriveSec: arriveRel.map((x) => x + startSec),
    departSec: departRel.map((x) => x + startSec),
    legDist,
    legTime,
  };
}

export function evalRoute(stopSeq: number[], vehicleIdx: number, ctx: Ctx): RouteSim {
  return simulateRoute(stopSeq, vehicleIdx, ctx);
}

export interface InsertResult {
  pos: number;
  sim: RouteSim;
  delta: number;
}

/** Migliore posizione in cui inserire `stop` in un giro (null se nessuna posizione fattibile). */
export function bestInsert(
  stopSeq: number[],
  stop: number,
  vehicleIdx: number,
  ctx: Ctx,
  currentCost?: number,
): InsertResult | null {
  const v = ctx.vehicles[vehicleIdx];
  let seats = ctx.stops[stop].seats;
  let wc = ctx.stops[stop].wc;
  for (const s of stopSeq) {
    seats += ctx.stops[s].seats;
    wc += ctx.stops[s].wc;
  }
  if (seats > v.seats || wc > v.wc) return null;
  const base = currentCost ?? (stopSeq.length ? simulateRoute(stopSeq, vehicleIdx, ctx).cost : 0);
  let best: InsertResult | null = null;
  for (let pos = 0; pos <= stopSeq.length; pos++) {
    const next = stopSeq.slice(0, pos).concat(stop, stopSeq.slice(pos));
    const sim = simulateRoute(next, vehicleIdx, ctx);
    if (!sim.feasible) continue;
    const delta = sim.cost - base;
    if (!best || delta < best.delta - 1e-9) best = { pos, sim, delta };
  }
  return best;
}

interface WorkRoute {
  vehicle: number;
  stops: number[];
  sim: RouteSim;
  locked: Set<number>;
}

function makeRoute(vehicle: number, stops: number[], ctx: Ctx, locked?: Set<number>): WorkRoute {
  return { vehicle, stops, sim: simulateRoute(stops, vehicle, ctx), locked: locked ?? new Set() };
}

function totalCost(routes: WorkRoute[]): number {
  let c = 0;
  for (const r of routes) c += r.sim.cost;
  return c;
}

function isBetter(routesA: number, costA: number, routesB: number, costB: number): boolean {
  if (routesA !== routesB) return routesA < routesB;
  return costA < costB - 1e-6;
}

export function solve(input: SolveInput): SolveResult {
  const t0 = nowMs();
  const ctx = ctxFromInput(input);
  const { matrix: M, params: P, direction } = ctx;
  const nStops = ctx.stops.length;
  const lockMap = new Map<number, number>();
  if (input.locks) {
    const vById = new Map<string, number>();
    ctx.vehicles.forEach((v, i) => vById.set(v.id, i));
    for (const l of input.locks) {
      const vi = vById.get(l.vehicleId);
      if (vi != null && l.stop >= 0 && l.stop < nStops) lockMap.set(l.stop, vi);
    }
  }

  let routes: WorkRoute[] = [];
  const unserved: Unserved[] = [];
  const parked = new Set<number>(); // tappe già decise (in un giro o non servite)
  const usedVehicles = new Set<number>();
  let budgetHit = false;
  const outOfTime = () => {
    if (budgetHit) return true;
    if (nowMs() - t0 > P.budgetMs) {
      budgetHit = true;
      return true;
    }
    return false;
  };

  // ---- pre-assegnazione dei blocchi manuali ----
  for (const [stop, vi] of [...lockMap.entries()].sort((a, b) => a[0] - b[0])) {
    parked.add(stop);
    if (usedVehicles.has(vi)) {
      const r = routes.find((x) => x.vehicle === vi)!;
      const ins = bestInsert(r.stops, stop, vi, ctx, r.sim.cost);
      if (ins) {
        r.stops.splice(ins.pos, 0, stop);
        r.sim = ins.sim;
        r.locked.add(stop);
      } else {
        unserved.push({ stop, reason: simulateRoute([stop], vi, ctx).reason ?? 'capacita' });
      }
    } else {
      const sim = simulateRoute([stop], vi, ctx);
      if (sim.feasible) {
        const r = makeRoute(vi, [stop], ctx, new Set([stop]));
        routes.push(r);
        usedVehicles.add(vi);
      } else {
        unserved.push({ stop, reason: sim.reason ?? 'capacita' });
      }
    }
  }

  let free: number[] = [];
  for (let s = 0; s < nStops; s++) if (!parked.has(s)) free.push(s);

  // ---- costruzione: regret-2 tra i giri esistenti, nuovo giro solo se nessuno ci sta ----
  // Motivo più informativo per una tappa che non si riesce a piazzare.
  const diagnose = (stop: number): UnservedReason => {
    let anyCap = false;
    let reason: UnservedReason = 'capacita';
    const rank: Record<UnservedReason, number> = { capacita: 0, nessun_veicolo: 1, da_correggere: 1, tempo_a_bordo: 2, orario: 3 };
    const pick = (r?: UnservedReason) => {
      if (r && rank[r] > rank[reason]) reason = r;
    };
    for (let vi = 0; vi < ctx.vehicles.length; vi++) {
      const v = ctx.vehicles[vi];
      if (ctx.stops[stop].seats > v.seats || ctx.stops[stop].wc > v.wc) continue;
      anyCap = true;
      const existing = routes.filter((r) => r.vehicle === vi);
      if (!existing.length) {
        const sim = simulateRoute([stop], vi, ctx);
        if (!sim.feasible) pick(sim.reason);
      } else {
        for (const r of existing) {
          if (r.sim.seats + ctx.stops[stop].seats > v.seats) continue;
          if (r.sim.wc + ctx.stops[stop].wc > v.wc) continue;
          const sim = simulateRoute([...r.stops, stop], vi, ctx);
          if (!sim.feasible) pick(sim.reason);
        }
      }
    }
    return anyCap ? reason : 'capacita';
  };

  const openNewRoute = (stop: number): boolean => {
    let best: { vi: number; sim: RouteSim } | null = null;
    const left = ctx.vehicles.map((_, i) => i).filter((i) => !usedVehicles.has(i));
    for (const vi of left) {
      const sim = simulateRoute([stop], vi, ctx);
      if (sim.feasible) {
        if (!best || sim.cost < best.sim.cost - 1e-9) best = { vi, sim };
      }
    }
    if (!best) {
      unserved.push({ stop, reason: diagnose(stop) });
      return false;
    }
    routes.push(makeRoute(best.vi, [stop], ctx));
    usedVehicles.add(best.vi);
    return true;
  };

  while (free.length) {
    interface Opt {
      ri: number;
      pos: number;
      delta: number;
      sim: RouteSim;
    }
    let chosen: { stop: number; opt: Opt } | null = null;
    let chosenRegret = -Infinity;
    for (const stop of free) {
      const opts: Opt[] = [];
      for (let ri = 0; ri < routes.length; ri++) {
        const r = routes[ri];
        if (r.sim.seats + ctx.stops[stop].seats > ctx.vehicles[r.vehicle].seats) continue;
        if (r.sim.wc + ctx.stops[stop].wc > ctx.vehicles[r.vehicle].wc) continue;
        const ins = bestInsert(r.stops, stop, r.vehicle, ctx, r.sim.cost);
        if (ins) opts.push({ ri, pos: ins.pos, delta: ins.delta, sim: ins.sim });
      }
      if (!opts.length) continue;
      opts.sort((a, b) => a.delta - b.delta || a.ri - b.ri || a.pos - b.pos);
      const regret = opts.length >= 2 ? opts[1].delta - opts[0].delta : Infinity;
      const better =
        !chosen ||
        regret > chosenRegret + 1e-9 ||
        (Math.abs(regret - chosenRegret) < 1e-9 &&
          (ctx.stops[stop].seats + ctx.stops[stop].wc > ctx.stops[chosen.stop].seats + ctx.stops[chosen.stop].wc ||
            (ctx.stops[stop].seats + ctx.stops[stop].wc === ctx.stops[chosen.stop].seats + ctx.stops[chosen.stop].wc &&
              stop < chosen.stop)));
      if (better) {
        chosen = { stop, opt: opts[0] };
        chosenRegret = regret;
      }
    }
    if (chosen) {
      const r = routes[chosen.opt.ri];
      r.stops.splice(chosen.opt.pos, 0, chosen.stop);
      r.sim = chosen.opt.sim;
      free = free.filter((s) => s !== chosen.stop);
      continue;
    }
    // nessuna tappa entra nei giri esistenti: apri un giro nuovo (o dichiara non servita)
    free.sort((a, b) => {
      const da = ctx.stops[a].seats + ctx.stops[a].wc;
      const db = ctx.stops[b].seats + ctx.stops[b].wc;
      return db - da || a - b;
    });
    const stop = free[0];
    free = free.slice(1);
    openNewRoute(stop);
  }

  const reinsertAll = (stopsToPlace: number[], routeIdxToSkip: number | null): WorkRoute[] | null => {
    const copy = routes.map((r) => ({
      vehicle: r.vehicle,
      stops: r.stops.slice(),
      sim: r.sim,
      locked: new Set(r.locked),
    }));
    if (routeIdxToSkip != null) copy.splice(routeIdxToSkip, 1);
    const order = stopsToPlace.slice().sort((a, b) => {
      const da = ctx.stops[a].seats + ctx.stops[a].wc;
      const db = ctx.stops[b].seats + ctx.stops[b].wc;
      return db - da || a - b;
    });
    for (const stop of order) {
      let best: { ri: number; pos: number; sim: RouteSim; delta: number } | null = null;
      for (let ri = 0; ri < copy.length; ri++) {
        const r = copy[ri];
        const ins = bestInsert(r.stops, stop, r.vehicle, ctx, r.sim.cost);
        if (ins && (!best || ins.delta < best.delta - 1e-9)) {
          best = { ri, pos: ins.pos, sim: ins.sim, delta: ins.delta };
        }
      }
      if (!best) return null;
      const r = copy[best.ri];
      r.stops.splice(best.pos, 0, stop);
      r.sim = best.sim;
    }
    return copy;
  };

  // ---- fase 1: svuota il giro più corto se riesci a reinfilare tutte le tappe ----
  const dissolve = () => {
    let changed = true;
    while (changed) {
      changed = false;
      const order = routes
        .map((r, i) => ({ i, cost: r.sim.cost, len: r.stops.length, veh: r.vehicle }))
        .sort((a, b) => a.cost - b.cost || a.len - b.len || a.veh - b.veh);
      for (const cand of order) {
        if (cand.i >= routes.length) continue;
        const r = routes[cand.i];
        if (r.locked.size > 0) continue; // un giro con tappe bloccate non si svuota
        const next = reinsertAll(r.stops, cand.i);
        if (next) {
          routes = next;
          recomputeUsed();
          changed = true;
          break;
        }
      }
    }
  };
  const recomputeUsed = () => {
    usedVehicles.clear();
    for (const r of routes) usedVehicles.add(r.vehicle);
  };

  dissolve();
  if (!outOfTime()) {
    // ---- fase 2: ricerca locale (relocate + swap), stesso numero di giri o meno ----
    localSearch();
    dissolve(); // un giro può diventare svuotabile dopo i miglioramenti
  }

  function localSearch() {
    let improved = true;
    while (improved && !outOfTime()) {
      improved = false;
      const baseCost = totalCost(routes);
      const baseRoutes = routes.length;
      type Move =
        | { kind: 'within'; ri: number; stops: number[]; sim: RouteSim; cost: number }
        | { kind: 'relocate'; from: number; to: number; fromStops: number[]; fromSim: RouteSim; toStops: number[]; toSim: RouteSim; cost: number; routes: number }
        | { kind: 'swap'; a: number; b: number; aStops: number[]; aSim: RouteSim; bStops: number[]; bSim: RouteSim; cost: number };
      let bestMove: Move | null = null;
      let bestRoutes = baseRoutes;
      let bestCost = baseCost;
      const consider = (mv: Move, nRoutes: number, cost: number) => {
        if (isBetter(nRoutes, cost, bestRoutes, bestCost)) {
          bestRoutes = nRoutes;
          bestCost = cost;
          bestMove = mv;
        }
      };

      // relocate dentro lo stesso giro
      for (let ri = 0; ri < routes.length; ri++) {
        const r = routes[ri];
        const len = r.stops.length;
        if (len < 2) continue;
        for (let i = 0; i < len; i++) {
          if (r.locked.has(r.stops[i])) continue;
          for (let pos = 0; pos < len; pos++) {
            if (pos === i) continue;
            const seq = r.stops.slice();
            const [s] = seq.splice(i, 1);
            seq.splice(pos, 0, s);
            const sim = simulateRoute(seq, r.vehicle, ctx);
            if (!sim.feasible) continue;
            consider(
              { kind: 'within', ri, stops: seq, sim, cost: totalCost(routes) - r.sim.cost + sim.cost },
              baseRoutes,
              totalCost(routes) - r.sim.cost + sim.cost,
            );
          }
        }
      }

      // relocate tra giri diversi
      for (let a = 0; a < routes.length; a++) {
        const ra = routes[a];
        for (let i = 0; i < ra.stops.length; i++) {
          const stop = ra.stops[i];
          if (ra.locked.has(stop)) continue;
          const aStops = ra.stops.slice();
          aStops.splice(i, 1);
          const dropRoute = aStops.length === 0;
          const aSim = dropRoute ? null : simulateRoute(aStops, ra.vehicle, ctx);
          if (aSim && !aSim.feasible) continue; // togliere una tappa non può peggiorare, ma per sicurezza
          for (let b = 0; b < routes.length; b++) {
            if (b === a) continue;
            const rb = routes[b];
            const ins = bestInsert(rb.stops, stop, rb.vehicle, ctx, rb.sim.cost);
            if (!ins) continue;
            const nRoutes = baseRoutes - (dropRoute ? 1 : 0);
            const cost = baseCost - ra.sim.cost - rb.sim.cost + (dropRoute ? 0 : aSim!.cost) + ins.sim.cost;
            consider(
              {
                kind: 'relocate',
                from: a,
                to: b,
                fromStops: aStops,
                fromSim: aSim as RouteSim,
                toStops: rb.stops.slice(0, ins.pos).concat(stop, rb.stops.slice(ins.pos)),
                toSim: ins.sim,
                cost,
                routes: nRoutes,
              },
              nRoutes,
              cost,
            );
          }
        }
      }

      // swap tra giri diversi
      for (let a = 0; a < routes.length; a++) {
        const ra = routes[a];
        for (let b = a + 1; b < routes.length; b++) {
          const rb = routes[b];
          for (let i = 0; i < ra.stops.length; i++) {
            const sa = ra.stops[i];
            if (ra.locked.has(sa)) continue;
            for (let j = 0; j < rb.stops.length; j++) {
              const sb = rb.stops[j];
              if (rb.locked.has(sb)) continue;
              if (sa === sb) continue;
              const aStops = ra.stops.slice();
              const bStops = rb.stops.slice();
              aStops[i] = sb;
              bStops[j] = sa;
              const aSim = simulateRoute(aStops, ra.vehicle, ctx);
              if (!aSim.feasible) continue;
              const bSim = simulateRoute(bStops, rb.vehicle, ctx);
              if (!bSim.feasible) continue;
              const cost = baseCost - ra.sim.cost - rb.sim.cost + aSim.cost + bSim.cost;
              consider(
                { kind: 'swap', a, b, aStops, aSim, bStops, bSim, cost },
                baseRoutes,
                cost,
              );
            }
          }
        }
      }

      if (bestMove) {
        const mv = bestMove as Move;
        if (mv.kind === 'within') {
          routes[mv.ri].stops = mv.stops;
          routes[mv.ri].sim = mv.sim;
        } else if (mv.kind === 'relocate') {
          routes[mv.to].stops = mv.toStops;
          routes[mv.to].sim = mv.toSim;
          if (mv.fromStops.length === 0) {
            routes.splice(mv.from, 1);
            recomputeUsed();
          } else {
            routes[mv.from].stops = mv.fromStops;
            routes[mv.from].sim = mv.fromSim;
          }
        } else {
          routes[mv.a].stops = mv.aStops;
          routes[mv.a].sim = mv.aSim;
          routes[mv.b].stops = mv.bStops;
          routes[mv.b].sim = mv.bSim;
        }
        improved = true;
      }
    }
  }

  routes.sort((a, b) => a.vehicle - b.vehicle);
  unserved.sort((a, b) => a.stop - b.stop);
  const plans: RoutePlan[] = routes.map((r) => ({
    vehicle: r.vehicle,
    vehicleId: ctx.vehicles[r.vehicle].id,
    stops: r.stops,
    eval: r.sim,
  }));
  let dist = 0;
  let durationSec = 0;
  for (const r of routes) {
    dist += r.sim.dist;
    durationSec += r.sim.durationSec;
  }
  return {
    direction,
    routes: plans,
    unserved,
    vehiclesUsed: routes.length,
    dist,
    durationSec,
    cost: P.objective === 'dist' ? dist : durationSec,
    ms: Math.round(nowMs() - t0),
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

// re-export comodi
export { normNum };
export type { SolveInput, SolveParams, SolveResult, RoutePlan, RouteEval, Matrix, Unserved };
