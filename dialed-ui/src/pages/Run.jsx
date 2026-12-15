import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { runSchema } from '@dialed/shared';
import { TransitionLink as Link } from '../components/TransitionLink';
import { useTransitionNavigate as useNavigate } from '../lib/transitions';
import { useTraining } from '../lib/Training';
import { decodePolyline, routePath } from '../lib/route';
import { formatDuration, formatKm, formatLapDistance, fromLocalInput, lapPace, newRun, parseDuration, parseKm, runPace, runTypeLabels, runTypeOptions, stravaActivityUrl, toLocalInput } from '../lib/runs';

const dateTime = iso => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function RouteMap({ polyline, label }) {
  const path = useMemo(() => routePath(decodePolyline(polyline)), [polyline]);
  if (!path) return null;
  return <figure className="panel route-map">
    <svg viewBox={`0 0 ${path.width} ${path.height}`} role="img" aria-label={label}>
      <path d={path.d} className="route-line"/>
      <circle cx={path.start[0]} cy={path.start[1]} r="5" className="route-start"/>
      <circle cx={path.end[0]} cy={path.end[1]} r="5" className="route-end"/>
    </svg>
    <figcaption className="muted small-text"><span className="route-key start" aria-hidden="true"/>Start <span className="route-key end" aria-hidden="true"/>Finish</figcaption>
  </figure>;
}

// Strava's laps in order. An Apple Watch interval workout gives one lap per work
// and recovery interval; a run with a single lap has nothing to break down.
export function Laps({ run }) {
  if (!run.laps || run.laps.length < 2) return null;
  const heartRate = run.laps.some(lap => lap.avgHeartRate);
  return <section className="panel section-gap" aria-labelledby="run-laps-heading">
    <h2 id="run-laps-heading">Intervals</h2>
    <p className="muted small-text">{run.laps.length} laps from Strava. Pace is over each lap’s full time, rests included.</p>
    <div className="set-table-scroll" role="region" aria-label={`Laps of ${run.name}`} tabIndex={0}>
      <table className="set-table lap-table">
        <caption className="sr-only">Laps of {run.name}, in order</caption>
        <thead><tr><th scope="col">Lap</th><th scope="col">Distance</th><th scope="col">Time</th><th scope="col">Pace</th>{heartRate && <th scope="col">Avg HR</th>}</tr></thead>
        <tbody>{run.laps.map((lap, index) => <tr key={index}>
          <th scope="row">{index + 1}</th><td>{formatLapDistance(lap.distanceM)}</td><td>{formatDuration(lap.elapsedTimeS)}</td><td>{lapPace(lap)}</td>
          {heartRate && <td>{lap.avgHeartRate ? `${lap.avgHeartRate} bpm` : '—'}</td>}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function Choice({ label, options, value, onChange, className = 'choice-chip' }) {
  return <div className="choice-group" role="group" aria-label={label}>
    {options.map(option => <button type="button" key={option.value} className={className} aria-pressed={value === option.value}
      onClick={() => onChange(value === option.value ? null : option.value)}>{option.label}</button>)}
  </div>;
}
const effortOptions = Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: String(i + 1) }));

