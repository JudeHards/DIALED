import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { catalogSchema, routineSchema, runSchema, workoutSchema, type CatalogExercise, type Lap, type Routine, type Run, type Workout } from '@dialed/shared';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function dbError(error: { code?: string; message: string } | null) {
  if (!error) return;
  if ((error.code === '40001' || error.code === 'PT409')) throw new HttpError(409, error.message);
  if (error.code === '42501' || error.code === 'PGRST116') throw new HttpError(404, 'Record not found');
  // Missing function, table or column: the code was deployed before its migration was applied.
  if (['PGRST202', 'PGRST205', '42883', '42P01', '42703'].includes(error.code ?? '')) throw new HttpError(501, 'This feature needs the latest database migration. Apply the newest file in supabase/migrations.');
  if (error.code?.startsWith('22') || error.code?.startsWith('23')) throw new HttpError(400, 'Invalid workout, routine or run data');
  throw new HttpError(503, 'Storage is temporarily unavailable. Your draft is kept on this device.');
}
export interface Repository {
  catalog(): Promise<CatalogExercise[]>;
  routines(): Promise<Routine[]>;
  routine(id: string): Promise<Routine>;
  saveRoutine(doc: Routine, version: number, mutationId: string): Promise<Routine>;
  deleteRoutine(id: string, version: number): Promise<void>;
  workouts(): Promise<Workout[]>;
  workout(id: string): Promise<Workout>;
  saveWorkout(doc: Workout, version: number, mutationId: string): Promise<Workout>;
  deleteWorkout(id: string, version: number): Promise<void>;
  profile(): Promise<{ timezone: string } | null>;
  saveProfile(timezone: string): Promise<{ timezone: string }>;
  runs(): Promise<Run[]>;
  // A cheap change marker so clients can skip re-downloading an unchanged run list.
  runsEtag(): Promise<string>;
  run(id: string): Promise<Run>;
  saveRun(doc: Run, version: number, mutationId: string): Promise<Run>;
  deleteRun(id: string, version: number): Promise<void>;
  stravaConnection(): Promise<StravaConnection | null>;
  linkStrava(link: StravaLink): Promise<void>;
  updateStravaTokens(tokens: StravaTokens): Promise<void>;
  markStravaReconnect(): Promise<void>;
  importStravaRuns(batch: StravaImportBatch): Promise<number>;
  // Strava activity IDs of imported runs whose laps haven't been fetched, newest first.
  stravaRunsMissingLaps(limit: number): Promise<string[]>;
  storeStravaLaps(runs: StravaLaps[]): Promise<number>;
  disconnectStrava(): Promise<number>;
}
const timestamp = z.string().datetime();
export const stravaConnectionSchema = z.object({
  athleteId: z.string(), athleteName: z.string().nullable(), accessToken: z.string(), refreshToken: z.string(), expiresAt: timestamp, scope: z.string(),
  newestStart: timestamp.nullable(), backfillBefore: timestamp.nullable(), lastSyncedAt: timestamp.nullable(), connectedAt: timestamp, needsReconnect: z.boolean(),
});
export type StravaConnection = z.infer<typeof stravaConnectionSchema>;
export type StravaTokens = { accessToken: string; refreshToken: string; expiresAt: string };
export type StravaLink = StravaTokens & { athleteId: string; athleteName: string | null; scope: string };
// Strava-sourced run fields, as import_strava_runs stores them.
export type StravaImportRun = Pick<Run, 'name' | 'startedAt' | 'distanceM' | 'movingTimeS' | 'elapsedTimeS' | 'elevationGainM' | 'avgHeartRate' | 'maxHeartRate' | 'indoor' | 'routePolyline' | 'runType'> & { stravaActivityId: string };
export type StravaLaps = { stravaActivityId: string; laps: Lap[] };
export type StravaImportBatch = { runs: StravaImportRun[]; forwardAfter?: string | null; newestStart?: string | null; backfillBefore: string | null };
type RunRow = { id: string; name: string; version: number; source: string; strava_activity_id: string | null; started_at: string; distance_m: number; moving_time_s: number;
  elapsed_time_s: number | null; elevation_gain_m: number | null; avg_heart_rate: number | null; max_heart_rate: number | null; indoor: boolean; route_polyline: string | null;
  laps: Lap[] | null; run_type: string | null; rpe: number | null; notes: string | null };
