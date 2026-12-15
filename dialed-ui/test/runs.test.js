import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { auth } = vi.hoisted(() => ({ auth: { getSession: vi.fn(), refreshSession: vi.fn() } }));
vi.mock('../src/lib/supabase', () => ({ supabase: { auth } }));
import { apiFor } from '../src/lib/api';
import { cached, database } from '../src/lib/offline';
import { formatDuration, formatKm, formatLapDistance, formatPace, fromLocalInput, lapPace, historyItems, newRun, parseDuration, parseKm, runSummary, toLocalInput } from '../src/lib/runs';
import { decodePolyline, routePath } from '../src/lib/route';

describe('run formatting and parsing', () => {
  it('formats distance, duration and pace for display', () => {
    expect(formatKm(5012.4)).toBe('5.01');
    expect(formatKm(120_400)).toBe('120.4');
    expect(formatDuration(1500)).toBe('25:00');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatPace(299.6)).toBe('5:00 /km');
    expect(formatPace(null)).toBe('—');
    expect(runSummary({ distanceM: 10_000, movingTimeS: 3000 })).toBe('10.00 km · 5:00 /km · 50:00');
    expect(runSummary({ distanceM: 0, movingTimeS: 1800 })).toBe('30:00 · no distance recorded');
  });
  it('formats laps in metres until a kilometre, with pace over the whole lap', () => {
    expect(formatLapDistance(399.6)).toBe('400 m');
    expect(formatLapDistance(1000)).toBe('1.00 km');
    expect(lapPace({ distanceM: 400, movingTimeS: 30, elapsedTimeS: 90 })).toBe('3:45 /km');
    expect(lapPace({ distanceM: 0, movingTimeS: 60, elapsedTimeS: 60 })).toBe('—');
  });
  it('accepts the time formats people type and rejects the rest', () => {
    expect(parseDuration('27:45')).toBe(1665);
    expect(parseDuration('1:02:03')).toBe(3723);
    expect(parseDuration('45')).toBe(2700);
    expect(parseDuration(' 30.5 ')).toBe(1830);
    for (const bad of ['', '0', '0:00', '12:75', '1:2:3:4', 'abc', '-5', '5:']) expect(parseDuration(bad), bad).toBeNull();
  });
  it('reads kilometres with a point or a comma', () => {
    expect(parseKm('5.2')).toBe(5200);
    expect(parseKm('10,55')).toBe(10_550);
    for (const bad of ['', '0', '-3', '1e3', 'five', '1001']) expect(parseKm(bad), bad).toBeNull();
  });
  it('round-trips local date-time inputs', () => {
    const iso = new Date(2026, 11, 14, 7, 30).toISOString();
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
    expect(fromLocalInput('')).toBeNull();
    expect(newRun(new Date(iso))).toMatchObject({ source: 'manual', version: 0, startedAt: iso, stravaActivityId: null });
  });
});

describe('history list', () => {
  const lift = (id, completedAt, status = 'completed') => ({ id, state: 'synced', workout: { id, status, completedAt, exercises: [] } });
  const run = (id, startedAt) => ({ id, startedAt, distanceM: 5000, movingTimeS: 1500 });
  it('merges completed workouts and runs newest first, and filters each kind', () => {
    const rows = [lift('push', '2026-12-13T18:00:00.000Z'), lift('open', null, 'in_progress'), lift('legs', '2026-12-10T18:00:00.000Z')];
    const runs = [run('easy', '2026-12-14T07:00:00.000Z'), run('long', '2026-12-11T07:00:00.000Z')];
    expect(historyItems(rows, runs).map(item => item.id)).toEqual(['easy', 'push', 'long', 'legs']);
    expect(historyItems(rows, runs, 'lifting').map(item => item.id)).toEqual(['push', 'legs']);
    expect(historyItems(rows, runs, 'running').map(item => item.id)).toEqual(['easy', 'long']);
  });
});

describe('route drawing', () => {
  it('decodes Google encoded polylines', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
    expect(decodePolyline('')).toEqual([]);
    expect(decodePolyline(null)).toEqual([]);
    // A truncated string yields the points decoded so far instead of throwing.
    expect(decodePolyline('_p~iF~ps|U_ulL')).toEqual([[38.5, -120.2]]);
  });
  it('fits a route into the box with its real proportions', () => {
    const path = routePath([[53.3498, -6.2603], [53.3598, -6.2603], [53.3598, -6.2403]], { width: 300, height: 200, padding: 10 });
    expect(path.d.startsWith('M')).toBe(true);
    const coords = path.d.split(/[ML]/).filter(Boolean).map(pair => pair.trim().split(' ').map(Number));
    for (const [x, y] of coords) { expect(x).toBeGreaterThanOrEqual(10); expect(x).toBeLessThanOrEqual(290); expect(y).toBeGreaterThanOrEqual(10); expect(y).toBeLessThanOrEqual(190); }
    // 0.01° of latitude is about 1.1 km; 0.02° of longitude at Dublin is about 1.3 km.
    const width = coords[2][0] - coords[1][0]; const height = coords[0][1] - coords[1][1];
    expect(width / height).toBeCloseTo(2 * Math.cos(53.3565 * Math.PI / 180), 1);
    expect(path.start).toEqual(coords[0]); expect(path.end).toEqual(coords[2]);
    expect(routePath([[53, -6]])).toBeNull();
    expect(routePath([[53, -6], [53, -6]])).toBeNull();
  });
});

describe('run saves and the run list', () => {
  const session = { data: { session: { user: { id: 'alice' }, access_token: 'token' } }, error: null };
  const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  beforeEach(async () => {
    const db = await database(); await db.clear('cache');
    auth.getSession.mockReset().mockResolvedValue(session);
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('replays the same run mutation after a lost response, like routines', async () => {
    const value = newRun();
    fetch.mockRejectedValueOnce(new TypeError('Network connection lost')).mockImplementationOnce(async (_url, options) => response({ ...JSON.parse(options.body).run, version: 1 }));
    await expect(apiFor('alice').saveRun(value)).rejects.toThrow('Network');
    expect((await cached('alice', `runMutation:${value.id}`)).pending.run).toEqual(value);
    expect((await apiFor('alice').saveRun(value)).version).toBe(1);
    expect(fetch.mock.calls[0][0]).toMatch(new RegExp(`/api/runs/${value.id}$`));
    expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body);
  });
  it('sends the held etag and calls the Strava endpoints', async () => {
    fetch.mockImplementation(async () => response({ etag: '3.99', unchanged: true }));
    const api = apiFor('alice');
    await api.runs('3.99'); await api.runs();
    await api.syncStrava(true); await api.stravaFinish(); await api.disconnectStrava();
    const calls = fetch.mock.calls.map(([url, options]) => [new URL(url).pathname + new URL(url).search, options.method ?? 'GET', options.body]);
    expect(calls).toEqual([
      ['/api/runs?etag=3.99', 'GET', undefined], ['/api/runs', 'GET', undefined],
      ['/api/strava/sync', 'POST', '{"force":true}'], ['/api/strava/finish', 'POST', '{}'], ['/api/strava', 'DELETE', undefined],
    ]);
  });
});
