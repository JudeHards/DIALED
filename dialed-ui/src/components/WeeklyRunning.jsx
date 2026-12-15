import { weeklyRunSummary } from '@dialed/shared';
import { TransitionLink as Link } from './TransitionLink';
import { formatDuration, formatKm, runSummary } from '../lib/runs';

// This week's running next to the lifting summary: same Monday–Sunday week.
export default function WeeklyRunning({ runs, timezone, strava }) {
  const week = weeklyRunSummary(runs, timezone);
  const latest = runs[0];
  const connect = strava?.configured && !strava.connected;
  return <section className="section-gap" aria-labelledby="weekly-running-heading">
    <div className="section-title"><div><div className="eyebrow">THIS WEEK</div><h2 id="weekly-running-heading">Running</h2></div><Link className="text-button" to="/run/new">+ Add run</Link></div>
    <div className="stats run-week"><div><strong>{formatKm(week.distanceM)}</strong><span>km this week</span></div><div><strong>{week.count}</strong><span>{week.count === 1 ? 'run' : 'runs'}</span></div><div><strong>{formatDuration(week.movingTimeS)}</strong><span>moving time</span></div></div>
    {latest && <Link className="panel history-card run-card section-gap" to={`/run/${latest.id}`}><div><div className="eyebrow">LATEST RUN · <time dateTime={latest.startedAt}>{new Date(latest.startedAt).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</time></div><h3>{latest.name}</h3><p className="muted">{runSummary(latest)}</p></div><span aria-hidden="true">↗</span></Link>}
    {connect && <div className="notice section-gap"><p>Run with your Apple Watch? Connect Strava and your Watch runs will appear here automatically.</p><Link className="text-button" to="/settings">Connect Strava →</Link></div>}
    {strava?.needsReconnect && <div className="notice error section-gap" role="status"><p>Strava needs reconnecting before new runs can import.</p><Link className="text-button" to="/settings">Reconnect in Settings →</Link></div>}
  </section>;
}
