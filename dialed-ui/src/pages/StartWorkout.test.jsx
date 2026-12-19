// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act, within } from '@testing-library/react';
import { exercises } from '@dialed/shared';

const mocks = vi.hoisted(() => ({ startRest: vi.fn(), params: {}, navigate: vi.fn(), training: {}, draft: vi.fn(), drafts: vi.fn(), discardDraft: vi.fn(), saveDraft: vi.fn(), syncDrafts: vi.fn(), adoptCloudVersion: vi.fn() }));
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: '/' }), useParams: () => mocks.params, useNavigate: () => mocks.navigate, Link: ({ children, to }) => <a href={to}>{children}</a> }));
vi.mock('../lib/Training', () => ({ useTraining: () => mocks.training }));
vi.mock('../lib/offline', () => ({ draft: mocks.draft, drafts: mocks.drafts, discardDraft: mocks.discardDraft, saveDraft: mocks.saveDraft, syncDrafts: mocks.syncDrafts, adoptCloudVersion: mocks.adoptCloudVersion, separateCopy: value => value }));
vi.mock('../components/Recommendation', () => ({ default: ({ onApply }) => <button onClick={() => onApply(45)}>Apply test load</button> }));
vi.mock('../lib/RestTimer.jsx', () => ({ useRestTimer: () => ({ prefs: { autoStart: true }, start: mocks.startRest }) }));
import StartWorkout from './StartWorkout';

const id = '11111111-1111-4111-8111-111111111111';
function fixture() {
  return { id, name: 'Upper A', routineId: null, version: 1, status: 'in_progress', startedAt: '2026-10-07T10:00:00.000Z', completedAt: null,
    exercises: [{ id: '22222222-2222-4222-8222-222222222222', exerciseId: exercises[0].id, snapshot: exercises[0], prescription: { workingSets: 1, repMin: 8, repMax: 12, incrementKg: 2.5 }, sets: [{ id: '33333333-3333-4333-8333-333333333333', weight: 40, reps: 10, rir: null, warmup: false, completed: true }] }] };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.params = { id };
  mocks.training = { userId: 'user-1', rows: [], catalog: exercises, api: {}, ready: true };
  mocks.draft.mockResolvedValue({ workout: fixture() });
  mocks.drafts.mockResolvedValue([]);
  mocks.discardDraft.mockResolvedValue(undefined);
  mocks.saveDraft.mockResolvedValue({});
  mocks.syncDrafts.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('workout editor persistence', () => {
  it('creates one session under React StrictMode', async () => {
    mocks.params = {};
    render(<StrictMode><StartWorkout/></StrictMode>);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    expect(mocks.navigate.mock.calls[0][0]).toMatch(/^\/start-workout\/[a-f0-9-]+$/);
  });

  it('resumes the session in progress instead of starting another', async () => {
    mocks.params = {};
    mocks.drafts.mockResolvedValue([{ id, state: 'synced', workout: fixture() }]);
    render(<StrictMode><StartWorkout/></StrictMode>);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(`/start-workout/${id}`, { replace: true }));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft).not.toHaveBeenCalled();
  });

  it('discards from the options sheet, then returns to the overview with Undo', async () => {
    const discardWorkout = vi.fn().mockResolvedValue(undefined);
    mocks.training = { ...mocks.training, discardWorkout };
    render(<StartWorkout/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Workout options' }));
    expect(screen.getByText(/The sets you’ve entered will be deleted/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel', hidden: true })).toBeNull());
    expect(discardWorkout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Workout options' }));
    fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Discard workout', hidden: true }));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true }));
    expect(discardWorkout).toHaveBeenCalledWith(expect.objectContaining({ id }));
  });

  it('continues saving after an earlier device write fails', async () => {
    mocks.saveDraft.mockRejectedValueOnce(new Error('quota exceeded'));
    render(<StartWorkout/>);
    const name = await screen.findByLabelText('Workout name');
    fireEvent.change(name, { target: { value: 'First edit' } });
    await screen.findByText(/Device storage failed/);
    fireEvent.change(name, { target: { value: 'Second edit' } });
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(2));
    expect(mocks.saveDraft.mock.calls[1][1].name).toBe('Second edit');
    await waitFor(() => expect(screen.queryByText(/Device storage failed/)).toBeNull());
  });

  it('does not overwrite a pending local edit with a synced older snapshot', async () => {
    let finishWrite;
    mocks.saveDraft.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
    const view = render(<StartWorkout/>);
    const name = await screen.findByLabelText('Workout name');
    fireEvent.change(name, { target: { value: 'My latest edit' } });
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(1));
    mocks.training = { ...mocks.training, rows: [{ id, state: 'synced', serverVersion: 2, workout: { ...fixture(), version: 2, name: 'Older server snapshot' } }] };
    view.rerender(<StartWorkout/>);
    expect(screen.getByLabelText('Workout name').value).toBe('My latest edit');
    await act(async () => { finishWrite({}); });
    expect(screen.getByLabelText('Workout name').value).toBe('My latest edit');
  });

  it('writes the complete latest session before navigating, even after a failed draft save', async () => {
    mocks.saveDraft.mockRejectedValueOnce(new Error('temporary storage failure'));
    render(<StartWorkout/>);
    fireEvent.change(await screen.findByLabelText('Workout name'), { target: { value: 'Recovered latest name' } });
    await screen.findByText(/Device storage failed/);
    fireEvent.click(screen.getAllByRole('button', { name: /Complete workout/ })[0]);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(`/workout/${id}`));
    const saved = mocks.saveDraft.mock.calls.at(-1)[1];
    expect(saved).toMatchObject({ id, name: 'Recovered latest name', status: 'completed' });
    expect(saved.completedAt).toBeTruthy();
  });

  it('applies suggestions only to empty, unfinished working sets', async () => {
    const workout = fixture();
    const template = workout.exercises[0].sets[0];
    workout.exercises[0].sets = [
      { ...template, id: crypto.randomUUID(), weight: null, completed: false },
      { ...template, id: crypto.randomUUID(), weight: 32, completed: false },
      { ...template, id: crypto.randomUUID(), weight: null, completed: false, warmup: true },
      template,
    ];
    mocks.draft.mockResolvedValue({ workout });
    render(<StartWorkout/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply test load' }));
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(1));
    expect(mocks.saveDraft.mock.calls[0][1].exercises[0].sets.map(set => set.weight)).toEqual([45, 32, null, 40]);
  });
});


