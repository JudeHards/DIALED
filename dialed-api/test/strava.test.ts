import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Strava, configuredStrava, toImportRun } from '../src/services/strava';
import { HttpError, type StravaConnection, type StravaImportBatch, type StravaLink, type StravaTokens } from '../src/services/repository';
import { userA, userB } from './fixtures';

const config = { clientId: '4242', clientSecret: 'shh-secret', redirectUri: 'https://dialed.example/api/strava/callback' };
const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

type Call = { url: URL; method: string; body: URLSearchParams | null; auth: string | null };
function activity(id: number, start: string, overrides: Record<string, unknown> = {}) {
  return { id, name: `Run ${id}`, sport_type: 'Run', type: 'Run', start_date: start, distance: 5012.37, moving_time: 1500, elapsed_time: 1580,
    total_elevation_gain: 33.3, trainer: false, workout_type: 0, has_heartrate: true, average_heartrate: 148.6, max_heartrate: 171.2,
    map: { summary_polyline: 'abc' }, ...overrides };
}
// A fake Strava: tokens, an activity list honouring after/before/page, and details.
function fakeStrava(activities: ReturnType<typeof activity>[] = []) {
  const calls: Call[] = [];
  const state = { tokenStatus: 200, listStatus: 200, refreshed: 0, activities, details: new Map<number, unknown>() };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input.toString());
    const body = typeof init.body === 'string' ? new URLSearchParams(init.body) : null;
    calls.push({ url, method: init.method ?? 'GET', body, auth: new Headers(init.headers).get('Authorization') });
    if (url.pathname === '/oauth/token') {
      if (state.tokenStatus !== 200) return json({ message: 'Bad Request' }, state.tokenStatus);
      if (body?.get('grant_type') === 'refresh_token') { state.refreshed += 1; return json({ access_token: `access-${state.refreshed}`, refresh_token: `refresh-${state.refreshed}`, expires_at: NOW / 1000 + 21_600 }); }
      return json({ access_token: 'access-0', refresh_token: 'refresh-0', expires_at: NOW / 1000 + 21_600, athlete: { id: 9001, firstname: 'Jude', lastname: 'H' } });
    }
    if (url.pathname === '/oauth/deauthorize') return json({ access_token: body?.get('access_token') });
    if (url.pathname === '/api/v3/athlete/activities') {
      if (state.listStatus !== 200) return json({ message: 'nope' }, state.listStatus);
      const after = Number(url.searchParams.get('after') ?? 0) * 1000; const before = Number(url.searchParams.get('before') ?? Infinity) * 1000;
      const perPage = Number(url.searchParams.get('per_page')); const page = Number(url.searchParams.get('page') ?? 1);
      const matching = state.activities.filter(a => Date.parse(a.start_date) > after && Date.parse(a.start_date) < before)
        .sort((a, b) => url.searchParams.has('after') ? Date.parse(a.start_date) - Date.parse(b.start_date) : Date.parse(b.start_date) - Date.parse(a.start_date));
      return json(matching.slice((page - 1) * perPage, page * perPage));
    }
    const detail = url.pathname.match(/^\/api\/v3\/activities\/(\d+)$/);
    if (detail) return json(state.details.get(Number(detail[1])) ?? {}, state.details.has(Number(detail[1])) ? 200 : 404);
    return json({}, 404);
  });
  return { fetchImpl, calls, state };
}
// An in-memory stand-in for the database RPCs, for one account.
function memoryRepo(initial: Partial<StravaConnection> | null = null) {
  let connection: StravaConnection | null = initial ? { athleteId: '9001', athleteName: 'Jude H', accessToken: 'access-old', refreshToken: 'refresh-old',
    expiresAt: new Date(NOW + 3 * 3600_000).toISOString(), scope: 'read,activity:read_all', newestStart: null, backfillBefore: new Date(NOW).toISOString(),
    lastSyncedAt: null, connectedAt: new Date(NOW).toISOString(), needsReconnect: false, ...initial } : null;
  const runs = new Map<string, StravaImportBatch['runs'][number]>();
  const batches: StravaImportBatch[] = [];
  const repo = {
    stravaConnection: vi.fn(async () => connection && { ...connection }),
    linkStrava: vi.fn(async (link: StravaLink) => {
      connection = { ...link, newestStart: null, backfillBefore: new Date(NOW).toISOString(), lastSyncedAt: null, connectedAt: new Date(NOW).toISOString(), needsReconnect: false };
    }),
    updateStravaTokens: vi.fn(async (tokens: StravaTokens) => { connection = { ...connection!, ...tokens, needsReconnect: false }; }),
    markStravaReconnect: vi.fn(async () => { if (connection) connection = { ...connection, needsReconnect: true }; }),
    importStravaRuns: vi.fn(async (batch: StravaImportBatch) => {
      batches.push(structuredClone(batch));
      for (const run of batch.runs) runs.set(run.stravaActivityId, run);
      const newest = [connection!.newestStart, batch.newestStart].filter(Boolean).sort().at(-1) ?? null;
      connection = { ...connection!, newestStart: newest, backfillBefore: batch.backfillBefore, lastSyncedAt: new Date(NOW).toISOString() };
      return batch.runs.length;
    }),
    disconnectStrava: vi.fn(async () => { const removed = runs.size; runs.clear(); connection = null; return removed; }),
  };
  return { repo, runs, batches, get connection() { return connection; } };
}

