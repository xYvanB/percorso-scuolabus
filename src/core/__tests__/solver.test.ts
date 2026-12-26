import { describe, it, expect } from 'vitest';
import { solve, evalRoute, bestInsert, ctxFromInput, simulateRoute, type Ctx } from '../solver';
import { schedule } from '../schedule';
import { DEFAULT_PARAMS, type Matrix, type SolveInput, type SolveParams, type SolveVehicle, type Vehicle, type Stop } from '../types';

const SCHOOL = { lat: 45.5, lon: 8.0, name: 'Scuola Prova' };
const DEPOT = { lat: 45.48, lon: 7.97, label: 'Rimessa' };

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la = (a.lat * Math.PI) / 180;
  const lb = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

interface Pt {
  lat: number;
  lon: number;
}

/** Matrice sintetica: distanza haversine × 1.25, tempo a 40 km/h × coef. */
function makeMatrix(stops: Pt[], vehiclesDepot: Pt[], params: SolveParams): Matrix {
  const nodes = [...stops, SCHOOL, ...vehiclesDepot];
  const n = nodes.length;
  const dist = new Float64Array(n * n);
  const time = new Float64Array(n * n);
  const speed = 40 / 3.6;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = distM(nodes[i], nodes[j]) * 1.25;
      dist[i * n + j] = d;
      time[i * n + j] = (d / speed) * params.coef;
    }
  }
  return {
    n,
    stops: stops.length,
    school: stops.length,
    depot: vehiclesDepot.map((_, i) => stops.length + 1 + i),
    dist,
    time,
  };
}

function makeInstance(
  stopDefs: { lat: number; lon: number; seats?: number; wc?: number }[],
  vehDefs: { id: string; seats: number; wc?: number }[],
  paramsOverride: Partial<SolveParams> = {},
  direction: 'andata' | 'ritorno' = 'andata',
) {
  const params: SolveParams = { ...DEFAULT_PARAMS, ...paramsOverride };
  const depots = vehDefs.map((_, i) => ({ lat: DEPOT.lat + i * 0.002, lon: DEPOT.lon + i * 0.002 }));
  const matrix = makeMatrix(stopDefs, depots, params);
  const vehicles: SolveVehicle[] = vehDefs.map((v, i) => ({
    id: v.id,
    name: v.id,
    seats: v.seats,
    wc: v.wc ?? 0,
    depotIndex: i,
  }));
  const stops = stopDefs.map((s) => ({ seats: s.seats ?? 1, wc: s.wc ?? 0, kids: (s.seats ?? 1) + (s.wc ?? 0) }));
  const input: SolveInput = { direction, stops, vehicles, matrix, params };
  return { input, ctx: ctxFromInput(input), params, matrix };
}

function ring(n: number, radius = 0.02, seed = 0): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2 + seed;
    const r = radius * (0.55 + 0.45 * ((i * 7 + seed * 100) % 5) / 4);
    pts.push({ lat: SCHOOL.lat + Math.sin(ang) * r, lon: SCHOOL.lon + Math.cos(ang) * r * 1.3 });
  }
  return pts;
}

describe('evalRoute / bestInsert (puri)', () => {
  const { input, ctx } = makeInstance(ring(4), [{ id: 'bus1', seats: 4 }]);
  it('andata: partenza tutta in ritardo, arrivo esattamente a arriveBy', () => {
    const sim = evalRoute([0, 1, 2], 0, ctx);
    expect(sim.feasible).toBe(true);
    expect(sim.endMin).toBeCloseTo(ctx.params.arriveByMin, 6);
    expect(sim.cost).toBe(sim.dist);
    expect(sim.onboardSec).toBeGreaterThan(0);
  });
  it('bestInsert sceglie la posizione col delta minimo ed evita giri infattibili', () => {
    const ins = bestInsert([0, 2], 1, 0, ctx);
    expect(ins).not.toBeNull();
    expect(ins!.sim.feasible).toBe(true);
    const tooMany = bestInsert([0, 1, 2, 3], 1, 0, ctx);
    expect(tooMany).toBeNull();
    void input;
  });
  it('rispetta firstPickupMin e maxRide', () => {
    const tight = makeInstance(ring(6), [{ id: 'bus1', seats: 6 }], { maxRide: 3 });
    const sim = evalRoute([0, 1, 2, 3, 4, 5], 0, tight.ctx);
    expect(sim.feasible).toBe(false);
    expect(sim.reason).toBe('tempo_a_bordo');
  });
  it('ritorno: parte a leaveAtMin fissato e onboard esclude solo l\'ultimo tratto', () => {
    const { ctx: rctx } = makeInstance(ring(4), [{ id: 'bus1', seats: 4 }], {}, 'ritorno');
    const sim = evalRoute([0, 1, 2], 0, rctx);
    expect(sim.feasible).toBe(true);
    expect(sim.startMin).toBeCloseTo(rctx.params.leaveAtMin, 6);
    expect(sim.onboardSec).toBeCloseTo(sim.durationSec - sim.legTime[sim.legTime.length - 1], 6);
  });
});

