import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, CloudAlert, CloudCheck, CloudUpload, Ellipsis, LoaderCircle } from 'lucide-react';
import { TransitionLink as Link } from '../components/TransitionLink';
import { useTransitionNavigate as useNavigate } from '../lib/transitions';
import { workoutSchema } from '@dialed/shared';
import { useTraining } from '../lib/Training';
import { draft, drafts, saveDraft, syncDrafts, adoptCloudVersion, separateCopy } from '../lib/offline';
import { emptySet, hasEnteredSets, inProgress, isSetComplete, newWorkout, sessionExercise, downloadJson, previousWorkout, previousSets, setSuggestions, allSets, nextOpenSet } from '../lib/models';
import ExercisePicker, { MuscleLabels } from '../components/ExercisePicker';
import SetRow, { PrescriptionEditor } from '../components/SetEditor';
import SetLogger from '../components/SetLogger';
import UndoToast from '../components/UndoToast';
import Recommendation from '../components/Recommendation';
import ActionSheet from '../components/ActionSheet';
import { useRestTimer } from '../lib/RestTimer.jsx';

const formatKg = value => String(Math.round(value * 100) / 100);
const equipmentNote = equipment => equipment === 'dumbbell' ? 'Log kg per dumbbell.' : equipment === 'bodyweight' ? 'Log added weight; use 0 kg for bodyweight.' : 'Log the total working weight in kg.';
const saveIcons = { alert: CloudAlert, saving: LoaderCircle, synced: CloudCheck, waiting: CloudUpload };

