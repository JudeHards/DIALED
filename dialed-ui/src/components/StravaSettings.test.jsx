// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ training: {} }));
vi.mock('../lib/Training', () => ({ useTraining: () => mocks.training }));
import StravaSettings from './StravaSettings';

const status = (overrides = {}) => ({ configured: true, connected: false, athleteName: null, lastSyncedAt: null, historyComplete: false, needsReconnect: false, imported: 0, error: null, ...overrides });
let api;
beforeEach(() => {
  localStorage.clear();
  api = {
    stravaAuthorize: vi.fn(async () => ({ url: 'https://www.strava.com/oauth/authorize?state=signed' })),
    syncStrava: vi.fn(async () => status({ connected: true, imported: 2 })),
    disconnectStrava: vi.fn(async () => ({ removedRuns: 3 })),
  };
  mocks.training = { api, userId: 'user-1', online: true, strava: status(), refresh: vi.fn(async () => undefined), storeStrava: vi.fn(async () => undefined),
    runs: [{ id: 'a', source: 'strava' }, { id: 'b', source: 'strava' }, { id: 'c', source: 'strava' }, { id: 'd', source: 'manual' }] };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Strava settings', () => {
  it('explains when the server has no Strava keys', () => {
    mocks.training.strava = status({ configured: false });
    render(<StravaSettings/>);
    expect(screen.getByText(/isn’t set up on the Dialed server/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect with Strava' })).toBeNull();
    expect(api.stravaAuthorize).not.toHaveBeenCalled();
  });

  it('opens Strava straight from the tap with a prepared link and remembers to finish', async () => {
    const opened = { opener: 'app' };
    vi.stubGlobal('open', vi.fn(() => opened));
    render(<StravaSettings/>);
    await waitFor(() => expect(api.stravaAuthorize).toHaveBeenCalled());
    await Promise.resolve();
    fireEvent.click(screen.getByRole('button', { name: 'Connect with Strava' }));
    expect(window.open).toHaveBeenCalledWith('https://www.strava.com/oauth/authorize?state=signed', '_blank');
    expect(opened.opener).toBeNull();
    expect(Number(localStorage.getItem('dialed:stravaConnect:user-1'))).toBeGreaterThan(0);
    expect(screen.getByText(/Approve Dialed on Strava/)).toBeTruthy();
  });

  it('shows the connection, syncs on request and disconnects only after confirming', async () => {
    mocks.training.strava = status({ connected: true, athleteName: 'Jude H', lastSyncedAt: '2026-12-15T08:00:00.000Z', historyComplete: true });
    render(<StravaSettings/>);
    expect(screen.getByText(/Connected as Jude H\./)).toBeTruthy();
    expect(screen.getByText(/3 runs imported\./)).toBeTruthy();
    expect(api.stravaAuthorize).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(screen.getByText('2 runs updated from Strava.')).toBeTruthy());
    expect(api.syncStrava).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Strava' }));
    expect(screen.getByText(/remove the 3 runs it imported/)).toBeTruthy();
    expect(api.disconnectStrava).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect and remove imported runs' }));
    await waitFor(() => expect(screen.getByText(/3 imported runs were removed/)).toBeTruthy());
    expect(mocks.training.storeStrava).toHaveBeenLastCalledWith(expect.objectContaining({ connected: false }));
  });

  it('asks to reconnect when access was revoked', async () => {
    mocks.training.strava = status({ connected: true, needsReconnect: true });
    render(<StravaSettings/>);
    expect(screen.getByText(/expired or was revoked/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sync now' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Reconnect Strava' })).toBeTruthy();
    await waitFor(() => expect(api.stravaAuthorize).toHaveBeenCalled());
  });

  it('finishes the connection when the callback page sends the user back', async () => {
    window.history.replaceState(null, '', '/settings?strava=connected');
    render(<StravaSettings/>);
    expect(screen.getByText('Finishing your Strava connection…')).toBeTruthy();
    expect(mocks.training.refresh).toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });
});