describe('one-thumb set logging', () => {
  function withPrevious() {
    const workout = fixture();
    const template = workout.exercises[0].sets[0];
    workout.exercises[0].sets = [
      { ...template, weight: null, reps: null, completed: false },
      { ...template, id: crypto.randomUUID(), weight: null, reps: null, completed: false },
      { ...template, id: crypto.randomUUID(), weight: 35, reps: 9, completed: false },
    ];
    const previous = { ...fixture(), id: crypto.randomUUID(), status: 'completed', completedAt: '2026-10-06T10:00:00.000Z' };
    previous.exercises[0].sets = workout.exercises[0].sets.map((set, index) => ({ ...set, weight: 40 + index, reps: 10, completed: true }));
    mocks.training.rows = [{ state: 'synced', workout: previous }];
    mocks.draft.mockResolvedValue({ workout });
    return workout;
  }

  it('logs a repeated set with one tap, advances to the next set, and keeps status when reopened', async () => {
    withPrevious();
    const view = render(<StartWorkout/>);
    const weight = await screen.findByLabelText('Weight in kg');
    expect(weight.value).toBe('');
    expect(weight.placeholder).toBe('40');
    expect(screen.getByRole('button', { name: /Set 2: 41 kg × 10 reps. Not logged/ })).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
    expect(screen.getAllByRole('button', { name: /Complete workout/ })[0].disabled).toBe(true);
    fireEvent.blur(screen.getByLabelText('Reps'));
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(mocks.startRest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Log set.*40 kg × 10/ }));
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(1));
    // Logging a set starts rest for that exercise in this workout.
    expect(mocks.startRest).toHaveBeenCalledOnce();
    expect(mocks.startRest.mock.calls[0][0]).toMatchObject({ exerciseId: exercises[0].id, workoutId: id });
    expect(mocks.startRest.mock.calls[0][1]).toEqual({ warmup: false });
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
    expect(screen.getByLabelText('Weight in kg').placeholder).toBe('41');
    expect(screen.getByText(/^Set 2 of 3/)).toBeTruthy();
    const savedDraft = structuredClone(mocks.saveDraft.mock.calls[0][1]);
    view.unmount();
    mocks.draft.mockResolvedValue({ workout: savedDraft });
    render(<StartWorkout/>);
    await screen.findByLabelText('Weight in kg');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
    expect(screen.getByText(/^Set 2 of 3/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Complete workout/ })[0]);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(`/workout/${id}`));
    const completed = mocks.saveDraft.mock.calls.at(-1)[1];
    expect(completed.exercises[0].sets.map(set => set.completed)).toEqual([true, false, false]);
    expect(completed.exercises[0].sets[0]).toMatchObject({ weight: 40, reps: 10 });
    expect(completed.exercises[0].sets[1]).toMatchObject({ weight: null, reps: null });
    expect(completed.exercises[0].sets[2]).toMatchObject({ weight: 35, reps: 9, completed: false });
  });

  it('retargets the dock when a set is tapped', async () => {
    withPrevious();
    render(<StartWorkout/>);
    fireEvent.click(await screen.findByRole('button', { name: /^Set 3:/ }));
    expect(screen.getByText(/^Set 3 of 3/)).toBeTruthy();
    expect(screen.getByLabelText('Weight in kg').value).toBe('35');
  });

  it('deletes a set at once and restores it in place with Undo', async () => {
    withPrevious();
    render(<StartWorkout/>);
    fireEvent.click(await screen.findByRole('button', { name: /^Delete set 1 of 3/ }));
    await waitFor(() => expect(screen.getByText('Set 1 deleted')).toBeTruthy());
    expect(mocks.saveDraft.mock.calls.at(-1)[1].exercises[0].sets).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(mocks.saveDraft.mock.calls.at(-1)[1].exercises[0].sets).toHaveLength(3));
    expect(mocks.saveDraft.mock.calls.at(-1)[1].exercises[0].sets[2]).toMatchObject({ weight: 35, reps: 9 });
    expect(screen.queryByText('Set 1 deleted')).toBeNull();
  });

  it('removes an exercise from its options with Undo instead of a confirmation', async () => {
    render(<StartWorkout/>);
    // Every set is logged, so the exercise starts collapsed: open it, then its options.
    fireEvent.click(await screen.findByRole('button', { name: name => name.startsWith(exercises[0].name) }));
    expect(screen.queryByRole('button', { name: `Remove ${exercises[0].name}` })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `Options for ${exercises[0].name}` }));
    fireEvent.click(screen.getByRole('button', { name: `Remove ${exercises[0].name}` }));
    await waitFor(() => expect(mocks.saveDraft.mock.calls.at(-1)[1].exercises).toHaveLength(0));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(mocks.saveDraft.mock.calls.at(-1)[1].exercises).toHaveLength(1));
  });
});

