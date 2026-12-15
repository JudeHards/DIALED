import type { Run } from './contracts';
import { localDate, weekBounds } from './summary';

// Seconds per kilometre over moving time. Null when a run recorded no distance.
export function paceSecondsPerKm(distanceM: number, movingTimeS: number): number | null {
  if (!(distanceM > 0) || !(movingTimeS > 0)) return null;
  return movingTimeS / (distanceM / 1000);
}

// Running totals for the same Monday–Sunday week as the lifting summary. A run
// belongs to the local day it started on.
export function weeklyRunSummary(runs: Pick<Run, 'startedAt' | 'distanceM' | 'movingTimeS'>[], timezone: string, now = new Date()) {
  const { start, endExclusive } = weekBounds(timezone, now);
  let distanceM = 0; let movingTimeS = 0; let count = 0;
  for (const run of runs) {
    const day = localDate(new Date(run.startedAt), timezone);
    if (day < start || day >= endExclusive) continue;
    distanceM += run.distanceM; movingTimeS += run.movingTimeS; count += 1;
  }
  return { start, endExclusive, timezone, distanceM, movingTimeS, count };
}