describe('Strava OAuth', () => {
  let strava: Strava; let fake: ReturnType<typeof fakeStrava>; let now: number;
  beforeEach(() => { now = NOW; fake = fakeStrava(); strava = new Strava(config, fake.fetchImpl as typeof fetch, () => now); });
  const stateFor = (userId: string) => new URL(strava.authorizeUrl(userId)).searchParams.get('state')!;

  it('builds an authorisation URL for read access to all activities with a signed, expiring state', () => {
    const url = new URL(strava.authorizeUrl(userA));
    expect(url.origin + url.pathname).toBe('https://www.strava.com/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: '4242', redirect_uri: config.redirectUri, response_type: 'code', scope: 'read,activity:read_all' });
    const state = url.searchParams.get('state')!;
    expect(strava.verifyState(state)).toBe(userA);
    expect(state).not.toContain(config.clientSecret);
    now += 11 * 60 * 1000;
    expect(strava.verifyState(state)).toBeNull();
  });

  it('rejects tampered, forged and malformed states', () => {
    const state = stateFor(userA);
    const [payload, signature] = state.split('.');
    const forged = Buffer.from(`${userB}.${NOW + 60_000}.nonce`).toString('base64url');
    for (const bad of [`${forged}.${signature}`, `${payload}.${signature.slice(0, -2)}xx`, payload, `${state}.extra`, '', '..']) expect(strava.verifyState(bad)).toBeNull();
    expect(new Strava(null).verifyState(state)).toBeNull();
  });

  it('exchanges the code once permission is granted and lets only the signed-in owner claim it', async () => {
    const result = await strava.callback({ code: 'abc', scope: 'read,activity:read_all', state: stateFor(userA) });
    expect(result.ok).toBe(true);
    const exchange = fake.calls.find(call => call.url.pathname === '/oauth/token')!;
    expect(Object.fromEntries(exchange.body!)).toEqual({ client_id: '4242', client_secret: 'shh-secret', code: 'abc', grant_type: 'authorization_code' });
    const other = memoryRepo();
    expect((await strava.finish(userB, other.repo)).linked).toBe(false);
    expect(other.repo.linkStrava).not.toHaveBeenCalled();
    const own = memoryRepo();
    const finished = await strava.finish(userA, own.repo);
    expect(finished).toMatchObject({ linked: true, connected: true, athleteName: 'Jude H' });
    expect(own.repo.linkStrava).toHaveBeenCalledWith({ athleteId: '9001', athleteName: 'Jude H', accessToken: 'access-0', refreshToken: 'refresh-0',
      expiresAt: new Date(NOW + 21_600_000).toISOString(), scope: 'read,activity:read_all' });
    // A handoff is claimed once.
    expect((await strava.finish(userA, own.repo)).linked).toBe(false);
  });

  it('refuses denied, under-scoped, expired or failed authorisations without storing anything', async () => {
    expect(await strava.callback({ error: 'access_denied', state: stateFor(userA) })).toMatchObject({ ok: false, message: expect.stringContaining('not granted') });
    expect(await strava.callback({ code: 'abc', scope: 'read', state: stateFor(userA) })).toMatchObject({ ok: false, message: expect.stringContaining('private') });
    expect(await strava.callback({ code: 'abc', scope: 'read,activity:read_all', state: 'bogus' })).toMatchObject({ ok: false, message: expect.stringContaining('expired') });
    fake.state.tokenStatus = 400;
    expect((await strava.callback({ code: 'abc', scope: 'read,activity:read_all', state: stateFor(userA) })).ok).toBe(false);
    expect((await strava.finish(userA, memoryRepo().repo)).linked).toBe(false);
    expect(await new Strava(null).callback({ code: 'abc' })).toMatchObject({ ok: false, message: expect.stringContaining('not set up') });
  });

  it('drops unclaimed handoffs after ten minutes', async () => {
    await strava.callback({ code: 'abc', scope: 'read,activity:read_all', state: stateFor(userA) });
    now += 11 * 60 * 1000;
    expect((await strava.finish(userA, memoryRepo().repo)).linked).toBe(false);
  });

  it('is inert without configuration and reports it', async () => {
    const off = configuredStrava({});
    expect(off.configured).toBe(false);
    expect(() => off.authorizeUrl(userA)).toThrow(HttpError);
    expect(await off.status(memoryRepo().repo)).toMatchObject({ configured: false, connected: false });
    expect(configuredStrava({ STRAVA_CLIENT_ID: '1', STRAVA_CLIENT_SECRET: '2' }).configured).toBe(true);
  });
});

describe('Strava activity mapping', () => {
  it('keeps runs, trail runs and virtual runs and maps their values into Dialed ranges', () => {
    expect(toImportRun(activity(1, '2026-12-14T07:00:00Z'))).toEqual({ stravaActivityId: '1', name: 'Run 1', startedAt: '2026-12-14T07:00:00.000Z',
      distanceM: 5012.4, movingTimeS: 1500, elapsedTimeS: 1580, elevationGainM: 33.3, avgHeartRate: 149, maxHeartRate: 171, indoor: false, routePolyline: 'abc', runType: null });
    expect(toImportRun(activity(2, '2026-12-14T07:00:00Z', { sport_type: 'TrailRun', workout_type: 1 }))).toMatchObject({ runType: 'race', indoor: false });
    expect(toImportRun(activity(3, '2026-12-14T07:00:00Z', { sport_type: 'VirtualRun', workout_type: 2, map: null }))).toMatchObject({ indoor: true, runType: 'long', routePolyline: null });
    expect(toImportRun(activity(4, '2026-12-14T07:00:00Z', { trainer: true, distance: 0, map: { summary_polyline: '' } }))).toMatchObject({ indoor: true, distanceM: 0, routePolyline: null });
    expect(toImportRun(activity(5, '2026-12-14T07:00:00Z', { sport_type: undefined, type: 'Run' }))).not.toBeNull();
  });
  it('skips other sports and unusable records, and nulls implausible optional values', () => {
    for (const sport of ['Walk', 'Ride', 'WeightTraining', 'Hike']) expect(toImportRun(activity(6, '2026-12-14T07:00:00Z', { sport_type: sport }))).toBeNull();
    expect(toImportRun(activity(7, '2026-12-14T07:00:00Z', { moving_time: 0, elapsed_time: 0 }))).toBeNull();
    expect(toImportRun(activity(8, 'not a date'))).toBeNull();
    expect(toImportRun(activity(9, '2026-12-14T07:00:00Z', { average_heartrate: 900, max_heartrate: 5, total_elevation_gain: -3, name: '  ' }))).toMatchObject({ avgHeartRate: null, maxHeartRate: null, elevationGainM: null, name: 'Run' });
    expect(toImportRun(activity(10, '2026-12-14T07:00:00Z', { name: 'x'.repeat(300) }))!.name).toHaveLength(120);
  });
});

describe('Strava sync', () => {
  let strava: Strava; let fake: ReturnType<typeof fakeStrava>; let now: number;
  const iso = (offsetDays: number) => new Date(NOW + offsetDays * DAY).toISOString();
  beforeEach(() => { now = NOW; });
  function setup(activities: ReturnType<typeof activity>[], connection: Partial<StravaConnection> = {}) {
    fake = fakeStrava(activities); strava = new Strava(config, fake.fetchImpl as typeof fetch, () => now);
    return memoryRepo(connection);
  }

  it('imports the last week forward, then backfills history in bounded pages until it is complete', async () => {
    // 700 older runs (one a day, plus rides) and two recent ones.
    const old = Array.from({ length: 700 }, (_, i) => activity(1000 + i, iso(-2 - i)));
    const rides = Array.from({ length: 50 }, (_, i) => activity(5000 + i, iso(-3 - i * 2), { sport_type: 'Ride' }));
    const db = setup([...old, ...rides, activity(1, iso(-0.5)), activity(2, iso(-1))]);
    const first = await strava.sync(userA, db.repo, { force: true });
    expect(first).toMatchObject({ connected: true, historyComplete: false, error: null });
    const lists = fake.calls.filter(call => call.url.pathname === '/api/v3/athlete/activities');
    expect(lists).toHaveLength(4);
    expect(lists.every(call => call.auth === 'Bearer access-old' && call.url.searchParams.get('per_page') === '200')).toBe(true);
    expect(db.batches[0].forwardAfter).toBe(iso(-7));
    expect(db.runs.has('5000')).toBe(false);
    expect(db.connection!.newestStart).toBe(iso(-0.5));
    // Later syncs continue backwards until a short page ends history.
    now += 3 * 60_000; await strava.sync(userA, db.repo);
    const done = await strava.sync(userA, db.repo, { force: true });
    expect(done.historyComplete).toBe(true);
    expect(db.runs.size).toBe(702);
    expect(db.connection!.backfillBefore).toBeNull();
  });

  it('throttles automatic syncs, shares a running sync, and lets Sync now through', async () => {
    const db = setup([activity(1, iso(-1))], { backfillBefore: null, newestStart: iso(-1) });
    const [a, b] = await Promise.all([strava.sync(userA, db.repo), strava.sync(userA, db.repo)]);
    expect(a).toBe(b);
    const calls = fake.calls.length;
    await strava.sync(userA, db.repo);
    expect(fake.calls).toHaveLength(calls);
    await strava.sync(userA, db.repo, { force: true });
    expect(fake.calls.length).toBeGreaterThan(calls);
    now += 2 * 60_000 + 1;
    const before = fake.calls.length;
    await strava.sync(userA, db.repo);
    expect(fake.calls.length).toBeGreaterThan(before);
  });

  it('marks the window complete only when every forward page was listed', async () => {
    const recent = Array.from({ length: 1001 }, (_, i) => activity(1 + i, new Date(NOW - 6 * DAY + i * 60_000).toISOString()));
    const db = setup(recent, { backfillBefore: null, newestStart: iso(-1) });
    await strava.sync(userA, db.repo, { force: true });
    expect(fake.calls.filter(call => call.url.pathname === '/api/v3/athlete/activities')).toHaveLength(5);
    expect(db.batches[0].forwardAfter).toBeNull();
    const db2 = setup([activity(1, iso(-1))], { backfillBefore: null, newestStart: iso(-1) });
    await strava.sync(userA, db2.repo, { force: true });
    expect(db2.batches[0].forwardAfter).toBe(iso(-8));
  });

  it('refreshes an expiring token, stores the rotated pair, and uses the new token', async () => {
    const db = setup([activity(1, iso(-1))], { expiresAt: new Date(NOW + 30_000).toISOString(), backfillBefore: null });
    await strava.sync(userA, db.repo, { force: true });
    expect(db.repo.updateStravaTokens).toHaveBeenCalledWith({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: new Date(NOW + 21_600_000).toISOString() });
    const refresh = fake.calls.find(call => call.url.pathname === '/oauth/token')!;
    expect(Object.fromEntries(refresh.body!)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-old', client_secret: 'shh-secret' });
    expect(fake.calls.filter(call => call.url.pathname.startsWith('/api/v3')).every(call => call.auth === 'Bearer access-1')).toBe(true);
  });

  it('asks for reconnection when access was revoked, and stops calling Strava', async () => {
    const db = setup([activity(1, iso(-1))], { expiresAt: new Date(NOW - 1000).toISOString() });
    fake.state.tokenStatus = 400;
    expect(await strava.sync(userA, db.repo, { force: true })).toMatchObject({ needsReconnect: true, connected: true });
    expect(db.repo.markStravaReconnect).toHaveBeenCalled();
    const calls = fake.calls.length;
    expect((await strava.sync(userA, db.repo, { force: true })).needsReconnect).toBe(true);
    expect(fake.calls).toHaveLength(calls);
    const listed = setup([activity(1, iso(-1))]);
    fake.state.listStatus = 401;
    expect((await strava.sync(userA, listed.repo, { force: true })).needsReconnect).toBe(true);
  });

  it('reports Strava outages and rate limits without failing the request, and keeps going next time', async () => {
    const db = setup([activity(1, iso(-1))]);
    fake.state.listStatus = 429;
    expect(await strava.sync(userA, db.repo, { force: true })).toMatchObject({ error: expect.stringContaining('rate limit'), needsReconnect: false });
    fake.state.listStatus = 503;
    expect((await strava.sync(userA, db.repo, { force: true })).error).toContain('couldn’t be reached');
    fake.state.listStatus = 200;
    expect((await strava.sync(userA, db.repo, { force: true })).error).toBeNull();
    expect(db.runs.has('1')).toBe(true);
  });

  it('propagates storage failures instead of hiding them', async () => {
    const db = setup([activity(1, iso(-1))]);
    db.repo.importStravaRuns.mockRejectedValueOnce(new HttpError(503, 'Storage is temporarily unavailable.'));
    await expect(strava.sync(userA, db.repo, { force: true })).rejects.toBeInstanceOf(HttpError);
  });

  it('fetches a detail only when a summary lacks heart rate, within a per-sync budget', async () => {
    const missing = Array.from({ length: 12 }, (_, i) => activity(100 + i, iso(-1 - i / 24), { average_heartrate: null, max_heartrate: null }));
    const db = setup(missing, { backfillBefore: null });
    // Forward listing is oldest first, so the budget goes to 111 down to 102.
    fake.state.details.set(111, activity(111, iso(-1), { average_heartrate: 160.4, max_heartrate: 181 }));
    await strava.sync(userA, db.repo, { force: true });
    expect(fake.calls.filter(call => /\/activities\/\d+$/.test(call.url.pathname))).toHaveLength(10);
    expect(db.runs.get('111')).toMatchObject({ avgHeartRate: 160, maxHeartRate: 181 });
    expect(db.runs.get('100')).toMatchObject({ avgHeartRate: null });
    expect(db.runs.size).toBe(12);
  });

  it('does nothing for accounts without a connection', async () => {
    const db = setup([]);
    const empty = memoryRepo();
    expect(await strava.sync(userA, empty.repo, { force: true })).toMatchObject({ connected: false });
    expect(fake.calls).toHaveLength(0);
    expect(db).toBeDefined();
  });

  it('disconnect revokes access on Strava, then removes the connection and imported runs', async () => {
    const db = setup([activity(1, iso(-1))], { backfillBefore: null });
    await strava.sync(userA, db.repo, { force: true });
    expect(await strava.disconnect(userA, db.repo)).toBe(1);
    expect(fake.calls.at(-1)).toMatchObject({ method: 'POST' });
    expect(fake.calls.at(-1)!.url.pathname).toBe('/oauth/deauthorize');
    expect(db.connection).toBeNull();
    // Strava being unreachable never blocks removing the data.
    const offline = setup([], { backfillBefore: null });
    fake.fetchImpl.mockRejectedValue(new TypeError('fetch failed'));
    expect(await strava.disconnect(userA, offline.repo)).toBe(0);
    expect(offline.repo.disconnectStrava).toHaveBeenCalled();
  });
});
