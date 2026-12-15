// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ training: {} }));
vi.mock('react-router-dom', () => ({ useParams: () => ({}), useLocation: () => ({ pathname: '/workout' }), useNavigate: () => vi.fn(), Link: ({ children, to, className }) => <a className={className} href={to}>{children}</a> }));
vi.mock('../lib/Training', () => ({ useTraining: () => mocks.training }));
import Workout from './Workout';

afterEach(cleanup);
const lift = { id: 'push', state: 'synced', workout: { id: 'push', name: 'Push day', status: 'completed', completedAt: '2026-12-13T18:00:00.000Z', exercises: [] } };
const run = { id: 'easy', name: 'Morning Run', source: 'strava', startedAt: '2026-12-14T07:00:00.000Z', distanceM: 5000, movingTimeS: 1500, runType: 'easy' };

describe('training history', () => {
  it('lists runs and workouts together, newest first, and filters by kind', () => {
    mocks.training = { rows: [lift], runs: [run], strava: { connected: true }, ready: true };
    render(<Workout/>);
    const cards = screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent);
    expect(cards).toEqual(['Morning Run', 'Push day']);
    expect(screen.getByText('5.00 km · 5:00 /km · 25:00 · Easy · Strava')).toBeTruthy();
    expect(screen.getByText('Morning Run').closest('a').getAttribute('href')).toBe('/run/easy');
    fireEvent.click(screen.getByRole('radio', { name: 'Lifting' }));
    expect(screen.queryByText('Morning Run')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Running' }));
    expect(screen.queryByText('Push day')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Running' }).getAttribute('aria-checked')).toBe('true');
  });
  it('points an empty running history to Strava until it is connected', () => {
    mocks.training = { rows: [lift], runs: [], strava: { connected: false }, ready: true };
    render(<Workout/>);
    fireEvent.click(screen.getByRole('radio', { name: 'Running' }));
    expect(screen.getByText('Connect Strava').getAttribute('href')).toBe('/settings');
    cleanup();
    mocks.training = { ...mocks.training, strava: { connected: true } };
    render(<Workout/>);
    fireEvent.click(screen.getByRole('radio', { name: 'Running' }));
    expect(screen.getByText('Add a run').getAttribute('href')).toBe('/run/new');
  });
});