describe('compact session layout', () => {
  function twoExercises() {
    const workout = fixture();
    workout.exercises.push({ ...structuredClone(workout.exercises[0]), id: crypto.randomUUID(), exerciseId: exercises[1].id, snapshot: exercises[1],
      sets: [{ id: crypto.randomUUID(), weight: null, reps: null, rir: null, warmup: false, completed: false }] });
    mocks.draft.mockResolvedValue({ workout });
    return workout;
  }

  it('opens only the exercise being logged and shows the others as one-line summaries', async () => {
    twoExercises();
    render(<StartWorkout/>);
    await screen.findByLabelText('Weight in kg');
    // The first exercise is fully logged, so the dock targets the second, which is the open one.
    expect(screen.getByRole('heading', { name: exercises[1].name })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: exercises[0].name })).toBeNull();
    const summary = screen.getByRole('button', { name: name => name.startsWith(exercises[0].name) });
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(summary.textContent).toContain('40 × 10');
    expect(summary.textContent).toContain('1 of 1 sets logged');
  });

  it('moves the dock to an exercise when its summary is tapped', async () => {
    const workout = twoExercises();
    workout.exercises[0].sets[0] = { ...workout.exercises[0].sets[0], weight: null, reps: null, completed: false };
    render(<StartWorkout/>);
    await screen.findByLabelText('Weight in kg');
    const dock = screen.getByRole('region', { name: 'Set logging' });
    expect(within(dock).getByText(exercises[0].name)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: name => name.startsWith(exercises[1].name) }));
    expect(screen.getByRole('heading', { name: exercises[1].name })).toBeTruthy();
    expect(within(dock).getByText(exercises[1].name)).toBeTruthy();
    expect(mocks.saveDraft).not.toHaveBeenCalled();
  });
});
