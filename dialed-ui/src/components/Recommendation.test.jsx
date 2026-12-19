// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { exercises } from '@dialed/shared';
import { newWorkout, sessionExercise } from '../lib/models';

const mocks = vi.hoisted(() => ({ training: {} }));
vi.mock('../lib/Training', () => ({ useTraining: () => mocks.training }));
import Recommendation from './Recommendation';

afterEach(cleanup);

describe('collapsible recommendations', () => {
  it('starts collapsed and keeps its suggestion and apply action available when expanded', () => {
    const exercise = sessionExercise(exercises[0]);
    const workout = { ...newWorkout(null, []), exercises: [exercise] };
    const previous = { ...workout, id: crypto.randomUUID(), status: 'completed', completedAt: '2026-10-12T10:00:00.000Z', exercises: [{ ...exercise, sets: exercise.sets.map(set => ({ ...set, weight: 40, reps: 10, completed: true })) }] };
    mocks.training = { rows: [{ state: 'synced', workout: previous }], online: false, api: {} };
    const onApply = vi.fn();
    const { container } = render(<Recommendation workout={workout} exercise={exercise} onApply={onApply}/>);
    // Collapsed, the suggestion is one chip; screen readers hear it as a weight suggestion.
    const summary = container.querySelector('summary');
    const disclosure = summary.closest('details');
    expect(disclosure.open).toBe(false);
    expect(summary.textContent).toMatch(/^Weight suggestion: /);
    expect(summary.textContent).toContain('40 kg');
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty weights' }));
    expect(onApply).toHaveBeenCalledWith(40);
    fireEvent.click(summary);
    expect(disclosure.open).toBe(false);
  });

  function setup(explain) {
    const exercise = sessionExercise(exercises[0]);
    const workout = { ...newWorkout(null, []), version: 1, exercises: [exercise] };
    const previous = { ...workout, id: crypto.randomUUID(), status: 'completed', completedAt: '2026-10-12T10:00:00.000Z', exercises: [{ ...exercise, sets: exercise.sets.map(set => ({ ...set, weight: 40, reps: 10, completed: true })) }] };
    mocks.training = { rows: [{ state: 'synced', workout: previous }], online: true, api: { explain } };
    render(<Recommendation workout={workout} exercise={exercise} onApply={vi.fn()}/>);
  }

  it('says when the AI could not answer and offers a retry instead of silently resetting', async () => {
    const explain = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ explanation: 'Repeat the weight to build consistency.', source: 'ai' });
    setup(explain);
    fireEvent.click(screen.getByRole('button', { name: 'Explain with AI' }));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringContaining('Couldn’t reach the AI.'));
    fireEvent.click(screen.getByRole('button', { name: 'Try AI again' }));
    expect(await screen.findByText('Repeat the weight to build consistency.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'AI explanation shown' }).disabled).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('turns the button off with a reason when AI explanations are not set up', async () => {
    setup(vi.fn(async () => ({ explanation: 'Rules text.', source: 'rules', reason: 'not_configured' })));
    fireEvent.click(screen.getByRole('button', { name: 'Explain with AI' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI explanation unavailable' }).disabled).toBe(true));
    expect(screen.getByRole('status').textContent).toContain('aren’t turned on');
  });
});
