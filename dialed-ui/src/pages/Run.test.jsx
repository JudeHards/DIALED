// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), params: {}, training: {} }));
vi.mock('react-router-dom', () => ({ useParams: () => mocks.params, useLocation: () => ({ pathname: '/' }), useNavigate: () => mocks.navigate, Link: ({ children, to, className }) => <a className={className} href={to}>{children}</a> }));
vi.mock('../lib/Training', () => ({ useTraining: () => mocks.training }));
import Run from './Run';

const stravaRun = { id: '6b0d2c5e-1d43-4e0c-9a51-1f9e8a2b7c11', name: 'Morning Run', version: 3, source: 'strava', stravaActivityId: '13579', startedAt: '2026-12-14T07:00:00.000Z',
  distanceM: 8012.4, movingTimeS: 2480, elapsedTimeS: 2550, elevationGainM: 61, avgHeartRate: 152, maxHeartRate: 178, indoor: false,
  routePolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', laps: null, runType: null, rpe: null, notes: null };
let api;
beforeEach(() => {
  vi.clearAllMocks();
  api = { saveRun: vi.fn(async run => ({ ...run, version: run.version + 1 })), deleteRun: vi.fn(async () => null) };
  mocks.training = { api, runs: [stravaRun], ready: true, online: true, storeRun: vi.fn(async () => undefined), refresh: vi.fn(async () => undefined) };
});
afterEach(cleanup);

describe('adding a run by hand', () => {
  beforeEach(() => { mocks.params = {}; });
  it('explains invalid input next to the fields and saves nothing', () => {
    render(<Run/>);
    fireEvent.change(screen.getByLabelText('Distance (km)'), { target: { value: 'far' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '12:75' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add run' }));
    expect(screen.getByText(/Enter the distance in km/)).toBeTruthy();
    expect(screen.getByText(/Enter the time as h:mm:ss/)).toBeTruthy();
    expect(screen.getByLabelText('Distance (km)').getAttribute('aria-invalid')).toBe('true');
    expect(api.saveRun).not.toHaveBeenCalled();
  });
  it('previews pace, saves a manual run with type, effort and notes, and opens it', async () => {
    render(<Run/>);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Treadmill tempo' } });
    fireEvent.change(screen.getByLabelText('Distance (km)'), { target: { value: '8,0' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '36:00' } });
    expect(screen.getByText('Pace 4:30 /km')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Treadmill or indoor run/));
    fireEvent.click(screen.getByRole('button', { name: 'Tempo' }));
    fireEvent.click(screen.getByRole('button', { name: '7' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: '  Steady  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add run' }));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
    const saved = api.saveRun.mock.calls[0][0];
    expect(saved).toMatchObject({ name: 'Treadmill tempo', source: 'manual', distanceM: 8000, movingTimeS: 2160, indoor: true, runType: 'tempo', rpe: 7, notes: 'Steady', version: 0 });
    expect(mocks.training.storeRun).toHaveBeenCalledWith({ ...saved, version: 1 });
    expect(mocks.navigate).toHaveBeenCalledWith(`/run/${saved.id}`, { replace: true });
  });
  it('needs a connection to save', () => {
    mocks.training.online = false;
    render(<Run/>);
    expect(screen.getByRole('button', { name: 'Add run' }).disabled).toBe(true);
    expect(screen.getByText('Connect to the internet to save runs.')).toBeTruthy();
  });
});

describe('a run imported from Strava', () => {
  beforeEach(() => { mocks.params = { id: stravaRun.id }; });
  it('shows Strava’s numbers, the route shape and attribution, without editable Strava fields', () => {
    render(<Run/>);
    expect(screen.getByRole('heading', { name: 'Morning Run' })).toBeTruthy();
    expect(screen.getByText('8.01 km')).toBeTruthy();
    expect(screen.getByText('5:10 /km')).toBeTruthy();
    expect(screen.getByText('152 bpm')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Route shape of Morning Run' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View on Strava' }).getAttribute('href')).toBe('https://www.strava.com/activities/13579');
    expect(screen.getByText('Powered by Strava')).toBeTruthy();
    expect(screen.queryByLabelText('Distance (km)')).toBeNull();
    expect(screen.queryByText('Delete run')).toBeNull();
  });
  it('breaks an interval run into its laps, and shows nothing for a single lap', () => {
    const work = { distanceM: 800, movingTimeS: 170, elapsedTimeS: 170, avgHeartRate: 172, maxHeartRate: 182 };
    const rest = { distanceM: 200.4, movingTimeS: 40, elapsedTimeS: 120, avgHeartRate: null, maxHeartRate: null };
    mocks.training.runs = [{ ...stravaRun, laps: [work, rest, work, { ...work, distanceM: 1609.3, elapsedTimeS: 400 }] }];
    const { unmount } = render(<Run/>);
    const table = screen.getByRole('table', { name: 'Laps of Morning Run, in order' });
    const rows = table.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(4);
    expect([...rows[0].children].map(cell => cell.textContent)).toEqual(['1', '800 m', '2:50', '3:33 /km', '172 bpm']);
    expect([...rows[1].children].map(cell => cell.textContent)).toEqual(['2', '200 m', '2:00', '9:59 /km', '—']);
    expect(rows[3].children[1].textContent).toBe('1.61 km');
    expect(screen.getByText(/4 laps from Strava/)).toBeTruthy();
    unmount();
    for (const laps of [null, [], [work]]) {
      mocks.training.runs = [{ ...stravaRun, laps }];
      const view = render(<Run/>);
      expect(screen.queryByRole('heading', { name: 'Intervals' })).toBeNull();
      view.unmount();
    }
  });
  it('saves only type, effort and notes onto the latest version', async () => {
    render(<Run/>);
    fireEvent.click(screen.getByRole('button', { name: 'Long run' }));
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Run saved.')).toBeTruthy());
    expect(api.saveRun).toHaveBeenCalledWith({ ...stravaRun, runType: 'long', rpe: 4 });
  });
  it('keeps edits and refreshes when the run changed elsewhere', async () => {
    api.saveRun.mockRejectedValueOnce(Object.assign(new Error('Run changed on another device'), { status: 409 }));
    render(<Run/>);
    fireEvent.click(screen.getByRole('button', { name: 'Race' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText(/save again to apply them/)).toBeTruthy());
    expect(mocks.training.refresh).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Race' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('a manual run', () => {
  it('can be deleted after confirmation', async () => {
    const manual = { ...stravaRun, id: 'a3c9f7b2-5d1e-4f6a-8b2c-9d0e1f2a3b4c', source: 'manual', stravaActivityId: null, routePolyline: null, version: 2 };
    mocks.training.runs = [manual]; mocks.params = { id: manual.id };
    render(<Run/>);
    expect(screen.getByLabelText('Distance (km)').value).toBe('8.0124');
    fireEvent.click(screen.getByRole('button', { name: 'Delete run' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete run' })[0]);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/workout', { replace: true }));
    expect(api.deleteRun).toHaveBeenCalledWith(manual);
    expect(mocks.training.storeRun).toHaveBeenCalledWith(manual, true);
  });
});
