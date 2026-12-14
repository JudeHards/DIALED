import { useId, useRef, useState } from 'react';
import { prescriptionSchema } from '@dialed/shared';
import { isSetComplete } from '../lib/models';

export function PrescriptionEditor({ value, onChange, disabled = false }) {
  const errorId = useId();
  const validation = prescriptionSchema.safeParse(value);
  return <>
    <div className="prescription-grid">{[['workingSets', 'Working sets', 1, 20, 1], ['repMin', 'Min reps', 1, 100, 1], ['repMax', 'Max reps', 1, 100, 1], ['incrementKg', 'Increase (kg)', 0.01, 100, 0.01]].map(([key, label, min, max, step]) => <label key={key}>{label}<input type="number" required min={min} max={max} step={step} inputMode={key === 'incrementKg' ? 'decimal' : 'numeric'} enterKeyHint="next" disabled={disabled} aria-invalid={!validation.success && validation.error.issues.some(issue => issue.path.includes(key))} aria-describedby={!validation.success ? errorId : undefined} value={value[key] ?? ''} onChange={event => onChange({ ...value, [key]: event.target.value === '' ? null : Number(event.target.value) })}/></label>)}</div>
    {!validation.success && <p className="field-error" id={errorId} role="status">Use 1–20 working sets, 1–100 reps, and a weight increase from 0.01–100 kg. Minimum reps must not exceed maximum reps.</p>}
  </>;
}

const formatKg = value => value == null ? '—' : String(Math.round(value * 100) / 100);
const SWIPE_DELETE_RATIO = 0.4;
const SWIPE_DELETE_VELOCITY = 0.6; // px per ms: a quick flick deletes without dragging far

// One logged or upcoming set. Tap to edit it in the logging dock; swipe left to delete.
// Deleting is undoable, so the swipe commits immediately instead of asking to confirm.
export default function SetRow({ set, index, suggestion = null, selected = false, onSelect, onDelete }) {
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const gesture = useRef(null);
  const swiped = useRef(false);
  const done = isSetComplete(set);
  const weight = set.weight ?? suggestion?.weight ?? null;
  const reps = set.reps ?? suggestion?.reps ?? null;
  const hinted = key => !done && set[key] == null && suggestion?.[key] != null;

  function down(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    gesture.current = { x: event.clientX, y: event.clientY, t: Date.now(), axis: null, id: event.pointerId, width: event.currentTarget.offsetWidth };
    swiped.current = false;
  }
  function move(event) {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const mx = event.clientX - g.x, my = event.clientY - g.y;
    if (!g.axis && Math.hypot(mx, my) > 8) {
      g.axis = Math.abs(mx) > Math.abs(my) ? 'x' : 'y';
      if (g.axis === 'x') event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    if (g.axis === 'x') { swiped.current = true; setDx(Math.min(0, mx)); }
  }
  function up(event) {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.axis !== 'x') { setDx(0); return; }
    const mx = Math.min(0, event.clientX - g.x);
    const velocity = -mx / Math.max(1, Date.now() - g.t);
    if (-mx > g.width * SWIPE_DELETE_RATIO || (velocity > SWIPE_DELETE_VELOCITY && -mx > 40)) {
      setLeaving(true);
      setDx(-g.width);
      setTimeout(onDelete, 180);
    } else setDx(0);
  }
  function cancel() { gesture.current = null; setDx(0); }

  const status = done ? 'Logged' : selected ? 'Up next' : 'Not logged';
  const description = `${weight == null ? 'No weight' : `${formatKg(weight)} kg`} × ${reps == null ? 'no reps' : `${reps} reps`}${set.rir != null ? `, ${set.rir} reps in reserve` : ''}${set.warmup ? ', warm-up' : ''}`;
  return <li className={`set-swipe${leaving ? ' leaving' : ''}`} data-set-id={set.id}>
    <span className="set-swipe-delete" aria-hidden="true" style={{ opacity: Math.min(1, -dx / 80) }}>Delete</span>
    <button type="button" className={`set-row${done ? ' set-complete' : ''}${selected ? ' set-selected' : ''}`} style={dx ? { transform: `translateX(${dx}px)`, transition: gesture.current ? 'none' : undefined } : undefined}
      aria-pressed={selected} aria-label={`Set ${index + 1}${set.warmup ? ' (warm-up)' : ''}: ${description}. ${status}.`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
      onClick={() => { if (swiped.current) { swiped.current = false; return; } onSelect(); }}>
      <span className="set-number">{set.warmup ? 'W' : index + 1}</span>
      <span className="set-values"><span className={hinted('weight') ? 'previous-value' : undefined}>{formatKg(weight)}</span><small> kg</small> <span aria-hidden="true">×</span> <span className={hinted('reps') ? 'previous-value' : undefined}>{reps ?? '—'}</span></span>
      <span className="set-rir">{set.rir != null ? `RIR ${set.rir}` : ''}</span>
      <span className="set-status" aria-hidden="true">{done ? '✓' : selected ? '●' : ''}</span>
    </button>
  </li>;
}
