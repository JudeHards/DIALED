import { useEffect, useId, useRef, useState } from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { hasSetValues, isSetComplete } from '../lib/models';
import { haptic } from '../lib/haptics';

const round = value => Math.round(value * 100) / 100;
const RIR_CHOICES = [0, 1, 2, 3, 4, 5];

// Large −/+ buttons for one-thumb adjustment. The value itself stays a real input,
// so typing an unusual number is still one tap away.
export function Stepper({ label, unit, unitText = unit, value, hint, step, min, max, integer = false, onChange, inputRef }) {
  const id = useId();
  const base = value ?? hint;
  function bump(direction) {
    const start = base ?? (direction > 0 ? 0 : min);
    const next = Math.min(max, Math.max(min, round(start + direction * step)));
    if (next === value) return;
    haptic('selection');
    onChange(next);
  }
  return <div className="stepper">
    <label htmlFor={id} className="sr-only">{unit === label.toLowerCase() ? label : `${label} in ${unit}`}</label>
    <div className="stepper-controls">
      <button type="button" className="stepper-button" aria-label={`Decrease ${label.toLowerCase()} by ${step}`} disabled={base != null && base <= min} onClick={() => bump(-1)}><Minus size={22} strokeWidth={2.4} aria-hidden="true"/></button>
      <input id={id} ref={inputRef} type="number" min={min} max={max} step={integer ? 1 : 'any'} inputMode={integer ? 'numeric' : 'decimal'} enterKeyHint="done"
        className={value == null && hint != null ? 'previous-value' : undefined} placeholder={hint != null ? String(hint) : '—'}
        value={value ?? ''} onChange={event => onChange(event.target.value === '' ? null : Number(event.target.value))}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
      <span className="stepper-unit" aria-hidden="true">{unitText}</span>
      <button type="button" className="stepper-button" aria-label={`Increase ${label.toLowerCase()} by ${step}`} disabled={base != null && base >= max} onClick={() => bump(1)}><Plus size={22} strokeWidth={2.4} aria-hidden="true"/></button>
    </div>
  </div>;
}

// The logging dock: everything needed to log a set sits in the bottom third of the
// screen, where a thumb reaches without shifting grip. A set only counts as logged
// when "Log set" is pressed; nothing is committed by leaving a field.
export default function SetLogger({ target, suggestion, onChange, onLog, onDelete, onDone, finish }) {
  const [problem, setProblem] = useState('');
  const weightRef = useRef(null);
  const repsRef = useRef(null);
  const statusId = useId();
  useEffect(() => { setProblem(''); }, [target?.set.id]);

  if (!target) return <div className="set-logger" role="region" aria-label="Set logging">{finish}</div>;
  const { exercise, set } = target;
  const logged = isSetComplete(set);
  const step = exercise.prescription.incrementKg > 0 ? exercise.prescription.incrementKg : 2.5;
  const working = exercise.sets.filter(item => !item.warmup);
  const position = set.warmup ? 'Warm-up set' : `Set ${working.indexOf(set) + 1} of ${working.length}`;
  const resolved = { ...set, weight: set.weight ?? suggestion?.weight ?? null, reps: set.reps ?? suggestion?.reps ?? null };

  function edit(key, value) {
    setProblem('');
    const next = { ...set, [key]: value };
    // A logged set stays logged while it holds valid values; an open set is never logged by editing.
    onChange({ ...next, completed: logged && hasSetValues(next) });
  }
  function log() {
    if (!hasSetValues(resolved)) {
      haptic('warning');
      const missing = !(Number.isFinite(resolved.weight) && resolved.weight >= 0 && resolved.weight <= 2000) ? 'weight' : 'reps';
      setProblem(missing === 'weight' ? 'Add a weight from 0–2,000 kg (0 for bodyweight).' : 'Add 1–1,000 whole reps.');
      (missing === 'weight' ? weightRef : repsRef).current?.focus();
      return;
    }
    haptic('success');
    onLog({ ...resolved, completed: true });
  }

  return <div className="set-logger" role="region" aria-label="Set logging">
    <div className="set-logger-head">
      <div className="set-logger-title"><strong>{exercise.snapshot.name}</strong><span className="set-logger-meta">{position}{suggestion && !logged ? ` · ${suggestion.source === 'last' ? 'Last time' : 'Previous set'} ${suggestion.weight} kg × ${suggestion.reps}` : ''}</span></div>
      <label className="chip-toggle"><input type="checkbox" checked={set.warmup} onChange={event => { haptic('selection'); onChange({ ...set, warmup: event.target.checked }); }}/>Warm-up</label>
      <button type="button" className="dock-delete" aria-label={`Delete ${position.toLowerCase()} of ${exercise.snapshot.name}`} onClick={() => { haptic('warning'); onDelete(); }}><Trash2 size={18} aria-hidden="true"/></button>
    </div>
    <div className="stepper-pair">
      <Stepper label="Weight" unit="kg" unitText={{ dumbbell: 'kg each', bodyweight: 'added kg' }[exercise.snapshot.equipment] ?? 'kg'} value={set.weight} hint={suggestion?.weight} step={step} min={0} max={2000} inputRef={weightRef} onChange={value => edit('weight', value)}/>
      <Stepper label="Reps" unit="reps" value={set.reps} hint={suggestion?.reps} step={1} min={1} max={1000} integer inputRef={repsRef} onChange={value => edit('reps', value)}/>
    </div>
    <div className="rir-picker" role="group" aria-label="Reps in reserve (optional)">
      <span aria-hidden="true">RIR</span>
      {RIR_CHOICES.map(value => <button type="button" key={value} className="rir-chip" aria-pressed={set.rir === value} aria-label={`${value} reps in reserve`} onClick={() => { haptic('selection'); edit('rir', set.rir === value ? null : value); }}>{value}</button>)}
      {set.rir > 5 && <button type="button" className="rir-chip" aria-pressed="true" onClick={() => edit('rir', null)}>{set.rir}</button>}
    </div>
    {problem && <p className="field-error" id={statusId} role="alert">{problem}</p>}
    <div className="set-logger-actions">
      {logged
        ? <button type="button" className="button primary log-button" onClick={() => { haptic('selection'); onDone(); }}>Done editing</button>
        : <button type="button" className="button primary log-button" aria-describedby={problem ? statusId : undefined} onClick={log}>Log set{resolved.weight != null && resolved.reps != null ? <span className="log-summary">{` · ${round(resolved.weight)} kg × ${resolved.reps}`}</span> : null}</button>}
    </div>
  </div>;
}
