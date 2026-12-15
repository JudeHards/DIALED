import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { exercises, runSchema, workoutSchema, type CatalogExercise, type Routine, type Run, type Workout } from '@dialed/shared';
import { bench, routine, run, stravaRun, userA, userB, workout } from './fixtures';

const currentBench = exercises.find(exercise => exercise.id === bench.id)!;

// Run the production SQL, with only Supabase's auth schema supplied by the harness.
// SET ROLE means these checks exercise PostgreSQL RLS, not a mocked ownership filter.
describe.sequential('production persistence migration', () => {
  let db: PGlite;
  let directory: string;
  let migratedCatalog: CatalogExercise[];
  let legacySaved: Workout;
  let legacyCompleted: Workout;
  let legacyDetailed: Workout;
  const legacyDraft = workout();
  const legacyMutationId = randomUUID();
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'dialed-postgres-'));
    db = new PGlite(directory);
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema public, auth to authenticated, anon;
      grant execute on function auth.uid() to authenticated, anon;
    `);
    await db.query('insert into auth.users(id) values ($1), ($2)', [userA, userB]);
    for (const migration of (await readdir(resolve('../supabase/migrations'))).filter(name => name.endsWith('.sql')).sort()) {
      if (migration === '202610090002_muscle_targets.sql') {
        // Simulate an installed catalogue and session before the anatomy upgrade.
        await db.query('insert into exercises(id, data) values ($1, $2::jsonb)', [bench.id, JSON.stringify(bench)]);
        legacySaved = await saveWorkout(legacyDraft, legacyMutationId);
        legacyCompleted = await saveWorkout(workout({ status: 'completed', completedAt: '2026-10-07T11:00:00.000Z' }));
      }
      if (migration === '202610100001_delt_groups.sql') {
        const detailed = workout({ status: 'completed', completedAt: '2026-10-07T11:00:00.000Z' });
        detailed.exercises[0].snapshot = structuredClone(currentBench);
        legacyDetailed = await saveWorkout(detailed);
      }
      await db.exec(await readFile(resolve('../supabase/migrations', migration), 'utf8'));
    }
    migratedCatalog = (await db.query<{ data: CatalogExercise }>('select data from public.exercises order by id')).rows.map(row => row.data);
    await db.exec(await readFile(resolve('../supabase/seed.sql'), 'utf8'));
  }, 30_000);
  afterAll(async () => { await db?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

  async function asUser<T>(user: string, action: () => Promise<T>): Promise<T> {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
    await db.exec('set role authenticated');
    try { return await action(); } finally { await db.exec('reset role'); }
  }
  async function saveWorkout(document: Workout, mutationId = randomUUID(), user = userA) {
    return asUser(user, async () => (await db.query<{ result: Workout }>('select public.save_workout($1::jsonb, $2, $3) as result', [JSON.stringify(document), document.version, mutationId])).rows[0].result);
  }
  async function saveRoutine(document: Routine, mutationId = randomUUID(), user = userA) {
    return asUser(user, async () => (await db.query<{ result: Routine }>('select public.save_routine($1::jsonb, $2, $3) as result', [JSON.stringify(document), document.version, mutationId])).rows[0].result);
  }
  async function getWorkout(id: string, user = userA) {
    return asUser(user, async () => (await db.query<{ result: Workout | null }>('select public.workout_document($1) as result', [id])).rows[0].result);
  }

  it('installs the full target catalogue and Step Ups through migrations alone while preserving legacy snapshots', async () => {
    expect(migratedCatalog).toEqual([...exercises].sort((a, b) => a.id.localeCompare(b.id)));
    expect(migratedCatalog.find(exercise => exercise.id === 'ex_step_up')).toMatchObject({ name: 'Step Ups', muscleTargets: expect.any(Array) });
    expect(legacySaved.exercises[0].snapshot).toEqual(bench);
    expect(workoutSchema.parse(await getWorkout(legacySaved.id))).toEqual(legacySaved);
    expect(workoutSchema.parse(await getWorkout(legacyCompleted.id))).toEqual(legacyCompleted);
    expect(legacyDetailed.exercises[0].snapshot.secondaryMuscles).toContain('shoulders');
    expect(legacyDetailed.exercises[0].snapshot.muscleTargets?.length).toBeGreaterThan(0);
    expect(workoutSchema.parse(await getWorkout(legacyDetailed.id))).toEqual(legacyDetailed);
    expect(await saveWorkout(legacyDraft, legacyMutationId)).toEqual(legacySaved);
    const edited = structuredClone(legacySaved);
    edited.exercises[0].snapshot = structuredClone(currentBench);
    const saved = await saveWorkout(edited);
    expect(saved.exercises[0].snapshot).toEqual(bench);
    expect(saved.exercises[0].snapshot).not.toHaveProperty('muscleTargets');
  });

  it('seeds the full catalogue and persists numeric values, completion flags and muscle snapshots', async () => {
    expect((await asUser(userA, () => db.query('select id from public.exercises'))).rows.map(row => row.id).sort()).toEqual(exercises.map(exercise => exercise.id).sort());
    const draft = workout();
    draft.exercises[0].snapshot = structuredClone(currentBench);
    draft.exercises[0].sets[0] = { ...draft.exercises[0].sets[0], weight: 0, reps: 8, rir: 0 };
    const saved = await saveWorkout(draft);
    expect(saved).toEqual({ ...draft, version: 1 });
    expect(workoutSchema.parse(saved)).toEqual(saved);
    expect(await getWorkout(saved.id)).toEqual(saved);
    expect(saved.exercises[0].snapshot.muscleTargets?.length).toBeGreaterThan(0);
    expect((await db.query('select * from public.exercise_sets where session_exercise_id = $1', [draft.exercises[0].id])).rows).toHaveLength(3);
  });

  it('keeps missing targets and broad delt history when legacy offline workouts first sync', async () => {
    const draft = workout({ status: 'completed', completedAt: '2026-10-07T11:00:00.000Z' });
    draft.exercises[0].snapshot.name = 'Untrusted client exercise name';
    draft.exercises[0].snapshot.primaryMuscle = 'core';
    draft.exercises[0].snapshot.biasNotes = 'Unrecorded head bias';
    const mutationId = randomUUID();
    const saved = await saveWorkout(draft, mutationId);
    expect(saved.exercises[0].snapshot).toEqual(bench);
    expect(saved.exercises[0].snapshot).not.toHaveProperty('muscleTargets');
    expect(saved.exercises[0].snapshot).not.toHaveProperty('biasNotes');
    expect(workoutSchema.parse(saved)).toEqual(saved);
    expect(await saveWorkout(draft, mutationId)).toEqual(saved);
  });

  it('collapses unspecified delt roles without duplicating a broad primary or inventing secondary head detail', async () => {
    const currentPress = exercises.find(exercise => exercise.id === 'ex_ohp')!;
    const press = workout();
    press.exercises[0].exerciseId = currentPress.id;
    press.exercises[0].snapshot = { ...currentPress, primaryMuscle: 'shoulders', secondaryMuscles: ['triceps'] };
    delete press.exercises[0].snapshot.muscleTargets;
    delete press.exercises[0].snapshot.biasNotes;
    const savedPress = await saveWorkout(press);
    expect(savedPress.exercises[0].snapshot).toMatchObject({ primaryMuscle: 'shoulders', secondaryMuscles: ['triceps'] });
    expect(workoutSchema.parse(savedPress)).toEqual(savedPress);

    const currentRow = exercises.find(exercise => exercise.id === 'ex_barbell_row')!;
    const row = workout();
    row.exercises[0].exerciseId = currentRow.id;
    row.exercises[0].snapshot = { ...currentRow, secondaryMuscles: ['biceps'] };
    delete row.exercises[0].snapshot.muscleTargets;
    delete row.exercises[0].snapshot.biasNotes;
    const savedRow = await saveWorkout(row);
    expect(savedRow.exercises[0].snapshot.secondaryMuscles).toEqual(['biceps', 'shoulders']);
    expect(savedRow.exercises[0].snapshot).not.toHaveProperty('muscleTargets');
    expect(workoutSchema.parse(savedRow)).toEqual(savedRow);
  });

  it('preserves an explicit legacy anterior-delt group without manufacturing part-level targets', async () => {
    const currentRaise = exercises.find(exercise => exercise.id === 'ex_anterior_delt_raise_cable')!;
    const draft = workout();
    draft.exercises[0].exerciseId = currentRaise.id;
    draft.exercises[0].snapshot = { ...currentRaise, primaryMuscle: 'anterior delt' };
    delete draft.exercises[0].snapshot.muscleTargets;
    delete draft.exercises[0].snapshot.biasNotes;
    const saved = await saveWorkout(draft);
    expect(saved.exercises[0].snapshot.primaryMuscle).toBe('anterior delt');
    expect(saved.exercises[0].snapshot).not.toHaveProperty('muscleTargets');
    expect(workoutSchema.parse(saved)).toEqual(saved);
  });

  it('retries are idempotent and conflicting or reused mutation IDs never overwrite a saved draft', async () => {
    const draft = workout(); const mutationId = randomUUID();
    const saved = await saveWorkout(draft, mutationId);
    expect(await saveWorkout(draft, mutationId)).toEqual(saved);
    await expect(saveWorkout({ ...draft, name: 'Changed replay' }, mutationId)).rejects.toMatchObject({ code: 'PT409' });
    await expect(saveWorkout({ ...draft, name: 'Stale device' })).rejects.toMatchObject({ code: 'PT409' });
    const updated = await saveWorkout({ ...saved, name: 'My new name' });
    expect(updated.version).toBe(2);
    expect((await getWorkout(saved.id))?.name).toBe('My new name');
  });

  it('finishing updates one session, is replayable, and makes history immutable', async () => {
    const saved = await saveWorkout(workout());
    const complete = { ...saved, status: 'completed' as const, completedAt: '2026-10-07T11:00:00.000Z' };
    const mutationId = randomUUID();
    const finished = await saveWorkout(complete, mutationId);
    expect(finished.version).toBe(2);
    expect(finished.exercises[0].sets.every(s => s.completed)).toBe(true);
    expect(await saveWorkout(complete, mutationId)).toEqual(finished);
    await expect(saveWorkout({ ...finished, name: 'Changed history' })).rejects.toMatchObject({ code: '22023' });
    expect((await db.query('select id from workouts where id = $1', [saved.id])).rows).toHaveLength(1);
  });

  it('discards only the owner’s unfinished session at its current version, and retries succeed', async () => {
    const discard = (id: string, version: number, user = userA) => asUser(user, () => db.query('select public.delete_workout($1, $2)', [id, version]));
    const saved = await saveWorkout(workout());
    await discard(saved.id, saved.version, userB);
    expect(await getWorkout(saved.id)).not.toBeNull();
    const updated = await saveWorkout({ ...saved, name: 'Logged elsewhere' });
    await expect(discard(saved.id, saved.version)).rejects.toMatchObject({ code: 'PT409' });
    await discard(saved.id, updated.version);
    expect(await getWorkout(saved.id)).toBeNull();
    expect((await db.query('select id from session_exercises where workout_id = $1', [saved.id])).rows).toHaveLength(0);
    await discard(saved.id, updated.version);
    const finished = await saveWorkout({ ...await saveWorkout(workout()), status: 'completed', completedAt: '2026-10-07T11:00:00.000Z' });
    await expect(discard(finished.id, finished.version)).rejects.toMatchObject({ code: '22023' });
    expect(await getWorkout(finished.id)).not.toBeNull();
    await expect(discard(finished.id, finished.version, '')).rejects.toMatchObject({ code: '42501' });
  });

  it('RLS isolates parents, children, profiles and document RPCs between accounts', async () => {
    const saved = await saveWorkout(workout());
    const savedRoutine = await saveRoutine(routine());
    await asUser(userA, () => db.query('insert into profiles(user_id, timezone) values ($1, $2)', [userA, 'Europe/Dublin']));
    expect(await getWorkout(saved.id, userB)).toBeNull();
    for (const [table, column, id] of [
      ['workouts', 'id', saved.id], ['session_exercises', 'workout_id', saved.id], ['exercise_sets', 'session_exercise_id', saved.exercises[0].id],
      ['routines', 'id', savedRoutine.id], ['routine_exercises', 'routine_id', savedRoutine.id], ['profiles', 'user_id', userA],
    ]) {
      expect((await asUser(userB, () => db.query(`select * from public.${table} where ${column} = $1`, [id]))).rows).toEqual([]);
    }
    await expect(saveWorkout(saved, randomUUID(), userB)).rejects.toMatchObject({ code: '42501' });
    await expect(saveRoutine(savedRoutine, randomUUID(), userB)).rejects.toMatchObject({ code: '42501' });
    await expect(asUser(userB, () => db.query('insert into profiles(user_id, timezone) values ($1, $2)', [userA, 'UTC']))).rejects.toMatchObject({ code: '42501' });
    await expect(asUser(userB, () => db.query("update workouts set name='not mine' where id=$1", [saved.id]))).rejects.toMatchObject({ code: '42501' });
    await expect(asUser(userB, () => db.query('select * from mutations'))).rejects.toMatchObject({ code: '42501' });
    await expect(saveWorkout(workout({ routineId: savedRoutine.id }), randomUUID(), userB)).rejects.toMatchObject({ code: '42501' });
  });

  it('rejects unauthenticated calls and prevents anonymous catalogue access', async () => {
    await expect(saveWorkout(workout(), randomUUID(), '')).rejects.toMatchObject({ code: '42501' });
    await db.exec('set role anon');
    try { await expect(db.query('select * from exercises')).rejects.toMatchObject({ code: '42501' }); }
    finally { await db.exec('reset role'); }
  });

  it('keeps routine prescriptions separate from sessions after edits and deletion', async () => {
    const savedRoutine = await saveRoutine(routine());
    const saved = await saveWorkout(workout({ routineId: savedRoutine.id }));
    const edit = structuredClone(savedRoutine); edit.exercises[0].prescription.repMax = 15;
    const updatedRoutine = await saveRoutine(edit);
    expect((await getWorkout(saved.id))?.exercises[0].prescription.repMax).toBe(12);
    await expect(asUser(userA, () => db.query('select delete_routine($1, $2)', [updatedRoutine.id, 1]))).rejects.toMatchObject({ code: 'PT409' });
    await asUser(userA, () => db.query('select delete_routine($1, $2)', [updatedRoutine.id, updatedRoutine.version]));
    expect((await getWorkout(saved.id))?.routineId).toBeNull();
    // An offline draft may still carry the deleted template ID; it must remain saveable.
    expect((await saveWorkout({ ...saved, name: 'Still logging' })).routineId).toBeNull();
  });

  it('takes authoritative muscle snapshots and preserves them across catalogue changes', async () => {
    const draft = workout(); draft.exercises[0].snapshot.primaryMuscle = 'core';
    draft.exercises[0].snapshot.muscleTargets = [{ part: 'rectus_abdominis', role: 'primary', emphasis: 'biased' }];
    draft.exercises[0].snapshot.biasNotes = 'Forged target metadata';
    const saved = await saveWorkout(draft);
    expect(saved.exercises[0].snapshot).toEqual(currentBench);
    const revisedBench: CatalogExercise = { ...currentBench, name: 'Revised catalogue name', secondaryMuscles: [], muscleTargets: [{ part: 'pectoralis_clavicular', role: 'primary', emphasis: 'biased' }], biasNotes: 'Revised catalogue guidance' };
    await db.query('update exercises set data = $1::jsonb where id = $2', [JSON.stringify(revisedBench), bench.id]);
    try {
      const changed = structuredClone(saved);
      changed.exercises[0].snapshot.muscleTargets = draft.exercises[0].snapshot.muscleTargets;
      const updated = await saveWorkout(changed);
      expect(updated.exercises[0].snapshot).toEqual(currentBench);
      const stripped = structuredClone(updated);
      delete stripped.exercises[0].snapshot.muscleTargets;
      delete stripped.exercises[0].snapshot.biasNotes;
      expect((await saveWorkout(stripped)).exercises[0].snapshot).toEqual(currentBench);
      const fresh = workout();
      fresh.exercises[0].snapshot = structuredClone(currentBench);
      expect((await saveWorkout(fresh)).exercises[0].snapshot).toEqual(revisedBench);
    } finally { await db.query('update exercises set data = $1::jsonb where id = $2', [JSON.stringify(currentBench), bench.id]); }
  });

  it('rolls back the entire document when a set or prescription is invalid', async () => {
    const saved = await saveWorkout(workout());
    for (const change of [
      (w: Workout) => { w.exercises[0].sets[1].weight = -1; },
      (w: Workout) => { w.exercises[0].sets[1].reps = 2.5; },
      (w: Workout) => { w.exercises[0].sets[1].rir = 11; },
      (w: Workout) => { w.exercises[0].sets[1].weight = null; },
      (w: Workout) => { w.exercises[0].prescription.repMin = 20; },
      (w: Workout) => { w.exercises.push(structuredClone(w.exercises[0])); },
      (w: Workout) => { w.startedAt = '2026-10-06T10:00:00.000Z'; },
    ]) {
      const invalid = structuredClone(saved); invalid.name = 'Must roll back'; change(invalid);
      await expect(saveWorkout(invalid)).rejects.toThrow();
      expect(await getWorkout(saved.id)).toEqual(saved);
    }
    await expect(asUser(userA, () => db.query('select save_workout($1::jsonb, $2, $3)', [JSON.stringify(saved), 0, randomUUID()]))).rejects.toMatchObject({ code: '22023' });
  });

  it('cannot steal exercise/set IDs or complete an empty session', async () => {
    const saved = await saveWorkout(workout());
    const stolenExercise = workout(); stolenExercise.exercises[0].id = saved.exercises[0].id;
    await expect(saveWorkout(stolenExercise, randomUUID(), userB)).rejects.toMatchObject({ code: '22023' });
    const stolenSet = workout(); stolenSet.exercises[0].sets[0].id = saved.exercises[0].sets[0].id;
    await expect(saveWorkout(stolenSet, randomUUID(), userB)).rejects.toMatchObject({ code: '23505' });
    await expect(saveWorkout(workout({ status: 'completed', completedAt: '2026-10-07T11:00:00.000Z', exercises: [] }))).rejects.toMatchObject({ code: '22023' });
    expect(await getWorkout(saved.id)).toEqual(saved);
  });

  describe('runs and Strava connections', () => {
    const rpc = <T>(sql: string, params: unknown[], user = userA) => asUser(user, async () => (await db.query<{ result: T }>(sql, params)).rows[0]?.result);
    const saveRun = (document: Run, mutationId = randomUUID(), user = userA) => rpc<Run>('select public.save_run($1::jsonb, $2, $3) as result', [JSON.stringify(document), document.version, mutationId], user);
    const getRun = (id: string, user = userA) => rpc<Run | null>('select public.run_document($1) as result', [id], user);
    const link = (athleteId: string, user = userA, name = 'Jude') => asUser(user, () => db.query("select public.link_strava($1, $2, 'access', 'refresh', '2026-12-15T18:00:00Z', 'read,activity:read_all')", [athleteId, name]));
    const connection = (user = userA) => rpc<Record<string, unknown> | null>('select public.strava_connection() as result', [], user);
    const importRuns = (batch: Record<string, unknown>, user = userA) => rpc<number>('select public.import_strava_runs($1::jsonb) as result', [JSON.stringify({ backfillBefore: null, ...batch })], user);
    const stravaRuns = async (user = userA) => (await asUser(user, () => db.query<{ id: string; strava_activity_id: string; name: string; version: number; run_type: string | null; rpe: number | null; notes: string | null }>("select id, strava_activity_id::text, name, version, run_type, rpe, notes from public.runs where source = 'strava' order by started_at"))).rows;
    const disconnect = (user = userA) => rpc<number>('select public.disconnect_strava() as result', [], user);

    it('saves manual runs with versions, replayable mutation IDs and owner-only access', async () => {
      const draft = run(); const mutationId = randomUUID();
      const saved = await saveRun(draft, mutationId);
      expect(runSchema.parse(saved)).toEqual({ ...draft, version: 1 });
      expect(await saveRun(draft, mutationId)).toEqual(saved);
      await expect(saveRun({ ...draft, name: 'Changed replay' }, mutationId)).rejects.toMatchObject({ code: 'PT409' });
      await expect(saveRun({ ...draft, name: 'Stale device' })).rejects.toMatchObject({ code: 'PT409' });
      const edited = await saveRun({ ...saved, distanceM: 5200, startedAt: '2026-12-13T07:00:00.000Z', notes: null });
      expect(edited).toMatchObject({ version: 2, distanceM: 5200, startedAt: '2026-12-13T07:00:00.000Z', notes: null });
      expect(await getRun(saved.id, userB)).toBeNull();
      expect((await asUser(userB, () => db.query('select * from public.runs where id = $1', [saved.id]))).rows).toEqual([]);
      await expect(saveRun(edited, randomUUID(), userB)).rejects.toMatchObject({ code: '42501' });
      await expect(asUser(userB, () => db.query("update public.runs set name = 'not mine' where id = $1", [saved.id]))).rejects.toMatchObject({ code: '42501' });
      await expect(saveRun(run({ source: 'strava', stravaActivityId: '99' }))).rejects.toMatchObject({ code: '22023' });
      for (const bad of [{ rpe: 11 }, { distanceM: -5 }, { runType: 'jog' }, { movingTimeS: 0 }]) {
        await expect(saveRun({ ...edited, ...bad } as Run)).rejects.toThrow();
      }
      expect(await getRun(saved.id)).toEqual(edited);
    });

    it('deletes only the owner’s manual runs at their current version, and retries succeed', async () => {
      const remove = (id: string, version: number, user = userA) => asUser(user, () => db.query('select public.delete_run($1, $2)', [id, version]));
      const saved = await saveRun(run());
      await remove(saved.id, saved.version, userB);
      expect(await getRun(saved.id)).not.toBeNull();
      await expect(remove(saved.id, 0)).rejects.toMatchObject({ code: 'PT409' });
      await remove(saved.id, saved.version);
      expect(await getRun(saved.id)).toBeNull();
      await remove(saved.id, saved.version);
    });

    it('keeps Strava tokens out of reach of clients and of other accounts', async () => {
      await link('5551001');
      expect(await connection()).toMatchObject({ athleteId: '5551001', athleteName: 'Jude', accessToken: 'access', needsReconnect: false, newestStart: null, backfillBefore: expect.any(String) });
      expect(await connection(userB)).toBeNull();
      for (const user of [userA, userB]) {
        await expect(asUser(user, () => db.query('select * from public.strava_connections'))).rejects.toMatchObject({ code: '42501' });
      }
      await expect(asUser(userA, () => db.query("update public.strava_connections set access_token = 'x'"))).rejects.toMatchObject({ code: '42501' });
      await asUser(userA, () => db.query("select public.update_strava_tokens('access-2', 'refresh-2', '2026-12-16T00:00:00Z')"));
      await asUser(userA, () => db.query('select public.mark_strava_reconnect()'));
      expect(await connection()).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2', needsReconnect: true });
      await asUser(userB, () => db.query('select public.mark_strava_reconnect()'));
      await expect(asUser(userB, () => db.query("select public.update_strava_tokens('a', 'b', now())"))).rejects.toMatchObject({ code: '42501' });
      await link('5551001');
      expect(await connection()).toMatchObject({ accessToken: 'access', needsReconnect: false });
      // Linking the same public athlete ID elsewhere cannot block or touch this account.
      await link('5551001', userB, 'Someone else');
      expect(await connection()).toMatchObject({ athleteName: 'Jude' });
      await disconnect(userB);
    });

    it('imports Strava runs idempotently, keeps Dialed fields and only bumps versions on change', async () => {
      await expect(importRuns({ runs: [stravaRun('7001')] }, userB)).rejects.toMatchObject({ code: '42501' });
      expect(await importRuns({ runs: [stravaRun('7001'), stravaRun('7002', { startedAt: '2026-12-12T07:00:00.000Z', runType: 'race' })], newestStart: '2026-12-12T07:00:00.000Z', backfillBefore: '2026-11-01T00:00:00.000Z' })).toBe(2);
      expect(await connection()).toMatchObject({ newestStart: '2026-12-12T07:00:00.000Z', backfillBefore: '2026-11-01T00:00:00.000Z', lastSyncedAt: expect.any(String) });
      const [first, second] = await stravaRuns();
      expect(second.run_type).toBe('race');
      const imported = runSchema.parse(await getRun(first.id));
      expect(imported).toMatchObject({ source: 'strava', stravaActivityId: '7001', distanceM: 8012.4, avgHeartRate: 152, routePolyline: '_p~iF~ps|U_ulLnnqC', version: 1 });

      // Dialed edits only type, effort and notes; Strava keeps the recorded values and name.
      const edited = await saveRun({ ...imported, name: 'Renamed in Dialed', distanceM: 1, runType: 'tempo', rpe: 7, notes: 'Windy' });
      expect(edited).toMatchObject({ name: 'Morning Run', distanceM: 8012.4, runType: 'tempo', rpe: 7, notes: 'Windy', version: 2 });
      await expect(asUser(userA, () => db.query('select public.delete_run($1, $2)', [edited.id, edited.version]))).rejects.toMatchObject({ code: '22023' });

      // Re-listing unchanged runs changes nothing; a rename on Strava refreshes Strava fields only.
      expect(await importRuns({ runs: [stravaRun('7001'), stravaRun('7002', { startedAt: '2026-12-12T07:00:00.000Z', runType: 'race' })], backfillBefore: '2026-11-01T00:00:00.000Z' })).toBe(0);
      expect(await importRuns({ runs: [stravaRun('7001', { name: 'Parkrun', runType: 'race' })], backfillBefore: '2026-11-01T00:00:00.000Z' })).toBe(1);
      expect(await getRun(edited.id)).toMatchObject({ name: 'Parkrun', runType: 'tempo', rpe: 7, notes: 'Windy', version: 3 });
      // An older cursor never moves the forward cursor backwards.
      expect(await connection()).toMatchObject({ newestStart: '2026-12-12T07:00:00.000Z' });
      await expect(importRuns({ runs: [stravaRun('7003', { distanceM: 'far' })] })).rejects.toMatchObject({ code: '22023' });
      await expect(importRuns({ runs: [stravaRun('7003', { avgHeartRate: 400 })] })).rejects.toThrow();
      await expect(asUser(userA, () => db.query('select public.import_strava_runs($1::jsonb)', [JSON.stringify({ runs: [] })]))).rejects.toMatchObject({ code: '22023' });
      expect((await stravaRuns()).map(r => r.strava_activity_id)).toEqual(['7001', '7002']);
    });

    it('removes Strava runs deleted on Strava within a fully listed forward window', async () => {
      await importRuns({ runs: [stravaRun('7101', { startedAt: '2026-12-11T07:00:00.000Z' })] });
      expect(await importRuns({ runs: [stravaRun('7001', { name: 'Parkrun' })], forwardAfter: '2026-12-09T00:00:00.000Z' })).toBe(2);
      expect((await stravaRuns()).map(r => r.strava_activity_id)).toEqual(['7001']);
    });

    it('stores laps on the owner’s Strava runs, validated, bumping versions only on change', async () => {
      const storeLaps = (runs: unknown, user = userA) => rpc<number>('select public.store_strava_laps($1::jsonb) as result', [JSON.stringify(runs)], user);
      const lap = (overrides: Record<string, unknown> = {}) => ({ distanceM: 800, movingTimeS: 170, elapsedTimeS: 171, avgHeartRate: 172, maxHeartRate: 182, ...overrides });
      const intervals = [lap(), lap({ distanceM: 212.1, movingTimeS: 41, elapsedTimeS: 120, avgHeartRate: 140, maxHeartRate: null })];
      await importRuns({ runs: [stravaRun('7301'), stravaRun('7302', { startedAt: '2026-12-12T07:00:00.000Z' })] });
      const [run7301] = (await stravaRuns()).filter(r => r.strava_activity_id === '7301');
      expect((await getRun(run7301.id))!.laps).toBeNull();
      const missing = async () => (await asUser(userA, () => db.query<{ id: string }>("select strava_activity_id::text as id from public.runs where source = 'strava' and laps is null order by started_at desc"))).rows.map(r => r.id).filter(id => id.startsWith('73'));
      expect(await missing()).toEqual(['7302', '7301']);

      expect(await storeLaps([{ stravaActivityId: '7301', laps: intervals }, { stravaActivityId: '7302', laps: [] }, { stravaActivityId: '999999', laps: [] }])).toBe(2);
      const stored = runSchema.parse(await getRun(run7301.id));
      expect(stored).toMatchObject({ laps: intervals, version: run7301.version + 1 });
      expect(await missing()).toEqual([]);
      // Unchanged laps keep the version; Strava re-imports keep the laps.
      expect(await storeLaps([{ stravaActivityId: '7301', laps: intervals }])).toBe(0);
      await importRuns({ runs: [stravaRun('7301', { name: 'Track night' })] });
      expect(await getRun(run7301.id)).toMatchObject({ name: 'Track night', laps: intervals });
      // Saving Dialed's fields leaves laps alone.
      const latest = runSchema.parse(await getRun(run7301.id));
      expect(await saveRun({ ...latest, laps: [], rpe: 9 })).toMatchObject({ rpe: 9, laps: intervals });

      // Another account can't touch these runs; invalid laps are refused.
      await link('5551003', userB);
      expect(await storeLaps([{ stravaActivityId: '7301', laps: [] }], userB)).toBe(0);
      expect((await getRun(run7301.id))!.laps).toEqual(intervals);
      await disconnect(userB);
      await expect(storeLaps([{ stravaActivityId: '7301', laps: [] }], userB)).rejects.toMatchObject({ code: '42501' });
      for (const bad of [{ distanceM: -1 }, { movingTimeS: 1.5 }, { avgHeartRate: 400 }, { elapsedTimeS: 'long' }, { extra: true }]) {
        await expect(storeLaps([{ stravaActivityId: '7301', laps: [lap(bad)] }])).rejects.toThrow();
      }
      await expect(storeLaps([{ stravaActivityId: '7301', laps: [{ distanceM: 800 }] }])).rejects.toMatchObject({ code: '22023' });
      await expect(storeLaps([{ stravaActivityId: '7301', laps: Array.from({ length: 301 }, () => lap()) }])).rejects.toMatchObject({ code: '22023' });
      await expect(storeLaps({ stravaActivityId: '7301' })).rejects.toMatchObject({ code: '22023' });
      // Manual runs never carry laps, and clients can't write the column directly.
      const manual = await saveRun({ ...run(), laps: intervals } as Run);
      expect(manual.laps).toBeNull();
      await expect(asUser(userA, () => db.query("update public.runs set laps = '[]' where id = $1", [run7301.id]))).rejects.toMatchObject({ code: '42501' });
    });

    it('relinking another athlete clears the old imports, and disconnecting removes Strava data but not manual runs', async () => {
      const manual = await saveRun(run());
      await link('5551002');
      expect(await stravaRuns()).toEqual([]);
      expect(await connection()).toMatchObject({ athleteId: '5551002', newestStart: null });
      await importRuns({ runs: [stravaRun('7201')] });
      expect(await disconnect()).toBe(1);
      expect(await connection()).toBeNull();
      expect(await stravaRuns()).toEqual([]);
      expect(await getRun(manual.id)).toEqual(manual);
      await expect(importRuns({ runs: [stravaRun('7202')] })).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('persists history and the retry ledger across a database restart', async () => {
    const draft = workout(); const mutationId = randomUUID();
    const saved = await saveWorkout(draft, mutationId);
    await db.close();
    db = new PGlite(directory);
    expect(await getWorkout(saved.id)).toEqual(saved);
    expect(await saveWorkout(draft, mutationId)).toEqual(saved);
  }, 20_000);
});
