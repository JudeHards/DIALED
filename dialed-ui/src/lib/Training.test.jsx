// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ api: {} }));
vi.mock('./Auth', () => ({ useAuth: () => ({ user: { id: 'runner-1' } }) }));
vi.mock('./api', () => ({ apiFor: () => mocks.api }));
import { TrainingProvider, useTraining } from './Training';
import { markStravaConnecting } from './stravaConnect';
import { database } from './offline';

const run = { id: 'run-1', name: 'Morning Run', startedAt: '2026-12-14T07:00:00.000Z', distanceM: 5000, movingTimeS: 1500 };
const status = (overrides = {}) => ({ configured: true, connected: true, athleteName: 'Jude', lastSyncedAt: null, historyComplete: true, needsReconnect: false, imported: 1, error: null, ...overrides });
function Probe() {
  const { runs, strava, ready } = useTraining();
  return <p>{ready ? `${runs.length} runs · ${strava?.connected ? 'connected' : 'not connected'}` : 'loading'}</p>;
}
beforeEach(async () => {
  const db = await database(); await db.clear('cache'); await db.clear('drafts');
  localStorage.clear();
  mocks.api = {
    exercises: vi.fn(async () => []), routines: vi.fn(async () => []), workouts: vi.fn(async () => []), profile: vi.fn(async () => ({ timezone: 'Europe/Dublin' })),
    saveProfile: vi.fn(), runs: vi.fn(async () => ({ etag: '1.5', runs: [run] })),
    syncStrava: vi.fn(async () => status()), stravaFinish: vi.fn(async () => ({ ...status(), linked: true })),
  };
});
afterEach(cleanup);

describe('training data and Strava', () => {
  it('syncs Strava before fetching runs, then serves runs from the device', async () => {
    const order = [];
    mocks.api.syncStrava.mockImplementation(async () => { order.push('sync'); return status(); });
    mocks.api.runs.mockImplementation(async () => { order.push('runs'); return { etag: '1.5', runs: [run] }; });
    render(<TrainingProvider><Probe/></TrainingProvider>);
    await waitFor(() => expect(screen.getByText('1 runs · connected')).toBeTruthy());
    expect(order.slice(0, 2)).toEqual(['sync', 'runs']);
    expect(mocks.api.stravaFinish).not.toHaveBeenCalled();
    expect(mocks.api.runs).toHaveBeenCalledWith(undefined);
  });

  it('claims a pending Strava connection when the app comes back, then clears the flag', async () => {
    markStravaConnecting('runner-1');
    render(<TrainingProvider><Probe/></TrainingProvider>);
    await waitFor(() => expect(mocks.api.stravaFinish).toHaveBeenCalled());
    await waitFor(() => expect(localStorage.getItem('dialed:stravaConnect:runner-1')).toBeNull());
    expect(mocks.api.syncStrava).not.toHaveBeenCalled();
  });

  it('keeps waiting for a connection Strava hasn’t confirmed yet', async () => {
    markStravaConnecting('runner-1');
    mocks.api.stravaFinish.mockResolvedValue({ ...status({ connected: false }), linked: false });
    render(<TrainingProvider><Probe/></TrainingProvider>);
    await waitFor(() => expect(screen.getByText('1 runs · not connected')).toBeTruthy());
    expect(localStorage.getItem('dialed:stravaConnect:runner-1')).not.toBeNull();
  });

  it('sends the held etag and keeps the cached list when nothing changed', async () => {
    const first = render(<TrainingProvider><Probe/></TrainingProvider>);
    await waitFor(() => expect(screen.getByText('1 runs · connected')).toBeTruthy());
    first.unmount();
    mocks.api.runs.mockResolvedValue({ etag: '1.5', unchanged: true });
    render(<TrainingProvider><Probe/></TrainingProvider>);
    await waitFor(() => expect(mocks.api.runs).toHaveBeenLastCalledWith('1.5'));
    await waitFor(() => expect(screen.getByText('1 runs · connected')).toBeTruthy());
  });
});
