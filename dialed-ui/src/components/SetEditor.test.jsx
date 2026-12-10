// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import SetRow, { PrescriptionEditor } from './SetEditor';
import SetLogger from './SetLogger';

afterEach(cleanup);
const base = { id: 'set', weight: 0, reps: 12, rir: null, warmup: false, completed: false };

describe('prescription editor', () => {
  it('identifies invalid prescription bounds before save', () => {
    render(<PrescriptionEditor value={{ workingSets: 3, repMin: 12, repMax: 8, incrementKg: 2.5 }} onChange={() => {}}/>);
    expect(screen.getByLabelText('Max reps').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('status').textContent).toContain('Minimum reps');
  });
});

const empty = { ...base, weight: null, reps: null };
const exerciseWith = sets => ({ id: 'ex', snapshot: { name: 'Bench press' }, prescription: { workingSets: sets.length, repMin: 8, repMax: 12, incrementKg: 2.5 }, sets });

function Dock({ initial, suggestion = null, onLog = () => {}, onDelete = () => {}, save = () => {} }) {
  const [set, setSet] = useState(initial);
  const exercise = exerciseWith([set]);
  return <SetLogger target={{ exercise, set, index: 0 }} suggestion={suggestion} onChange={value => { setSet(value); save(value); }} onLog={onLog} onDelete={onDelete} onDone={() => {}}/>;
}

describe('logging dock', () => {
  it('logs last session\'s values in one tap without committing anything beforehand', () => {
    const onLog = vi.fn(); const save = vi.fn();
    render(<Dock initial={empty} suggestion={{ weight: 42.5, reps: 8, source: 'last' }} onLog={onLog} save={save}/>);
    expect(screen.getByText(/Last time 42.5 kg × 8/)).toBeTruthy();
    expect(screen.getByLabelText('Weight in kg').placeholder).toBe('42.5');
    expect(screen.getByLabelText('Weight in kg').className).toBe('previous-value');
    fireEvent.blur(screen.getByLabelText('Reps'));
    expect(save).not.toHaveBeenCalled();
    expect(onLog).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Log set/ }));
    expect(onLog).toHaveBeenCalledWith({ ...empty, weight: 42.5, reps: 8, completed: true });
  });

  it('steps weight by the exercise increment from the suggestion and reps by one', () => {
    const onLog = vi.fn(); const save = vi.fn();
    render(<Dock initial={empty} suggestion={{ weight: 40, reps: 8, source: 'last' }} onLog={onLog} save={save}/>);
    fireEvent.click(screen.getByRole('button', { name: 'Increase weight by 2.5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease reps by 1' }));
    expect(save.mock.calls.at(-1)[0]).toMatchObject({ weight: 42.5, reps: 7, completed: false });
    fireEvent.click(screen.getByRole('button', { name: '2 reps in reserve' }));
    fireEvent.click(screen.getByRole('button', { name: /^Log set/ }));
    expect(onLog).toHaveBeenCalledWith(expect.objectContaining({ weight: 42.5, reps: 7, rir: 2, completed: true }));
  });

  it('clamps at zero so bodyweight sets stay valid', () => {
    const save = vi.fn();
    render(<Dock initial={{ ...empty, weight: 0, reps: 10 }} save={save}/>);
    expect(screen.getByRole('button', { name: 'Decrease weight by 2.5' }).disabled).toBe(true);
  });

  it('explains what is missing instead of logging an incomplete set', () => {
    const onLog = vi.fn();
    render(<Dock initial={{ ...empty, weight: 20 }} onLog={onLog}/>);
    fireEvent.click(screen.getByRole('button', { name: /^Log set/ }));
    expect(onLog).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('reps');
    expect(document.activeElement).toBe(screen.getByLabelText('Reps'));
  });

  it('keeps a logged set logged while editing it, and unlogs it if values become invalid', () => {
    const save = vi.fn();
    render(<Dock initial={{ ...base, weight: 50, reps: 5, completed: true }} save={save}/>);
    expect(screen.getByRole('button', { name: 'Done editing' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Increase reps by 1' }));
    expect(save.mock.calls.at(-1)[0]).toMatchObject({ reps: 6, completed: true });
    fireEvent.change(screen.getByLabelText('Reps'), { target: { value: '' } });
    expect(save.mock.calls.at(-1)[0]).toMatchObject({ reps: null, completed: false });
  });
});

describe('set rows', () => {
  it('shows faint suggestions on open sets and selects on tap', () => {
    const onSelect = vi.fn();
    render(<ol><SetRow set={empty} index={0} suggestion={{ weight: 42.5, reps: 8 }} onSelect={onSelect} onDelete={() => {}}/></ol>);
    const row = screen.getByRole('button', { name: /Set 1: 42.5 kg × 8 reps. Not logged/ });
    expect(row.querySelectorAll('.previous-value')).toHaveLength(2);
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalled();
  });

  it('deletes on a long left swipe but not on a short one or a vertical scroll', () => {
    vi.useFakeTimers();
    const onDelete = vi.fn(); const onSelect = vi.fn();
    render(<ol><SetRow set={{ ...base, completed: true }} index={0} onSelect={onSelect} onDelete={onDelete}/></ol>);
    const row = screen.getByRole('button', { name: /Logged/ });
    Object.defineProperty(row, 'offsetWidth', { value: 300 });
    const swipe = (dx, dy, ms = 400) => {
      fireEvent.pointerDown(row, { pointerId: 1, clientX: 250, clientY: 10 });
      vi.advanceTimersByTime(ms / 2);
      fireEvent.pointerMove(row, { pointerId: 1, clientX: 250 + dx, clientY: 10 + dy });
      vi.advanceTimersByTime(ms / 2);
      fireEvent.pointerUp(row, { pointerId: 1, clientX: 250 + dx, clientY: 10 + dy });
      fireEvent.click(row);
    };
    swipe(0, 120);
    swipe(-60, 0);
    vi.advanceTimersByTime(500);
    expect(onDelete).not.toHaveBeenCalled();
    swipe(-70, 0, 60); // a quick flick deletes even when short
    vi.advanceTimersByTime(500);
    expect(onDelete).toHaveBeenCalledTimes(1);
    swipe(-200, 4);
    vi.advanceTimersByTime(500);
    expect(onDelete).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenCalledTimes(1); // only the vertical drag counts as a tap
    vi.useRealTimers();
  });
});