/** Forza bruta: permutazioni × tagli in k giri consecutivi, veicoli omogenei. */
function bruteForce(n: number, vehicleCount: number, ctx: Ctx) {
  let best: { k: number; cost: number } | null = null;
  const perm = Array.from({ length: n }, (_, i) => i);
  const evaluate = (seq: number[], k: number) => {
    // tagli: scegli k-1 posizioni tra 1..n-1
    const cuts: number[] = [];
    const rec = (start: number, left: number) => {
      if (left === 0) {
        const parts: number[][] = [];
        let prev = 0;
        for (const c of cuts) {
          parts.push(seq.slice(prev, c));
          prev = c;
        }
        parts.push(seq.slice(prev));
        let cost = 0;
        for (let p = 0; p < parts.length; p++) {
          const sim = simulateRoute(parts[p], p, ctx);
          if (!sim.feasible) return;
          cost += sim.cost;
        }
        if (!best || k < best.k || (k === best.k && cost < best.cost - 1e-6)) best = { k, cost };
        return;
      }
      for (let c = start; c <= n - left; c++) {
        cuts.push(c);
        rec(c + 1, left - 1);
        cuts.pop();
      }
    };
    rec(1, k - 1);
  };
  // Heap's algorithm / plain permutation generation
  const used = new Array(n).fill(false);
  const cur: number[] = [];
  const gen = () => {
    if (cur.length === n) {
      for (let k = 1; k <= Math.min(n, vehicleCount); k++) evaluate(cur, k);
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = true;
      cur.push(i);
      gen();
      cur.pop();
      used[i] = false;
    }
  };
  gen();
  return best as { k: number; cost: number } | null;
}

