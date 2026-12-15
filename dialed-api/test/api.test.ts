import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app';
import { HttpError, type Repository } from '../src/services/repository';
import { Explanations } from '../src/services/explanations';
import { Strava } from '../src/services/strava';
import { bench, routine, run, userA, userB, workout } from './fixtures';
import { exercises, muscles, type Workout } from '@dialed/shared';

function repository(): Repository {
  return {
    catalog: vi.fn(async () => [bench]), routines: vi.fn(async () => []), routine: vi.fn(async () => routine()),
    saveRoutine: vi.fn(async doc => ({ ...doc, version: doc.version + 1 })), deleteRoutine: vi.fn(async () => undefined),
    workouts: vi.fn(async () => []), workout: vi.fn(async () => workout()),
    saveWorkout: vi.fn(async doc => ({ ...doc, version: doc.version + 1 })), deleteWorkout: vi.fn(async () => undefined),
    profile: vi.fn(async () => ({ timezone: 'Europe/Dublin' })), saveProfile: vi.fn(async timezone => ({ timezone })),
    runs: vi.fn(async () => []), runsEtag: vi.fn(async () => '0.0'), run: vi.fn(async () => run()),
    saveRun: vi.fn(async doc => ({ ...doc, version: doc.version + 1 })), deleteRun: vi.fn(async () => undefined),
    stravaConnection: vi.fn(async () => null), linkStrava: vi.fn(async () => undefined), updateStravaTokens: vi.fn(async () => undefined),
    markStravaReconnect: vi.fn(async () => undefined), importStravaRuns: vi.fn(async () => 0),
    stravaRunsMissingLaps: vi.fn(async () => []), storeStravaLaps: vi.fn(async () => 0), disconnectStrava: vi.fn(async () => 0),
  };
}
const stravaConfig = { clientId: '4242', clientSecret: 'shh-secret', redirectUri: 'https://dialed.example/api/strava/callback' };
describe('HTTP authentication, validation and route wiring', () => {
  let repo: Repository;
  let otherRepo: Repository;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    repo = repository(); otherRepo = repository();
    app = createApp({ authenticate: async token => {
      if (token === 'alice') return { userId: userA, repo };
      if (token === 'bob') return { userId: userB, repo: otherRepo };
      throw new HttpError(401, 'Please sign in again. Your draft is saved on this device.');
    }, explanations: new Explanations(), strava: new Strava(stravaConfig, vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access', refresh_token: 'refresh', expires_at: 1_900_000_000, athlete: { id: 9001, firstname: 'Jude', lastname: null },
    }))) as unknown as typeof fetch) });
  });
  const auth = { Authorization: 'Bearer alice' };
  const payload = (doc = workout()) => ({ workout: doc, expectedVersion: doc.version, mutationId: randomUUID() });

  it('health is public while catalogue, sessions, profiles and summaries require a valid token', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    for (const path of ['/api/exercises', '/api/workouts', '/api/routines', '/api/profile', '/api/summary/weekly', '/api/runs', '/api/strava/status']) {
      expect((await request(app).get(path)).status).toBe(401);
      expect((await request(app).get(path).set('Authorization', 'Bearer expired')).status).toBe(401);
    }
    expect(repo.workouts).not.toHaveBeenCalled();
  });

  it('routes use the verified account context and prevent caching private responses', async () => {
    vi.mocked(repo.workouts).mockResolvedValue([workout()]);
    const own = await request(app).get('/api/workouts').set(auth);
    const other = await request(app).get('/api/workouts').set('Authorization', 'Bearer bob');
    expect(own.body).toHaveLength(1);
    expect(other.body).toEqual([]);
    expect(own.headers['cache-control']).toBe('no-store');
    expect(repo.workouts).toHaveBeenCalledOnce();
    expect(otherRepo.workouts).toHaveBeenCalledOnce();
  });

  it('round trips zero weight, reps, RIR, muscle metadata and stable mutation IDs', async () => {
    const draft = workout(); draft.exercises[0].sets[0].weight = 0;
    draft.exercises[0].snapshot = structuredClone(exercises.find(exercise => exercise.id === bench.id)!);
    const body = payload(draft);
    const res = await request(app).put(`/api/workouts/${draft.id}`).set(auth).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...draft, version: 1 });
    expect(repo.saveWorkout).toHaveBeenCalledWith(draft, 0, body.mutationId);
  });

  it('exposes specific target metadata and Step Ups through the catalogue routes', async () => {
    vi.mocked(repo.catalog).mockResolvedValue(exercises);
    const list = await request(app).get('/api/exercises').set(auth);
    expect(list.status).toBe(200);
    expect(list.body).toEqual(exercises);
    const detail = await request(app).get('/api/exercises/ex_step_up').set(auth);
    expect(detail.status).toBe(200);
    expect(detail.body.name).toBe('Step Ups');
    expect(detail.body.muscleTargets.length).toBeGreaterThan(0);
  });

  it('accepts legacy muscle snapshots without inventing specific targets', async () => {
    const draft = workout();
    draft.exercises[0].snapshot.primaryMuscle = 'anterior delt';
    draft.exercises[0].snapshot.secondaryMuscles = [];
    const response = await request(app).put(`/api/workouts/${draft.id}`).set(auth).send(payload(draft));
    expect(response.status).toBe(200);
    expect(response.body.exercises[0].snapshot).toEqual(draft.exercises[0].snapshot);
    expect(response.body.exercises[0].snapshot).not.toHaveProperty('muscleTargets');
  });

  it.each([
    { part: 'not_a_muscle', role: 'primary', emphasis: 'biased' },
    { part: 'pectoralis_sternocostal', role: 'isolated', emphasis: 'biased' },
    { part: 'pectoralis_sternocostal', role: 'primary', emphasis: 'guaranteed' },
  ])('rejects invalid anatomy targets before storage: %j', async target => {
    const draft = workout();
    const body = payload(draft);
    const snapshot = { ...draft.exercises[0].snapshot, muscleTargets: [target] };
    const response = await request(app).put(`/api/workouts/${draft.id}`).set(auth).send({
      ...body, workout: { ...draft, exercises: [{ ...draft.exercises[0], snapshot }] },
    });
    expect(response.status).toBe(400);
    expect(repo.saveWorkout).not.toHaveBeenCalled();
  });

  it.each([
    ['negative weight', (w: Workout) => { w.exercises[0].sets[0].weight = -1; }],
    ['fractional reps', (w: Workout) => { w.exercises[0].sets[0].reps = 2.5; }],
    ['invalid effort', (w: Workout) => { w.exercises[0].sets[0].rir = 11; }],
    ['completed blank set', (w: Workout) => { w.exercises[0].sets[0].reps = null; }],
    ['invalid rep range', (w: Workout) => { w.exercises[0].prescription.repMin = 15; }],
    ['duplicate IDs', (w: Workout) => { w.exercises[0].sets[1].id = w.exercises[0].sets[0].id; }],
    ['mismatched snapshot', (w: Workout) => { w.exercises[0].snapshot.id = 'different'; }],
  ])('rejects %s before storage', async (_label, change) => {
    const draft = workout(); change(draft);
    expect((await request(app).put(`/api/workouts/${draft.id}`).set(auth).send(payload(draft))).status).toBe(400);
    expect(repo.saveWorkout).not.toHaveBeenCalled();
  });

  it('rejects forged account fields, URL IDs, invalid JSON and mismatched versions', async () => {
    const draft = workout(); const body = payload(draft);
    for (const bad of [{ ...body, userId: userB }, { ...body, expectedVersion: 3 }]) {
      expect((await request(app).put(`/api/workouts/${draft.id}`).set(auth).send(bad)).status).toBe(400);
    }
    expect((await request(app).put(`/api/workouts/${randomUUID()}`).set(auth).send(body)).status).toBe(400);
    expect((await request(app).put(`/api/workouts/${draft.id}`).set(auth).set('Content-Type', 'application/json').send('{ broken')).status).toBe(400);
    expect(repo.saveWorkout).not.toHaveBeenCalled();
  });

  it('completes the existing session and returns version conflicts for local recovery', async () => {
    const draft = workout({ version: 1, status: 'completed', completedAt: '2026-10-07T11:00:00.000Z' });
    const result = await request(app).post(`/api/workouts/${draft.id}/complete`).set(auth).send(payload(draft));
    expect(result.status).toBe(200); expect(result.body.id).toBe(draft.id); expect(result.body.version).toBe(2);
    vi.mocked(repo.saveWorkout).mockRejectedValueOnce(new HttpError(409, 'Workout changed on another device'));
    const conflict = await request(app).put(`/api/workouts/${draft.id}`).set(auth).send(payload(draft));
    expect(conflict.status).toBe(409); expect(conflict.body.error).toContain('another device');
  });

  it('discards an unfinished session only with its expected version', async () => {
    const draft = workout({ version: 2 });
    const deleted = await request(app).delete(`/api/workouts/${draft.id}`).set(auth).send({ expectedVersion: 2 });
    expect(deleted.status).toBe(204); expect(repo.deleteWorkout).toHaveBeenCalledWith(draft.id, 2);
    expect((await request(app).delete(`/api/workouts/${draft.id}`).set(auth).send({})).status).toBe(400);
    expect((await request(app).delete('/api/workouts/not-a-uuid').set(auth).send({ expectedVersion: 2 })).status).toBe(400);
    vi.mocked(repo.deleteWorkout).mockRejectedValueOnce(new HttpError(409, 'Workout changed on another device'));
    expect((await request(app).delete(`/api/workouts/${draft.id}`).set(auth).send({ expectedVersion: 1 })).status).toBe(409);
    expect((await request(app).delete(`/api/workouts/${draft.id}`).send({ expectedVersion: 2 })).status).toBe(401);
    expect(repo.deleteWorkout).toHaveBeenCalledTimes(2);
  });

  it('wires routine create, edit, start and delete using stable session IDs', async () => {
    const template = routine();
    const saved = await request(app).put(`/api/routines/${template.id}`).set(auth).send({ routine: template, expectedVersion: 0, mutationId: randomUUID() });
    expect(saved.status).toBe(200); expect(saved.body.version).toBe(1);
    vi.mocked(repo.routine).mockResolvedValue(saved.body);
    const draft = workout({ routineId: template.id }); const mutationId = randomUUID();
    const started = await request(app).post(`/api/routines/${template.id}/start`).set(auth).send({ sessionId: draft.id, mutationId, startedAt: draft.startedAt, workout: draft });
    expect(started.status).toBe(201); expect(repo.saveWorkout).toHaveBeenCalledWith(draft, 0, mutationId);
    const deleted = await request(app).delete(`/api/routines/${template.id}`).set(auth).send({ expectedVersion: 1 });
    expect(deleted.status).toBe(204); expect(repo.deleteRoutine).toHaveBeenCalledWith(template.id, 1);
  });

  it('returns numeric recommendations independently of AI and supplies a rules fallback', async () => {
    const current = workout();
    vi.mocked(repo.workout).mockResolvedValue(current);
    vi.mocked(repo.workouts).mockResolvedValue([
      workout({ status: 'completed', completedAt: '2026-10-06T11:00:00.000Z' }),
      workout({ status: 'completed', completedAt: '2026-10-04T11:00:00.000Z' }),
    ]);
    const path = `/api/workouts/${current.id}/exercises/${current.exercises[0].id}`;
    const recommendation = await request(app).get(`${path}/recommendation`).set(auth);
    expect(recommendation.status).toBe(200); expect(recommendation.body.proposedKg).toBe(52.5);
    const explanation = await request(app).post(`${path}/explanation`).set(auth);
    expect(explanation.body).toEqual({ source: 'rules', explanation: recommendation.body.reason });
    expect((await request(app).get(`/api/workouts/${current.id}/exercises/${randomUUID()}/recommendation`).set(auth)).status).toBe(404);
  });

  it('validates saved timezone and wires weekly summaries to account history', async () => {
    expect((await request(app).put('/api/profile').set(auth).send({ timezone: 'Atlantis/Unknown' })).status).toBe(400);
    expect((await request(app).put('/api/profile').set(auth).send({ timezone: 'Europe/Dublin' })).status).toBe(200);
    const result = await request(app).get('/api/summary/weekly').set(auth);
    expect(result.status).toBe(200); expect(result.body.timezone).toBe('Europe/Dublin'); expect(result.body.counts.map((count: { muscle: string }) => count.muscle)).toEqual([...muscles]);
  });

  it('returns recorded head biases and identifies historical sets without target detail', async () => {
    const completedAt = new Date().toISOString();
    const legacy = workout({ status: 'completed', startedAt: completedAt, completedAt });
    const specific = workout({ status: 'completed', startedAt: completedAt, completedAt });
    specific.exercises[0].snapshot.secondaryMuscles = [];
    specific.exercises[0].snapshot.muscleTargets = [{ part: 'pectoralis_clavicular', role: 'primary', emphasis: 'biased' }];
    vi.mocked(repo.workouts).mockResolvedValue([legacy, specific]);
    const result = await request(app).get('/api/summary/weekly').set(auth);
    expect(result.status).toBe(200);
    expect(result.body.counts.find((count: { muscle: string }) => count.muscle === 'chest')).toMatchObject({ primarySets: 6 });
    expect(result.body.partCounts.find((count: { part: string }) => count.part === 'pectoralis_clavicular')).toMatchObject({ primarySets: 3, biasedSets: 3 });
    expect(result.body.unmappedSets).toBe(3);
  });
  it('saves runs with matching IDs and versions only, and returns conflicts for recovery', async () => {
    const draft = run(); const body = { run: draft, expectedVersion: 0, mutationId: randomUUID() };
    const saved = await request(app).put(`/api/runs/${draft.id}`).set(auth).send(body);
    expect(saved.status).toBe(200); expect(saved.body).toEqual({ ...draft, version: 1 });
    expect(repo.saveRun).toHaveBeenCalledWith(draft, 0, body.mutationId);
    for (const bad of [{ ...body, expectedVersion: 2 }, { ...body, run: { ...draft, rpe: 11 } }, { ...body, run: { ...draft, source: 'strava' } }, { ...body, userId: userB }]) {
      expect((await request(app).put(`/api/runs/${draft.id}`).set(auth).send(bad)).status).toBe(400);
    }
    expect((await request(app).put(`/api/runs/${randomUUID()}`).set(auth).send(body)).status).toBe(400);
    expect(repo.saveRun).toHaveBeenCalledOnce();
    vi.mocked(repo.saveRun).mockRejectedValueOnce(new HttpError(409, 'Run changed on another device'));
    expect((await request(app).put(`/api/runs/${draft.id}`).set(auth).send(body)).status).toBe(409);
    expect((await request(app).put(`/api/runs/${draft.id}`).send(body)).status).toBe(401);
    expect((await request(app).delete(`/api/runs/${draft.id}`).set(auth).send({ expectedVersion: 1 })).status).toBe(204);
    expect(repo.deleteRun).toHaveBeenCalledWith(draft.id, 1);
  });

  it('skips re-sending an unchanged run list and adds running totals to the weekly summary', async () => {
    const recent = run({ startedAt: new Date().toISOString(), distanceM: 7500, movingTimeS: 2400 });
    vi.mocked(repo.runs).mockResolvedValue([recent]); vi.mocked(repo.runsEtag).mockResolvedValue('1.123');
    const first = await request(app).get('/api/runs').set(auth);
    expect(first.body).toEqual({ etag: '1.123', runs: [recent] });
    const again = await request(app).get('/api/runs?etag=1.123').set(auth);
    expect(again.body).toEqual({ etag: '1.123', unchanged: true });
    expect(repo.runs).toHaveBeenCalledOnce();
    const summary = await request(app).get('/api/summary/weekly').set(auth);
    expect(summary.body.runs).toMatchObject({ distanceM: 7500, movingTimeS: 2400, count: 1, timezone: 'Europe/Dublin' });
    expect(summary.body.totalWorkingSets).toBe(0);
  });

  it('connects Strava through a public callback that the signed-in account then claims', async () => {
    const authorize = await request(app).post('/api/strava/authorize').set(auth);
    expect(authorize.status).toBe(200);
    const state = new URL(authorize.body.url).searchParams.get('state');
    expect((await request(app).post('/api/strava/authorize')).status).toBe(401);
    const callback = await request(app).get('/api/strava/callback').query({ code: 'abc', scope: 'read,activity:read_all', state });
    expect(callback.status).toBe(200);
    expect(callback.headers['content-type']).toContain('text/html');
    expect(callback.headers['cache-control']).toBe('no-store');
    expect(callback.text).toContain('Strava connected');
    expect(callback.text).toContain('/settings?strava=connected');
    expect((await request(app).post('/api/strava/finish').set('Authorization', 'Bearer bob')).body.linked).toBe(false);
    const finished = await request(app).post('/api/strava/finish').set(auth);
    expect(finished.body.linked).toBe(true);
    expect(repo.linkStrava).toHaveBeenCalledWith(expect.objectContaining({ athleteId: '9001', athleteName: 'Jude' }));
    expect(otherRepo.linkStrava).not.toHaveBeenCalled();
  });

  it('escapes callback messages and reports failed authorisations', async () => {
    const failed = await request(app).get('/api/strava/callback').query({ state: '<script>alert(1)</script>', code: 'x' });
    expect(failed.status).toBe(400);
    expect(failed.text).toContain('Strava not connected');
    expect(failed.text).not.toContain('<script>');
  });

  it('validates sync requests and disconnects through the account context', async () => {
    expect((await request(app).post('/api/strava/sync').set(auth).send({ force: 'yes' })).status).toBe(400);
    const sync = await request(app).post('/api/strava/sync').set(auth).send({ force: true });
    expect(sync.body).toMatchObject({ configured: true, connected: false });
    expect((await request(app).post('/api/strava/sync').set(auth)).status).toBe(200);
    vi.mocked(repo.disconnectStrava).mockResolvedValue(4);
    expect((await request(app).delete('/api/strava').set(auth)).body).toEqual({ removedRuns: 4 });
    expect(otherRepo.disconnectStrava).not.toHaveBeenCalled();
  });
});