// One form for both cases: a new or manual run edits everything; an imported
// Strava run edits only Dialed's own fields, since Strava owns what it recorded.
export function RunForm({ run, onSaved }) {
  const { api, online, storeRun, refresh } = useTraining();
  const manual = run.source === 'manual';
  const fresh = run.version === 0;
  const [fields, setFields] = useState(() => ({
    name: run.name, startedAt: toLocalInput(run.startedAt), distance: fresh ? '' : String(run.distanceM / 1000),
    duration: fresh ? '' : formatDuration(run.movingTimeS), indoor: run.indoor,
    runType: run.runType, rpe: run.rpe, notes: run.notes ?? '',
  }));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key, value) => setFields(current => ({ ...current, [key]: value }));

  async function save(event) {
    event.preventDefault();
    setMessage('');
    const problems = {};
    const doc = { ...run, runType: fields.runType, rpe: fields.rpe, notes: fields.notes.trim() || null };
    if (manual) {
      const distanceM = parseKm(fields.distance); const movingTimeS = parseDuration(fields.duration); const startedAt = fromLocalInput(fields.startedAt);
      if (!fields.name.trim()) problems.name = 'Give the run a name.';
      if (!startedAt) problems.startedAt = 'Enter when the run started.';
      if (distanceM === null) problems.distance = 'Enter the distance in km, for example 5.2.';
      if (movingTimeS === null) problems.duration = 'Enter the time as h:mm:ss or mm:ss, for example 27:45.';
      Object.assign(doc, { name: fields.name.trim(), startedAt, distanceM, movingTimeS, indoor: fields.indoor });
    }
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const parsed = runSchema.safeParse(doc);
    if (!parsed.success) { setMessage(parsed.error.issues.map(issue => issue.message).join('; ')); return; }
    setBusy(true);
    try {
      const saved = runSchema.parse(await api.saveRun(parsed.data));
      await storeRun(saved);
      setMessage('Run saved.');
      onSaved?.(saved);
    } catch (err) {
      if (err.status === 409) { setMessage('This run changed on another device or was updated from Strava. Your changes are still here: save again to apply them to the latest version.'); void refresh(); }
      else setMessage(err.message);
    } finally { setBusy(false); }
  }

  const fieldError = key => errors[key] ? { 'aria-invalid': true, 'aria-describedby': `run-${key}-error` } : {};
  return <form className="panel stack run-form" onSubmit={save} noValidate>
    <h2>{fresh ? 'Run details' : manual ? 'Edit run' : 'How it went'}</h2>
    {manual && <>
      <label>Name<input value={fields.name} maxLength={120} autoComplete="off" onChange={event => set('name', event.target.value)} {...fieldError('name')}/></label>
      {errors.name && <p className="field-error" id="run-name-error">{errors.name}</p>}
      <label>Started<input type="datetime-local" value={fields.startedAt} onChange={event => set('startedAt', event.target.value)} {...fieldError('startedAt')}/></label>
      {errors.startedAt && <p className="field-error" id="run-startedAt-error">{errors.startedAt}</p>}
      <div className="run-form-pair">
        <label>Distance (km)<input inputMode="decimal" placeholder="5.0" value={fields.distance} onChange={event => set('distance', event.target.value)} {...fieldError('distance')}/></label>
        <label>Time<input inputMode="numeric" placeholder="27:45" value={fields.duration} onChange={event => set('duration', event.target.value)} {...fieldError('duration')}/></label>
      </div>
      {errors.distance && <p className="field-error" id="run-distance-error">{errors.distance}</p>}
      {errors.duration && <p className="field-error" id="run-duration-error">{errors.duration}</p>}
      {parseKm(fields.distance) && parseDuration(fields.duration) && <p className="muted small-text" role="status">Pace {runPace({ distanceM: parseKm(fields.distance), movingTimeS: parseDuration(fields.duration) })}</p>}
      <label className="check-row"><input type="checkbox" checked={fields.indoor} onChange={event => set('indoor', event.target.checked)}/> Treadmill or indoor run</label>
    </>}
    <div><p className="tools-label">Type</p><Choice label="Run type" options={runTypeOptions} value={fields.runType} onChange={value => set('runType', value)}/></div>
    <div><p className="tools-label">Effort (RPE)</p><Choice label="Effort from 1, very easy, to 10, maximal" options={effortOptions} value={fields.rpe} onChange={value => set('rpe', value)} className="rir-chip"/>
      <p className="muted small-text">1 is very easy, 10 is an all-out effort.</p></div>
    <label>Notes<textarea rows={3} maxLength={1000} value={fields.notes} onChange={event => set('notes', event.target.value)} placeholder="Route, weather, how your legs felt…"/></label>
    {!online && <p className="muted small-text" role="status">Connect to the internet to save runs.</p>}
    <button className="button primary" disabled={busy || !online}>{busy ? 'Saving…' : fresh ? 'Add run' : 'Save'}</button>
    {message && <p className={`notice${message === 'Run saved.' ? '' : ' error'}`} role="status">{message}</p>}
  </form>;
}