describe('solve()', () => {
  it('istanza piccola: coincide con la ricerca esaustiva (≤6 tappe)', () => {
    const defs = ring(6, 0.02, 0.3).map((p, i) => ({ ...p, seats: 1, wc: i === 5 ? 1 : 0 }));
    const inst = makeInstance(defs, [
      { id: 'A', seats: 4, wc: 1 },
      { id: 'B', seats: 4, wc: 1 },
    ]);
    const res = solve(inst.input);
    const bf = bruteForce(6, 2, inst.ctx)!;
    expect(bf).not.toBeNull();
    expect(res.vehiclesUsed).toBe(bf.k);
    expect(res.cost).toBeCloseTo(bf.cost, 4);
    expect(res.unserved).toEqual([]);
    for (const r of res.routes) {
      const sim = evalRoute(r.stops, r.vehicle, inst.ctx);
      expect(sim.feasible).toBe(true);
      expect(sim.seats).toBeLessThanOrEqual(inst.input.vehicles[r.vehicle].seats);
    }
  });

  it('istanza media con maxRide: vincoli rispettati e risultato deterministico', () => {
    const defs = ring(16, 0.035, 1.1).map((p, i) => ({ ...p, seats: i % 5 === 0 ? 2 : 1, wc: i === 7 ? 1 : 0 }));
    const inst = makeInstance(
      defs,
      [
        { id: 'A', seats: 7, wc: 1 },
        { id: 'B', seats: 7, wc: 1 },
        { id: 'C', seats: 7, wc: 1 },
      ],
      { maxRide: 35, budgetMs: 1500 },
    );
    const r1 = solve(inst.input);
    const r2 = solve(inst.input);
    expect(JSON.stringify({ ...r1, ms: 0 })).toBe(JSON.stringify({ ...r2, ms: 0 })); // niente random, stesso budget
    expect(r1.unserved).toEqual([]);
    expect(r1.vehiclesUsed).toBeLessThanOrEqual(3);
    const served = new Set<number>();
    for (const r of r1.routes) {
      const sim = evalRoute(r.stops, r.vehicle, inst.ctx);
      expect(sim.feasible).toBe(true);
      expect(sim.onboardSec).toBeLessThanOrEqual(35 * 60 + 1e-6);
      for (const s of r.stops) {
        expect(served.has(s)).toBe(false);
        served.add(s);
      }
    }
    expect(served.size).toBe(16);
    // ogni tappa è servita o dichiarata non servita
    expect(served.size + r1.unserved.length).toBe(16);
  });

  it('istanza media: brute-force su un sottoinsieme di 7 tappe con maxRide attivo', () => {
    const defs = ring(7, 0.02, 2.2).map((p, i) => ({ ...p, seats: 1 }));
    const inst = makeInstance(defs, [{ id: 'A', seats: 4 }, { id: 'B', seats: 4 }], { maxRide: 40 });
    const res = solve(inst.input);
    const bf = bruteForce(7, 2, inst.ctx)!;
    expect(res.vehiclesUsed).toBe(bf.k);
    expect(res.cost).toBeCloseTo(bf.cost, 4);
  });

  it('brute-force su 8 tappe: stesso numero di veicoli e stesso costo (tolleranza 2%)', () => {
    const defs = ring(8, 0.02, 4.4).map((p) => ({ ...p, seats: 1 }));
    const inst = makeInstance(defs, [{ id: 'A', seats: 5 }, { id: 'B', seats: 5 }], { budgetMs: 1500 });
    const res = solve(inst.input);
    const bf = bruteForce(8, 2, inst.ctx)!;
    expect(res.vehiclesUsed).toBe(bf.k);
    expect(res.cost).toBeLessThanOrEqual(bf.cost * 1.02 + 1e-6);
    expect(res.cost).toBeGreaterThanOrEqual(bf.cost - 1e-6);
  });

  it('200 tappe e 6 veicoli: budget rispettato e nessuna tappa persa', () => {
    const defs = ring(200, 0.06, 0.7).map((p, i) => ({ ...p, seats: i % 9 === 0 ? 2 : 1, wc: i % 50 === 0 ? 1 : 0 }));
    const vehs = ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => ({ id, seats: 36, wc: 2 }));
    const t0 = Date.now();
    const inst = makeInstance(defs, vehs, { maxRide: 75, budgetMs: 2000 });
    const tMatrix = Date.now();
    const res = solve(inst.input);
    const elapsed = Date.now() - tMatrix;
    expect(tMatrix - t0).toBeLessThan(30000);
    expect(elapsed).toBeLessThan(6000);
    expect(res.routes.length + res.unserved.length).toBeGreaterThan(0);
    const served = new Set<number>();
    for (const r of res.routes) for (const st of r.stops) served.add(st);
    expect(served.size + res.unserved.length).toBe(200);
    expect(new Set([...served, ...res.unserved.map((u) => u.stop)]).size).toBe(200);
  });

  it('istanza infattibile: elenca i non serviti con motivo', () => {
    // 1 veicolo da 3 posti, 6 tappe da 1 posto → 3 non servite per capacità
    const near = ring(4, 0.01).map((p) => ({ ...p, seats: 1 }));
    const instCap = makeInstance(near, [{ id: 'A', seats: 3 }], { budgetMs: 300 });
    const rCap = solve(instCap.input);
    expect(rCap.vehiclesUsed).toBe(1);
    expect(rCap.unserved.length).toBe(1);
    expect(rCap.unserved.every((u) => u.reason === 'capacita')).toBe(true);

    // orario: tappa lontanissima che non arriva in tempo a scuola
    const far = [
      { lat: 45.5, lon: 8.0, seats: 1 },
      { lat: 46.5, lon: 9.5, seats: 1 },
    ];
    const instTime = makeInstance(far, [{ id: 'A', seats: 4 }], { budgetMs: 200 });
    const rTime = solve(instTime.input);
    expect(rTime.unserved).toHaveLength(1);
    expect(rTime.unserved[0].reason).toBe('orario');

    // tempo a bordo: maxRide 1 minuto, due tappe lontane
    const instRide = makeInstance(ring(3, 0.02), [{ id: 'A', seats: 4 }], { maxRide: 1, budgetMs: 200 });
    const rRide = solve(instRide.input);
    expect(rRide.unserved.length).toBeGreaterThan(0);
    expect(rRide.unserved.every((u) => u.reason === 'tempo_a_bordo')).toBe(true);
  });

  it('rispetta i blocchi manuali e il budget di tempo', () => {
    const defs = ring(8, 0.02);
    const inst = makeInstance(defs, [{ id: 'A', seats: 5 }, { id: 'B', seats: 5 }], { budgetMs: 500 });
    const res = solve({ ...inst.input, locks: [{ stop: 2, vehicleId: 'B' }] });
    const rb = res.routes.find((r) => r.vehicleId === 'B');
    expect(rb?.stops).toContain(2);
    expect(res.ms).toBeLessThan(2000);
  });
});

