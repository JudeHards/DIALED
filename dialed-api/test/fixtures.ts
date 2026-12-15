import { randomUUID } from 'node:crypto';
import type { CatalogExercise, Routine, Run, Workout } from '@dialed/shared';

export const userA = '11111111-1111-4111-8111-111111111111';
export const userB = '22222222-2222-4222-8222-222222222222';
export const bench: CatalogExercise = { id: 'ex_bench_barbell', name: 'Barbell Bench Press', primaryMuscle: 'chest', secondaryMuscles: ['triceps', 'shoulders'], equipment: 'barbell', movement: 'compound', laterality: 'bilateral' };
export const prescription = { workingSets: 3, repMin: 8, repMax: 12, incrementKg: 2.5 };
export function workout(overrides: Partial<Workout> = {}): Workout {
  return { id: randomUUID(), name: 'Push day', version: 0, routineId: null, status: 'in_progress', startedAt: '2026-10-07T10:00:00.000Z', completedAt: null,
    exercises: [{ id: randomUUID(), exerciseId: bench.id, snapshot: structuredClone(bench), prescription: { ...prescription }, sets: Array.from({ length: 3 }, () => ({ id: randomUUID(), weight: 50, reps: 12, rir: 2, completed: true, warmup: false })) }], ...overrides };
}
export function routine(overrides: Partial<Routine> = {}): Routine {
  return { id: randomUUID(), name: 'Push day', version: 0, exercises: [{ id: randomUUID(), exerciseId: bench.id, prescription: { ...prescription } }], ...overrides };
}
export function run(overrides: Partial<Run> = {}): Run {
  return { id: randomUUID(), name: 'Easy loop', version: 0, source: 'manual', stravaActivityId: null, startedAt: '2026-12-14T07:00:00.000Z',
    distanceM: 5000, movingTimeS: 1500, elapsedTimeS: 1560, elevationGainM: 42, avgHeartRate: 148, maxHeartRate: 171, indoor: false,
    routePolyline: null, laps: null, runType: 'easy', rpe: 4, notes: 'Felt smooth', ...overrides };
}
// A Strava run as the API server maps it for import_strava_runs.
export function stravaRun(activityId: string, overrides: Record<string, unknown> = {}) {
  return { stravaActivityId: activityId, name: 'Morning Run', startedAt: '2026-12-10T07:00:00.000Z', distanceM: 8012.4, movingTimeS: 2480,
    elapsedTimeS: 2550, elevationGainM: 61, avgHeartRate: 152, maxHeartRate: 178, indoor: false, routePolyline: '_p~iF~ps|U_ulLnnqC', runType: null, ...overrides };
}