function DeleteRun({ run }) {
  const { api, online, storeRun } = useTraining();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    setError('');
    try { await api.deleteRun(run); await storeRun(run, true); navigate('/workout', { replace: true }); }
    catch (err) { setError(err.message); }
  }
  if (!confirming) return <button type="button" className="text-button danger-text" disabled={!online} onClick={() => setConfirming(true)}>Delete run</button>;
  return <div className="notice"><p>Delete “{run.name}”? This can’t be undone.</p>{error && <p role="alert">{error}</p>}
    <div className="row wrap"><button type="button" className="button" onClick={remove}>Delete run</button><button type="button" className="text-button" onClick={() => setConfirming(false)}>Keep run</button></div></div>;
}

export default function Run() {
  const { id } = useParams();
  const { runs, ready } = useTraining();
  const navigate = useNavigate();
  const [draft] = useState(() => newRun());
  if (!id) {
    return <><Link className="text-button" to="/workout">← Back to history</Link>
      <div className="page-heading"><div className="eyebrow">LOG A RUN</div><h1>Add a run</h1><p>For runs that aren’t in Strava. Apple Watch runs import automatically once Strava is connected in Settings.</p></div>
      <RunForm run={draft} onSaved={saved => navigate(`/run/${saved.id}`, { replace: true })}/></>;
  }
  const run = runs.find(item => item.id === id);
  if (!run) return <div className="notice" role="status"><p>{ready ? 'This run isn’t on this device yet. Sync your account, then try again.' : 'Loading your run…'}</p>{ready && <Link className="text-button" to="/workout">Back to history →</Link>}</div>;
  const stats = [
    run.distanceM > 0 && ['Distance', `${formatKm(run.distanceM)} km`],
    ['Moving time', formatDuration(run.movingTimeS)],
    run.distanceM > 0 && ['Pace', runPace(run)],
    run.elapsedTimeS && run.elapsedTimeS !== run.movingTimeS && ['Elapsed', formatDuration(run.elapsedTimeS)],
    run.elevationGainM != null && ['Elevation', `${Math.round(run.elevationGainM)} m`],
    run.avgHeartRate && ['Avg heart rate', `${run.avgHeartRate} bpm`],
    run.maxHeartRate && ['Max heart rate', `${run.maxHeartRate} bpm`],
  ].filter(Boolean);
  return <>
    <Link className="text-button" to="/workout">← Back to history</Link>
    <div className="page-heading"><div className="eyebrow">{run.source === 'strava' ? 'RUN · FROM STRAVA' : 'RUN · ADDED IN DIALED'}</div><h1>{run.name}</h1>
      <p><time dateTime={run.startedAt}>{dateTime(run.startedAt)}</time></p>
      <div className="exercise-meta">{run.runType && <span className="meta-chip">{runTypeLabels[run.runType]}</span>}{run.rpe && <span className="meta-chip">Effort {run.rpe}/10</span>}{run.indoor && <span className="meta-chip">Indoor</span>}</div>
    </div>
    <dl className="run-stats">{stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {run.routePolyline && <RouteMap polyline={run.routePolyline} label={`Route shape of ${run.name}`}/>}
    <Laps run={run}/>
    {run.source === 'strava' && <p className="strava-attribution"><a href={stravaActivityUrl(run.stravaActivityId)} target="_blank" rel="noopener noreferrer" className="strava-link">View on Strava</a><span className="muted small-text">Powered by Strava</span></p>}
    <div className="section-gap"><RunForm key={run.id} run={run}/></div>
    {run.source === 'manual' && <div className="section-gap"><DeleteRun run={run}/></div>}
    {run.source === 'strava' && <p className="muted small-text section-gap">Distance, time, heart rate, laps and the name come from Strava and update when they change there within a week of the run. Delete or edit those on Strava.</p>}
  </>;
}