export default function StartWorkout() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { userId, rows, catalog, api, ready, discardWorkout } = useTraining();
  const [workout, setWorkout] = useState(null);
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [discarding, setDiscarding] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  // Only one exercise is open at a time: the one being logged, unless another was tapped open.
  const [openId, setOpenId] = useState(null);
  const [toolsId, setToolsId] = useState(null);
  const [toast, setToast] = useState(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const dock = useRef(null);
  const queue = useRef(Promise.resolve());
  const current = useRef(null);
  const mounted = useRef(true);
  const creation = useRef(null);
  const editRevision = useRef(0);
  const storageFailed = useRef(false);
  const row = rows.find(r => r.id === id);
  const rest = useRestTimer();

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    if (!ready) return;
    setError('');
    setWorkout(null);
    current.current = null;
    editRevision.current = 0;
    storageFailed.current = false;
    (async () => {
      if (!id) {
        // Reuse the same creation during StrictMode's setup/cleanup/setup cycle.
        creation.current ??= (async () => {
          // Only one session runs at a time: resume it rather than starting another.
          const { current: resume } = inProgress(await drafts(userId));
          if (resume) return resume.workout;
          const value = newWorkout(null, []);
          await saveDraft(userId, value);
          return value;
        })();
        const value = await creation.current;
        if (!cancelled) navigate(`/start-workout/${value.id}`, { replace: true });
        return;
      }
      creation.current = null;
      const stored = await draft(userId, id);
      if (cancelled) return;
      if (stored && stored.state !== 'discarded') { current.current = stored.workout; setWorkout(stored.workout); }
      else setError('This workout isn’t on this device yet. Sync your account, then open it from History.');
    })().catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [id, userId, ready, navigate]);

  useEffect(() => {
    if (!current.current || current.current.id !== id || !row) return;
    const version = Math.max(row.serverVersion ?? 0, current.current.version);
    // A sync response can be older than a keystroke waiting in the local save queue.
    // After the first edit, only adopt server metadata; keep the editor's own content.
    const value = row.state === 'synced' && editRevision.current === 0 && pendingWrites === 0
      ? row.workout : { ...current.current, version };
    current.current = value;
    setWorkout(value);
  }, [id, row, pendingWrites]);

  useEffect(() => {
    const protectUnsaved = event => {
      if (pendingWrites || storageFailed.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', protectUnsaved);
    return () => window.removeEventListener('beforeunload', protectUnsaved);
  }, [pendingWrites]);

  const hasDock = Boolean(workout?.exercises.length);
  // Publish the dock's height so the page can reserve room for it, and lift the dock
  // above the iOS keyboard (fixed elements otherwise stay behind it).
  useEffect(() => {
    const element = dock.current;
    if (!element) return undefined;
    const root = document.documentElement;
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => root.style.setProperty('--dock-h', `${element.offsetHeight}px`)) : null;
    resize?.observe(element);
    const viewport = window.visualViewport;
    const lift = () => root.style.setProperty('--kb-offset', `${viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0}px`);
    viewport?.addEventListener('resize', lift);
    viewport?.addEventListener('scroll', lift);
    return () => {
      resize?.disconnect();
      viewport?.removeEventListener('resize', lift);
      viewport?.removeEventListener('scroll', lift);
      root.style.removeProperty('--dock-h');
      root.style.removeProperty('--kb-offset');
    };
  }, [hasDock]);

  function change(update) {
    if (busy) return;
    const next = typeof update === 'function' ? update(current.current) : update;
    editRevision.current += 1;
    current.current = next;
    setWorkout(next);
    setPendingWrites(count => count + 1);
    queue.current = queue.current.catch(() => {}).then(async () => {
      try {
        await saveDraft(userId, next);
        storageFailed.current = false;
        if (mounted.current) setError('');
      } catch (err) {
        storageFailed.current = true;
        if (mounted.current) setError(`Device storage failed: ${err.message}. Keep this page open and download your draft.`);
      } finally {
        if (mounted.current) setPendingWrites(count => Math.max(0, count - 1));
      }
    });
  }

  function changeExercise(exerciseId, update) {
    change(value => ({ ...value, exercises: value.exercises.map(exercise => exercise.id === exerciseId ? update(exercise) : exercise) }));
  }

  function updateSet(exerciseId, updated) {
    changeExercise(exerciseId, value => ({ ...value, sets: value.sets.map(item => item.id === updated.id ? updated : item) }));
  }

  function select(setId) {
    setSelectedId(setId);
    setOpenId(null);
    setToolsId(null);
    if (setId) requestAnimationFrame(() => document.querySelector(`[data-set-id="${setId}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }));
  }

  // Opening a collapsed exercise moves the dock to its next open set; a finished one just opens.
  function openExercise(exercise) {
    const next = exercise.sets.find(set => !isSetComplete(set));
    if (next) { select(next.id); return; }
    setOpenId(exercise.id);
    setToolsId(null);
    requestAnimationFrame(() => document.getElementById(`exercise-${exercise.id}`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }));
  }

  function logSet(exerciseId, updated) {
    const exercise = current.current.exercises.find(item => item.id === exerciseId);
    const before = exercise?.sets.find(item => item.id === updated.id);
    updateSet(exerciseId, updated);
    // Logging a set starts rest for that exercise, unless the timer is set to manual.
    if (exercise && rest.prefs.autoStart && !(before && isSetComplete(before)) && isSetComplete(updated)) rest.start({ ...exercise, workoutId: current.current.id }, { warmup: updated.warmup });
    select(nextOpenSet(current.current, updated.id)?.set.id ?? null);
  }

  function deleteSet(exerciseId, setId) {
    const exercise = current.current.exercises.find(item => item.id === exerciseId);
    const position = exercise?.sets.findIndex(item => item.id === setId) ?? -1;
    if (position < 0) return;
    const removed = exercise.sets[position];
    changeExercise(exerciseId, value => ({ ...value, sets: value.sets.filter(item => item.id !== setId) }));
    if (selectedId === setId) setSelectedId(null);
    setToast({ key: crypto.randomUUID(), message: `${removed.warmup ? 'Warm-up set' : `Set ${position + 1}`} deleted`,
      undo: () => changeExercise(exerciseId, value => ({ ...value, sets: [...value.sets.slice(0, position), removed, ...value.sets.slice(position)] })) });
  }

  function removeExercise(exerciseId) {
    const position = current.current.exercises.findIndex(item => item.id === exerciseId);
    if (position < 0) return;
    const removed = current.current.exercises[position];
    change(value => ({ ...value, exercises: value.exercises.filter(item => item.id !== exerciseId) }));
    setToast({ key: crypto.randomUUID(), message: `${removed.snapshot.name} removed`,
      undo: () => change(value => ({ ...value, exercises: [...value.exercises.slice(0, position), removed, ...value.exercises.slice(position)] })) });
  }

  function undo() {
    toast?.undo();
    setToast(null);
  }

  function addSet(exerciseId) {
    const set = emptySet();
    changeExercise(exerciseId, value => ({ ...value, sets: [...value.sets, set] }));
    select(set.id);
  }

  async function complete() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await queue.current;
      const value = workoutSchema.parse({ ...current.current, status: 'completed', completedAt: new Date().toISOString(),
        exercises: current.current.exercises.map(exercise => ({ ...exercise, sets: exercise.sets.map(set => ({ ...set, completed: isSetComplete(set) })) })) });
      // Persist the entire latest value again, including any earlier failed device save.
      await saveDraft(userId, value);
      storageFailed.current = false;
      void syncDrafts(userId, api).catch(() => {});
      navigate(`/workout/${value.id}`);
    } catch (err) {
      setError(err.issues?.map(issue => issue.message).join('; ') ?? err.message);
    } finally { setBusy(false); }
  }

  async function discard() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await queue.current;
      await discardWorkout({ id, workout: current.current });
      navigate('/', { replace: true });
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function resolve(copy) {
    setBusy(true); setError('');
    try {
      await queue.current;
      if (copy) {
        const recovered = separateCopy(current.current);
        await saveDraft(userId, recovered);
        await adoptCloudVersion(userId, id, api);
        void syncDrafts(userId, api).catch(() => {});
        navigate(`/start-workout/${recovered.id}`);
      } else {
        const cloud = await adoptCloudVersion(userId, id, api);
        editRevision.current = 0;
        storageFailed.current = false;
        current.current = cloud;
        setWorkout(cloud);
      }
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  if (!workout) return <div className="notice" role="status">{error || 'Opening your workout…'}{error && <p><Link className="text-button" to="/">Return to overview →</Link></p>}</div>;
  if (workout.status === 'completed') return <div className="panel stack"><h1>Workout complete</h1><p>Your workout is saved and ready to review.</p><Link className="button" to={`/workout/${workout.id}`}>View workout</Link></div>;

  const sets = workout.exercises.flatMap(exercise => exercise.sets).filter(set => !set.warmup);
  const completedSets = sets.filter(isSetComplete).length;
  const previous = previousWorkout(workout, rows);
  const suggestions = Object.fromEntries(workout.exercises.map((exercise, index) => [exercise.id, setSuggestions(exercise, previousSets(workout, index, previous))]));
  const target = allSets(workout).find(item => item.set.id === selectedId) ?? nextOpenSet(workout);
  const canComplete = !busy && row?.state !== 'conflict' && workout.exercises.some(exercise => exercise.sets.some(isSetComplete));
  const savedMessage = storageFailed.current ? 'Device save needs attention' : pendingWrites ? 'Saving to this device…' : row?.state === 'conflict' ? 'Saved on this device · review sync conflict' : row?.state === 'synced' ? 'Saved to your account' : 'Saved on this device · waiting to sync';
  const saveState = storageFailed.current || row?.state === 'conflict' ? 'alert' : pendingWrites ? 'saving' : row?.state === 'synced' ? 'synced' : 'waiting';
  const SaveIcon = saveIcons[saveState];
  const expandedId = openId && workout.exercises.some(exercise => exercise.id === openId) ? openId : target?.exercise.id ?? null;
  return <>
    {/* Mid-workout this bar replaces the app header, so the sets stay on screen above the dock. */}
    <div className="session-bar">
      <Link className="session-back" to="/" aria-label="Back to overview"><ChevronLeft size={24} strokeWidth={2.2} aria-hidden="true"/></Link>
      <input className="session-name" aria-label="Workout name" autoComplete="off" enterKeyHint="done" value={workout.name} maxLength={120} disabled={busy}
        onChange={event => change(value => ({ ...value, name: event.target.value }))} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
      <span className="session-count" role="progressbar" aria-label="Working sets logged" aria-valuemin={0} aria-valuemax={Math.max(sets.length, 1)} aria-valuenow={completedSets} aria-valuetext={`${completedSets} of ${sets.length} working sets logged`}><strong>{completedSets}</strong>/{sets.length}</span>
      <span className={`session-saved ${saveState}`} role="status" aria-live="polite" title={savedMessage}><SaveIcon size={18} strokeWidth={2} aria-hidden="true"/><span className="sr-only">{savedMessage}</span></span>
      <button type="button" className="session-more" aria-label="Workout options" aria-haspopup="dialog" disabled={busy || row?.state === 'conflict'} onClick={() => setDiscarding(true)}><Ellipsis size={22} aria-hidden="true"/></button>
      <div className="session-bar-track" aria-hidden="true"><div style={{ width: `${sets.length ? completedSets / sets.length * 100 : 0}%` }}/></div>
    </div>
    {(error || row?.error) && <div className="notice error" role="alert"><p>{error || row.error}</p><button className="text-button" onClick={() => downloadJson(current.current, 'dialed-draft.json')}>Download local draft</button></div>}
    {row?.state === 'conflict' && <div className="notice"><p>This workout changed on another device. Use the account version or keep this draft as a separate workout. A backup of this device’s version is available in Settings.</p><div className="row wrap"><button className="button" disabled={busy} onClick={() => resolve(false)}>Use account version</button><button className="button" disabled={busy} onClick={() => resolve(true)}>Keep as separate workout</button></div></div>}
    <fieldset className="session-fields" disabled={busy}><legend className="sr-only">Workout exercises and sets</legend>
      <div className="session-exercises">{workout.exercises.map(exercise => {
        const name = exercise.snapshot.name;
        const working = exercise.sets.filter(set => !set.warmup);
        const logged = working.filter(isSetComplete);
        const { workingSets, repMin, repMax } = exercise.prescription;
        const targetText = `${workingSets ?? '—'} × ${repMin ?? '—'}–${repMax ?? '—'} reps`;
        if (exercise.id !== expandedId) return <section className="panel exercise-card collapsed" key={exercise.id} id={`exercise-${exercise.id}`}>
          <button type="button" className="exercise-summary" aria-expanded="false" onClick={() => openExercise(exercise)}>
            <span className="exercise-summary-name">{name}</span>
            <span className="exercise-summary-detail">{logged.length ? logged.map(set => `${formatKg(set.weight)} × ${set.reps}`).join(' · ') : targetText}</span>
            <span className={`exercise-summary-count${working.length > 0 && logged.length === working.length ? ' complete' : ''}`}><span aria-hidden="true">{logged.length}/{working.length}</span><span className="sr-only">, {logged.length} of {working.length} sets logged</span></span>
          </button>
        </section>;
        const toolsOpen = toolsId === exercise.id;
        return <section className="panel exercise-card" key={exercise.id} id={`exercise-${exercise.id}`} aria-labelledby={`exercise-name-${exercise.id}`}>
          <div className="exercise-head"><h2 id={`exercise-name-${exercise.id}`}>{name}</h2>
            <button type="button" className="exercise-options" aria-label={`Options for ${name}`} aria-expanded={toolsOpen} aria-controls={`exercise-tools-${exercise.id}`} onClick={() => setToolsId(toolsOpen ? null : exercise.id)}><Ellipsis size={20} aria-hidden="true"/></button></div>
          <div className="exercise-meta"><span className="meta-chip"><span className="sr-only">Target: </span>{targetText}</span>
            <Recommendation workout={{ ...workout, version: row?.serverVersion ?? workout.version }} synced={row?.state === 'synced' && !pendingWrites} exercise={exercise} onApply={weight => changeExercise(exercise.id, value => ({ ...value, sets: value.sets.map(set => !isSetComplete(set) && !set.warmup && set.weight === null ? { ...set, weight } : set) }))}/></div>
          {toolsOpen && <div className="exercise-tools" id={`exercise-tools-${exercise.id}`}>
            <MuscleLabels exercise={exercise.snapshot}/>
            <p className="muted small-text">{equipmentNote(exercise.snapshot.equipment)}</p>
            <p className="tools-label">Targets</p>
            <PrescriptionEditor value={exercise.prescription} onChange={prescription => changeExercise(exercise.id, value => ({ ...value, prescription }))}/>
            <p className="muted small-text">Changing targets keeps your logged sets. Add or remove sets below.</p>
            <button type="button" className="text-button danger-text" aria-label={`Remove ${name}`} onClick={() => removeExercise(exercise.id)}>Remove exercise</button>
          </div>}
          <ol className="set-list" aria-label={`${name} sets`}>{exercise.sets.map((set, setIndex) => <SetRow key={set.id} set={set} index={setIndex} suggestion={suggestions[exercise.id][setIndex]} selected={target?.set.id === set.id} onSelect={() => select(set.id)} onDelete={() => deleteSet(exercise.id, set.id)}/>)}</ol>
          <button type="button" className="add-set" disabled={exercise.sets.length >= 50} onClick={() => addSet(exercise.id)}>+ Add set</button>
          {!rest.prefs.autoStart && <button type="button" className="text-button" onClick={() => rest.start({ ...exercise, workoutId: workout.id })}>Start rest timer</button>}
        </section>; })}</div>
      {!workout.exercises.length && <div className="empty"><span className="empty-symbol" aria-hidden="true">＋</span><h2>A fresh start</h2><p>Add your first exercise, or start from a saved routine.</p><Link className="text-button" to="/routines">Browse your routines →</Link></div>}
      <button className="button dashed wide session-add-exercise" disabled={workout.exercises.length >= 50} onClick={() => setPicker(true)}>+ Add exercise</button>
    </fieldset>
    <details className="session-tips"><summary>Logging tips</summary><ul>
      <li>Tap a set to edit it in the panel below. Swipe a set left to delete it.</li>
      <li>Faint numbers are from last time. Log set uses them unless you change them.</li>
      <li>RIR (reps in reserve) is optional: how many more reps you could have done.</li>
      <li>Warm-up sets are saved, but don’t count toward muscle summaries or weight suggestions.</li>
    </ul></details>
    <div className="session-finish"><span className="muted small-text">{completedSets ? `${completedSets} working set${completedSets === 1 ? '' : 's'} logged. Finish when you’re ready.` : 'Adjust weight and reps below, then press Log set.'}</span><button className="button primary wide" disabled={!canComplete} onClick={complete}>{busy ? 'Saving workout…' : 'Complete workout ✓'}</button>
      {row?.state !== 'conflict' && <button className="text-button" disabled={busy} onClick={() => setDiscarding(true)}>Discard workout</button>}</div>
    {discarding && <ActionSheet title={`Discard “${workout.name}”?`} onClose={() => setDiscarding(false)}
      message={hasEnteredSets(workout) ? 'The sets you’ve entered will be deleted. You can undo straight after.' : 'Nothing has been logged yet. Use this if you started it by mistake.'}
      actions={[{ label: 'Discard workout', destructive: true, onSelect: discard }]}/>}
    {workout.exercises.length > 0 && <div className="set-dock" ref={dock}>
      <fieldset className="set-dock-fields" disabled={busy}><legend className="sr-only">Log the current set</legend>
        <SetLogger target={target} suggestion={target ? suggestions[target.exercise.id][target.index] : null}
          onChange={updated => updateSet(target.exercise.id, updated)} onLog={updated => logSet(target.exercise.id, updated)}
          onDelete={() => deleteSet(target.exercise.id, target.set.id)} onDone={() => select(nextOpenSet(current.current, target.set.id)?.set.id ?? null)}
          finish={<div className="set-logger-finish"><p><strong>All sets logged.</strong> Add a set to an exercise, or finish up.</p><button type="button" className="button primary log-button" disabled={!canComplete} onClick={complete}>{busy ? 'Saving workout…' : 'Complete workout ✓'}</button></div>}/>
      </fieldset>
    </div>}
    <UndoToast toast={toast} onUndo={undo} onDismiss={dismissToast}/>
    {picker && <ExercisePicker catalog={catalog} limit={50 - workout.exercises.length} onClose={() => setPicker(false)} onAdd={items => change(value => ({ ...value, exercises: [...value.exercises, ...items.map(exercise => sessionExercise(exercise))] }))}/>}
  </>;
}
