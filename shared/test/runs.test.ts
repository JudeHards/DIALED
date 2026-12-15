import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { runSchema, saveRunSchema, paceSecondsPerKm, weeklyRunSummary, weekBounds, type Run } from '../src';

function run(overrides: Partial<Run> = {}): Run {
  return runSchema.parse({ id: randomUUID(), name: 'Morning Run', version: 0, source: 'manual', startedAt: '2026-12-14T07:00:00.000Z',
    distanceM: 5000, movingTimeS: 1500, ...overrides });
}

describe('run contract', () => {
  it('fills optional fields with explicit nulls and keeps Strava IDs as strings', () => {
    expect(run()).toMatchObject({ stravaActivityId: null, elapsedTimeS: null, avgHeartRate: null, indoor: false, routePolyline: null, runType: null, rpe: null, notes: null });
    const imported = run({ source: 'strava', stravaActivityId: '12345678901234', avgHeartRate: 151 });
    expect(imported.stravaActivityId).toBe('12345678901234');
  });
  it('ties the Strava activity ID to the Strava source', () => {
    expect(runSchema.safeParse({ ...run(), source: 'strava' }).success).toBe(false);
    expect(runSchema.safeParse({ ...run(), stravaActivityId: '42' }).success).toBe(false);
  });
  it('rejects out-of-range values, unknown fields and blank notes', () => {
    for (const bad of [{ distanceM: -1 }, { movingTimeS: 0 }, { movingTimeS: 1.5 }, { rpe: 11 }, { avgHeartRate: 400 }, { runType: 'jog' }, { notes: '   ' }, { name: '' }, { extra: true }]) {
      expect(runSchema.safeParse({ ...run(), ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(runSchema.safeParse({ ...run(), distanceM: 0, indoor: true }).success).toBe(true);
  });
  it('validates save payloads like workouts and routines', () => {
    expect(saveRunSchema.safeParse({ run: run(), expectedVersion: 0, mutationId: randomUUID() }).success).toBe(true);
    expect(saveRunSchema.safeParse({ run: run(), expectedVersion: 0 }).success).toBe(false);
  });
});

describe('pace and weekly running totals', () => {
  it('computes pace over moving time and returns null without distance', () => {
    expect(paceSecondsPerKm(5000, 1500)).toBe(300);
    expect(paceSecondsPerKm(10_000, 3125)).toBeCloseTo(312.5);
    expect(paceSecondsPerKm(0, 1500)).toBeNull();
  });
  it('totals runs that started in the local Monday–Sunday week', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    const runs = [
      run({ startedAt: '2026-12-14T07:00:00.000Z', distanceM: 5000, movingTimeS: 1500 }),
      run({ startedAt: '2026-12-20T22:00:00.000Z', distanceM: 10_000, movingTimeS: 3000 }),
      run({ startedAt: '2026-12-13T23:30:00.000Z', distanceM: 8000, movingTimeS: 2400 }),
      run({ startedAt: '2026-12-21T00:30:00.000Z', distanceM: 3000, movingTimeS: 900 }),
    ];
    expect(weeklyRunSummary(runs, 'UTC', now)).toMatchObject({ start: '2026-12-14', endExclusive: '2026-12-21', distanceM: 15_000, movingTimeS: 4500, count: 2 });
    // In Auckland (UTC+13 in December) the Sunday-night UTC run is already Monday.
    expect(weeklyRunSummary(runs, 'Pacific/Auckland', now)).toMatchObject({ start: '2026-12-14', count: 2, distanceM: 13_000 });
  });
  it('shares week boundaries with the lifting summary', () => {
    expect(weekBounds('Europe/Dublin', new Date('2026-10-07T12:00:00Z'))).toEqual({ start: '2026-10-05', endExclusive: '2026-10-12' });
    expect(weekBounds('America/New_York', new Date('2026-11-01T12:00:00Z')).start).toBe('2026-10-26');
  });
});
