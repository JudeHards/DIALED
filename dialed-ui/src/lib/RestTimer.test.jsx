// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ training: {}, pathname: '/start-workout/w1' }));
vi.mock('./Training', () => ({ useTraining: () => mocks.training }));
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: mocks.pathname }), Link: ({ children, to }) => <a href={to}>{children}</a> }));
import { RestTimerProvider, useRestTimer } from './RestTimer.jsx';
import RestTimerBar from '../components/RestTimerBar';

const exercise = { id: 'e1', exerciseId: 'bench', workoutId: 'w1', snapshot: { name: 'Bench Press', movement: 'compound' } };
function Starter() { const { start } = useRestTimer(); return <button onClick={() => start(exercise)}>Log set</button>; }
const app = () => render(<RestTimerProvider><Starter/><RestTimerBar/></RestTimerProvider>);

let release; let request;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-08T12:00:00Z'), toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  localStorage.clear();
  mocks.training = { userId: 'u1', api: { scheduleRestAlert: vi.fn(async () => null), cancelRestAlert: vi.fn(async () => null), restAlertConfig: vi.fn(async () => ({ publicKey: 'AQID' })) } };
  mocks.pathname = '/start-workout/w1';
  release = vi.fn(async () => {});
  request = vi.fn(async () => ({ released: false, release }));
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); delete navigator.wakeLock; });

describe('rest timer provider', () => {
  it('counts down from an end timestamp, holds a wake lock and survives a reload', async () => {
    const view = app();
    fireEvent.click(screen.getByText('Log set'));
    expect(screen.getByRole('timer').textContent).toBe('2:30');
    expect(screen.getByText('Bench Press')).toBeTruthy();
    await act(async () => {});
    expect(request).toHaveBeenCalledWith('screen');

    // Simulate iOS suspending the app: the clock jumps with no ticks in between.
    act(() => { vi.setSystemTime(Date.now() + 100_000); document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByRole('timer').textContent).toBe('0:50');

    view.unmount();
    app();
    expect(screen.getByRole('timer').textContent).toBe('0:50');
  });

  it('adjusts, remembers the rest per exercise, and finishes', async () => {
    app();
    fireEvent.click(screen.getByText('Log set'));
    fireEvent.click(screen.getByLabelText('Rest 15 seconds more'));
    expect(screen.getByRole('timer').textContent).toBe('2:45');
    expect(JSON.parse(localStorage.getItem('dialed:restPrefs:u1')).rest.bench).toBe(165);
    act(() => { vi.advanceTimersByTime(165_000); });
    expect(screen.getByText('Rest complete', { selector: '.rest-label' })).toBeTruthy();
    expect(screen.getByText('Dismiss')).toBeTruthy();
    await act(async () => {});
    expect(release).toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(9_000); });
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('skip clears the timer and links back from other pages', () => {
    mocks.pathname = '/routines';
    app();
    fireEvent.click(screen.getByText('Log set'));
    expect(screen.getByText('Back to workout').getAttribute('href')).toBe('/start-workout/w1');
    fireEvent.click(screen.getByText('Skip'));
    expect(screen.queryByRole('timer')).toBeNull();
    expect(localStorage.getItem('dialed:restTimer:u1')).toBeNull();
  });

  it('drops a timer that finished long ago', () => {
    localStorage.setItem('dialed:restTimer:u1', JSON.stringify({ id: 'x', startedAt: Date.now() - 300_000, endsAt: Date.now() - 120_000 }));
    app();
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('schedules a lock-screen push for the end time and cancels it on skip', async () => {
    localStorage.setItem('dialed:restPrefs:u1', JSON.stringify({ alerts: true }));
    const subscription = { toJSON: () => ({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }) };
    vi.stubGlobal('Notification', { permission: 'granted' });
    Object.defineProperty(navigator, 'serviceWorker', { value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => subscription } }) }, configurable: true });
    app();
    fireEvent.click(screen.getByText('Log set'));
    await act(async () => {});
    const { scheduleRestAlert, cancelRestAlert } = mocks.training.api;
    expect(scheduleRestAlert).toHaveBeenCalledOnce();
    const [id, alert] = scheduleRestAlert.mock.calls[0];
    expect(alert).toMatchObject({ endsAt: new Date(Date.now() + 150_000).toISOString(), title: 'Rest complete', navigate: `${window.location.origin}/start-workout/w1`, subscription: subscription.toJSON() });
    fireEvent.click(screen.getByLabelText('Rest 15 seconds more'));
    await act(async () => {});
    expect(scheduleRestAlert).toHaveBeenCalledTimes(2);
    expect(scheduleRestAlert.mock.calls[1][1].endsAt).toBe(new Date(Date.now() + 165_000).toISOString());
    fireEvent.click(screen.getByText('Skip'));
    expect(cancelRestAlert).toHaveBeenCalledWith(id);
    vi.unstubAllGlobals(); delete navigator.serviceWorker;
  });
});