const runColumns = 'id,name,version,source,strava_activity_id::text,started_at,distance_m,moving_time_s,elapsed_time_s,elevation_gain_m,avg_heart_rate,max_heart_rate,indoor,route_polyline,laps,run_type,rpe,notes';
function runFromRow(row: RunRow): Run {
  return runSchema.parse({ id: row.id, name: row.name, version: row.version, source: row.source, stravaActivityId: row.strava_activity_id,
    startedAt: new Date(row.started_at).toISOString(), distanceM: Number(row.distance_m), movingTimeS: row.moving_time_s, elapsedTimeS: row.elapsed_time_s,
    elevationGainM: row.elevation_gain_m === null ? null : Number(row.elevation_gain_m), avgHeartRate: row.avg_heart_rate, maxHeartRate: row.max_heart_rate,
    indoor: row.indoor, routePolyline: row.route_polyline, laps: row.laps, runType: row.run_type, rpe: row.rpe, notes: row.notes });
}
export class SupabaseRepository implements Repository {
  constructor(private db: SupabaseClient, private userId: string) {}
  async catalog() {
    const { data, error } = await this.db.from('exercises').select('data').order('id'); dbError(error);
    return (data ?? []).map(row => catalogSchema.parse(row.data));
  }
  async routines() {
    const { data, error } = await this.db.from('routines').select('*, routine_exercises(*)').order('updated_at', { ascending: false }); dbError(error);
    return (data ?? []).map(row => routineSchema.parse({ id: row.id, name: row.name, version: row.version, exercises: row.routine_exercises.sort((a: { position: number }, b: { position: number }) => a.position - b.position).map((e: { id: string; exercise_id: string; prescription: unknown }) => ({ id: e.id, exerciseId: e.exercise_id, prescription: e.prescription })) }));
  }
  async routine(id: string) {
    const { data, error } = await this.db.rpc('routine_document', { p_id: id }); dbError(error);
    if (!data) throw new HttpError(404, 'Routine not found');
    return routineSchema.parse(data);
  }
  async saveRoutine(doc: Routine, version: number, mutationId: string) {
    const { data, error } = await this.db.rpc('save_routine', { p_document: doc, p_expected_version: version, p_mutation_id: mutationId }); dbError(error);
    return routineSchema.parse(data);
  }
  async deleteRoutine(id: string, version: number) {
    const { error } = await this.db.rpc('delete_routine', { p_id: id, p_expected_version: version }); dbError(error);
  }
  async workouts() {
    // Page through parents rather than silently truncating at PostgREST's row limit.
    const result: Workout[] = [];
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await this.db.from('workouts').select('*, session_exercises(*, exercise_sets(*))').order('started_at', { ascending: false }).order('id').range(offset, offset + 99); dbError(error);
      for (const row of data ?? []) {
        result.push(workoutSchema.parse({ id: row.id, name: row.name, version: row.version, routineId: row.routine_id, status: row.status,
          startedAt: new Date(row.started_at).toISOString(), completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
          exercises: row.session_exercises.sort((a: { position: number }, b: { position: number }) => a.position - b.position).map((e: { id: string; exercise_id: string; snapshot: unknown; prescription: unknown; exercise_sets: { id: string; position: number; weight: number | null; reps: number | null; rir: number | null; completed: boolean; warmup: boolean }[] }) => ({
            id: e.id, exerciseId: e.exercise_id, snapshot: e.snapshot, prescription: e.prescription,
            sets: e.exercise_sets.sort((a, b) => a.position - b.position).map(({ id, weight, reps, rir, completed, warmup }) => ({ id, weight, reps, rir, completed, warmup })),
          })),
        }));
      }
      if (!data || data.length < 100) return result;
    }
  }
  async workout(id: string) {
    const { data, error } = await this.db.rpc('workout_document', { p_id: id }); dbError(error);
    if (!data) throw new HttpError(404, 'Workout not found');
    return workoutSchema.parse(data);
  }
  async saveWorkout(doc: Workout, version: number, mutationId: string) {
    const { data, error } = await this.db.rpc('save_workout', { p_document: doc, p_expected_version: version, p_mutation_id: mutationId }); dbError(error);
    return workoutSchema.parse(data);
  }
  async deleteWorkout(id: string, version: number) {
    const { error } = await this.db.rpc('delete_workout', { p_id: id, p_expected_version: version }); dbError(error);
  }
  async profile() {
    const { data, error } = await this.db.from('profiles').select('timezone').eq('user_id', this.userId).maybeSingle(); dbError(error); return data;
  }
  async saveProfile(timezone: string) {
    const { error } = await this.db.from('profiles').upsert({ user_id: this.userId, timezone }); dbError(error); return { timezone };
  }
  async runs() {
    const result: Run[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await this.db.from('runs').select(runColumns).order('started_at', { ascending: false }).order('id').range(offset, offset + 499); dbError(error);
      for (const row of (data ?? []) as unknown as RunRow[]) result.push(runFromRow(row));
      if (!data || data.length < 500) return result;
    }
  }
  async runsEtag() {
    // Every write bumps updated_at and deletions change the count.
    const { data, count, error } = await this.db.from('runs').select('updated_at', { count: 'exact' }).order('updated_at', { ascending: false }).limit(1); dbError(error);
    return `${count ?? 0}.${data?.[0] ? new Date(data[0].updated_at).getTime() : 0}`;
  }
  async run(id: string) {
    const { data, error } = await this.db.rpc('run_document', { p_id: id }); dbError(error);
    if (!data) throw new HttpError(404, 'Run not found');
    return runSchema.parse(data);
  }
  async saveRun(doc: Run, version: number, mutationId: string) {
    const { data, error } = await this.db.rpc('save_run', { p_document: doc, p_expected_version: version, p_mutation_id: mutationId }); dbError(error);
    return runSchema.parse(data);
  }
  async deleteRun(id: string, version: number) {
    const { error } = await this.db.rpc('delete_run', { p_id: id, p_expected_version: version }); dbError(error);
  }
  async stravaConnection() {
    const { data, error } = await this.db.rpc('strava_connection'); dbError(error);
    return data ? stravaConnectionSchema.parse(data) : null;
  }
  async linkStrava(link: StravaLink) {
    const { error } = await this.db.rpc('link_strava', { p_athlete_id: link.athleteId, p_athlete_name: link.athleteName, p_access_token: link.accessToken,
      p_refresh_token: link.refreshToken, p_expires_at: link.expiresAt, p_scope: link.scope }); dbError(error);
  }
  async updateStravaTokens(tokens: StravaTokens) {
    const { error } = await this.db.rpc('update_strava_tokens', { p_access_token: tokens.accessToken, p_refresh_token: tokens.refreshToken, p_expires_at: tokens.expiresAt }); dbError(error);
  }
  async markStravaReconnect() {
    const { error } = await this.db.rpc('mark_strava_reconnect'); dbError(error);
  }
  async importStravaRuns(batch: StravaImportBatch) {
    const { data, error } = await this.db.rpc('import_strava_runs', { p_batch: batch }); dbError(error);
    return Number(data ?? 0);
  }
  async stravaRunsMissingLaps(limit: number) {
    const { data, error } = await this.db.from('runs').select('strava_activity_id::text').eq('source', 'strava').is('laps', null)
      .order('started_at', { ascending: false }).limit(limit); dbError(error);
    return ((data ?? []) as unknown as { strava_activity_id: string }[]).map(row => row.strava_activity_id);
  }
  async storeStravaLaps(runs: StravaLaps[]) {
    const { data, error } = await this.db.rpc('store_strava_laps', { p_runs: runs }); dbError(error);
    return Number(data ?? 0);
  }
  async disconnectStrava() {
    const { data, error } = await this.db.rpc('disconnect_strava'); dbError(error);
    return Number(data ?? 0);
  }
}
