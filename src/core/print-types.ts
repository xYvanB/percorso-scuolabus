import type { Direction, RoutePlan, SolveResult } from './types';
import type { ScheduleResult } from './schedule';

export interface DirResultLike {
  result: SolveResult;
  sched: ScheduleResult;
  prepared?: unknown;
}

export type DirResultsMap = Partial<Record<Direction, DirResultLike>>;

export type { RoutePlan };
