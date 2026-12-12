import { Link, useLocation } from 'react-router-dom';
import { useRestClock, useRestTimer } from '../lib/RestTimer.jsx';
import { formatClock, progress, spokenDuration } from '../lib/restTimer';

const radius = 20;
const circumference = 2 * Math.PI * radius;

export default function RestTimerBar() {
  const { timer, now, done, remaining } = useRestClock();
  const { adjust, skip } = useRestTimer();
  const { pathname } = useLocation();
  if (!timer) return null;
  const workoutPath = timer.workoutId ? `/start-workout/${timer.workoutId}` : null;
  const label = timer.warmup ? 'Warm-up rest' : timer.exerciseName || 'Rest';
  return <section className={`rest-timer${done ? ' rest-done' : ''}`} aria-label="Rest timer">
    <svg className="rest-ring" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r={radius} className="rest-ring-track"/>
      <circle cx="24" cy="24" r={radius} className="rest-ring-fill" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - progress(timer, now))}/>
    </svg>
    <div className="rest-copy">
      <span className="rest-label">{done ? 'Rest complete' : label}</span>
      {/* role=timer is not announced every second; the live region below speaks only at the start and end. */}
      <span className="rest-clock" role="timer" aria-label={done ? 'Rest complete' : `${spokenDuration(remaining)} of rest left`}>{done ? 'Go' : formatClock(remaining)}</span>
      {workoutPath && pathname !== workoutPath && <Link className="rest-link" to={workoutPath}>Back to workout</Link>}
    </div>
    <span className="sr-only" aria-live="polite">{done ? 'Rest complete. Time for your next set.' : `Rest timer started.`}</span>
    <div className="rest-actions">
      {!done && <><button type="button" className="rest-button" aria-label="Rest 15 seconds less" onClick={() => adjust(-15000)}>−15</button>
        <button type="button" className="rest-button" aria-label="Rest 15 seconds more" onClick={() => adjust(15000)}>+15</button></>}
      <button type="button" className="rest-button primary" onClick={skip}>{done ? 'Dismiss' : 'Skip'}</button>
    </div>
  </section>;
}
