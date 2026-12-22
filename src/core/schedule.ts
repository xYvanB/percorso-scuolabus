// Trasforma il risultato del solver in orari per tappa, tempi a bordo e GeoJSON per la mappa.
import { simulateRoute, type Ctx } from './solver';
import type {
  Direction,
  Kid,
  RoutePlan,
  ScheduledRoute,
  ScheduledStop,
  School,
  Stop,
  Unserved,
  UnservedReason,
  Vehicle,
} from './types';

export interface ScheduleInput {
  direction: Direction;
  routes: RoutePlan[];
  unserved: Unserved[];
  ctx: Ctx;
  stops: Stop[];
  vehicles: Vehicle[];
  school: School;
}

export interface UnservedStop {
  stop: number;
  label: string;
  lat: number;
  lon: number;
  kids: Kid[];
  reason: UnservedReason;
}

export interface RouteFeatureProps {
  kind: 'route';
  direction: Direction;
  vehicleId: string;
  color: string;
}

export interface StopFeatureProps {
  kind: 'stop' | 'school' | 'depot';
  direction: Direction;
  vehicleId?: string;
  color?: string;
  order?: number;
  stopIndex?: number;
  label?: string;
  timeMin?: number;
}

export interface GeoFeature<P = Record<string, unknown>> {
  type: 'Feature';
  geometry: { type: 'LineString' | 'Point'; coordinates: number[] | number[][] };
  properties: P;
}

export interface ScheduleResult {
  direction: Direction;
  routes: ScheduledRoute[];
  unserved: UnservedStop[];
  geojson: { type: 'FeatureCollection'; features: GeoFeature<RouteFeatureProps | StopFeatureProps>[] };
  distM: number;
  durationSec: number;
  vehiclesUsed: number;
}

export function schedule(input: ScheduleInput): ScheduleResult {
  const { direction, ctx, stops, vehicles, school, routes: plans, unserved } = input;
  const vByIndex = vehicles;
  const routes: ScheduledRoute[] = [];
  const features: GeoFeature<RouteFeatureProps | StopFeatureProps>[] = [];

  for (const plan of plans) {
    const veh = vByIndex[plan.vehicle];
    if (!veh) continue;
    const sim = simulateRoute(plan.stops, plan.vehicle, ctx);
    const startPoint = direction === 'andata' ? veh.depot : school;
    const endPoint = direction === 'andata' ? school : ctx.params.returnDepot ? veh.depot : null;
    const line: [number, number][] = [[startPoint.lon, startPoint.lat]];
    const scheduledStops: ScheduledStop[] = [];
    let cumOnboard = 0;

    for (let i = 0; i < plan.stops.length; i++) {
      const si = plan.stops[i];
      const st = stops[si];
      const kids = st?.kids ?? [];
      cumOnboard += direction === 'andata' ? kids.length : 0;
      const arriveSec = sim.arriveSec[i];
      const departSec = sim.departSec[i];
      const rideSec =
        direction === 'andata' ? Math.max(0, sim.endSec - departSec) : Math.max(0, arriveSec - sim.startSec);
      const onboardSec =
        direction === 'andata'
          ? Math.max(0, sim.endSec - departSec)
          : Math.max(0, arriveSec - sim.startSec);
      scheduledStops.push({
        stop: si,
        order: i + 1,
        arriveMin: arriveSec / 60,
        departMin: departSec / 60,
        legDistM: sim.legDist[i] ?? 0,
        legTimeSec: sim.legTime[i] ?? 0,
        rideSec,
        onboardSec,
        kids,
        seats: st?.seats ?? 0,
        wc: st?.wc ?? 0,
        label: st?.label ?? `Tappa ${si + 1}`,
        lat: st?.lat ?? 0,
        lon: st?.lon ?? 0,
      });
      if (st) line.push([st.lon, st.lat]);
      if (st) {
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [st.lon, st.lat] },
          properties: {
            kind: 'stop',
            direction,
            vehicleId: veh.id,
            color: veh.color,
            order: i + 1,
            stopIndex: si,
            label: st.label,
            timeMin: arriveSec / 60,
          },
        });
      }
    }
    if (endPoint) line.push([endPoint.lon, endPoint.lat]);

    const sr: ScheduledRoute = {
      vehicleId: veh.id,
      vehicleName: veh.name,
      color: veh.color,
      direction,
      startMin: sim.startSec / 60,
      endMin: sim.endSec / 60,
      distM: sim.dist,
      durationSec: sim.durationSec,
      onboardSec: sim.onboardSec,
      seats: sim.seats,
      seatsCap: veh.seats - (veh.acc ? 1 : 0),
      wc: sim.wc,
      wcCap: veh.wc,
      stops: scheduledStops,
      line,
    };
    routes.push(sr);
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: line },
      properties: { kind: 'route', direction, vehicleId: veh.id, color: veh.color },
    });
  }

  features.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [school.lon, school.lat] },
    properties: { kind: 'school', direction, label: school.name },
  });
  for (const veh of vehicles) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [veh.depot.lon, veh.depot.lat] },
      properties: { kind: 'depot', direction, vehicleId: veh.id, color: veh.color, label: veh.depot.label || 'Rimessa' },
    });
  }

  const unservedOut: UnservedStop[] = unserved.map((u) => {
    const st = stops[u.stop];
    return {
      stop: u.stop,
      label: st?.label ?? `Tappa ${u.stop + 1}`,
      lat: st?.lat ?? 0,
      lon: st?.lon ?? 0,
      kids: st?.kids ?? [],
      reason: u.reason,
    };
  });

  let distM = 0;
  let durationSec = 0;
  for (const r of routes) {
    distM += r.distM;
    durationSec += r.durationSec;
  }

  return {
    direction,
    routes,
    unserved: unservedOut,
    geojson: { type: 'FeatureCollection', features },
    distM,
    durationSec,
    vehiclesUsed: routes.length,
  };
}

export const REASON_LABEL: Record<UnservedReason, string> = {
  capacita: 'capacità',
  orario: 'orario',
  tempo_a_bordo: 'tempo a bordo',
  nessun_veicolo: 'nessun veicolo disponibile',
  da_correggere: 'indirizzo da correggere',
};