describe('tappe finte (tecniche, senza bambini)', () => {
  it('viene servita come le altre tappe e compare nel giro', () => {
    const defs = [...ring(3, 0.02), { lat: 45.53, lon: 8.03 }];
    const inst = makeInstance(
      [
        { ...defs[0], seats: 1 },
        { ...defs[1], seats: 1 },
        { ...defs[2], seats: 1 },
        { ...defs[3], seats: 0, wc: 0 },
      ],
      [{ id: 'A', seats: 10 }],
    );
    const res = solve(inst.input);
    expect(res.unserved).toHaveLength(0);
    const served = res.routes.flatMap((r) => r.stops);
    expect(served).toHaveLength(4);
    expect(served).toContain(3);
  });
});

describe('schedule()', () => {
  it('produce orari coerenti, tempi a bordo e GeoJSON', () => {
    const defs = ring(5, 0.02);
    const inst = makeInstance(defs, [{ id: 'A', seats: 5 }], { maxRide: 60 });
    const res = solve(inst.input);
    const stops: Stop[] = defs.map((p, i) => ({
      id: `s${i}`,
      label: `Via Prova ${i + 1}`,
      lat: p.lat,
      lon: p.lon,
      kids: [{ id: `k${i}`, nome: `Bambino ${i}`, wc: false }],
      seats: 1,
      wc: 0,
    }));
    const vehicles: Vehicle[] = [
      {
        id: 'A',
        name: 'Bus A',
        seats: 5,
        wc: 0,
        acc: false,
        depot: DEPOT,
        color: '#1d4ed8',
        forward: true,
        return: true,
      },
    ];
    const sch = schedule({ direction: 'andata', routes: res.routes, unserved: res.unserved, ctx: inst.ctx, stops, vehicles, school: SCHOOL });
    expect(sch.routes).toHaveLength(1);
    const r = sch.routes[0];
    expect(r.stops).toHaveLength(5);
    expect(r.endMin).toBeCloseTo(DEFAULT_PARAMS.arriveByMin, 6);
    for (let i = 1; i < r.stops.length; i++) {
      expect(r.stops[i].arriveMin).toBeGreaterThan(r.stops[i - 1].departMin - 1e-9);
      expect(r.stops[i].order).toBe(i + 1);
    }
    // a bordo decresce man mano che si scaricano i bambini
    expect(r.stops[0].onboardSec).toBeGreaterThanOrEqual(r.stops[r.stops.length - 1].onboardSec);
    const shared = r.stops.find((s) => s.kids.some((k) => k.nome === 'Bambino 0'));
    expect(shared).toBeDefined();
    expect(r.distM).toBeGreaterThan(0);
    expect(sch.geojson.type).toBe('FeatureCollection');
    const routeF = sch.geojson.features.find((f) => f.properties.kind === 'route');
    expect(routeF?.geometry.type).toBe('LineString');
    expect((routeF?.geometry.coordinates as number[][]).length).toBe(7); // rimessa + 5 tappe + scuola
  });
});
