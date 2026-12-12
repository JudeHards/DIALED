import { useState } from 'react';
import { useRestTimer } from '../lib/RestTimer.jsx';

const alertCopy = {
  install: 'On iPhone, alerts need Dialed on your Home Screen: in Safari tap Share, then Add to Home Screen, and open it from there.',
  unsupported: 'This browser can’t show alerts from a web app. The timer still counts down and chimes while Dialed is open.',
  denied: 'Notifications are blocked for Dialed. Turn them on in your device’s notification settings, then come back.',
  off: 'Get a notification when rest ends, even with your phone locked.',
  on: 'Alerts are on. You’ll get a notification when rest ends, even with your phone locked.',
};

export default function RestTimerSettings() {
  const { prefs, setPrefs, alerts, enableAlerts } = useRestTimer();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function turnOn() {
    setBusy(true); setMessage('');
    try { const result = await enableAlerts(); if (result !== 'on') setMessage(alertCopy[result] ?? 'Notifications weren’t allowed.'); }
    catch (err) { setMessage(err.message); } finally { setBusy(false); }
  }
  return <section className="panel stack section-gap" aria-labelledby="rest-settings-heading">
    <h2 id="rest-settings-heading">Rest timer</h2>
    <label className="check-row"><input type="checkbox" checked={prefs.autoStart} onChange={event => setPrefs(value => ({ ...value, autoStart: event.target.checked }))}/> Start automatically when I log a set</label>
    <label className="check-row"><input type="checkbox" checked={prefs.sound} onChange={event => setPrefs(value => ({ ...value, sound: event.target.checked }))}/> Chime when rest ends</label>
    <p className="muted small-text">Compound lifts rest 2:30 and isolation lifts 1:30 to start. Use −15 and +15 on the timer and Dialed remembers your rest for that exercise.</p>
    <h3>Lock-screen alerts</h3>
    <p className="muted" role="status">{alertCopy[alerts]}</p>
    {alerts === 'off' && <button type="button" className="button" disabled={busy} onClick={turnOn}>{busy ? 'Turning on…' : 'Turn on rest alerts'}</button>}
    {alerts === 'on' && <button type="button" className="text-button" onClick={() => setPrefs(value => ({ ...value, alerts: false }))}>Turn off rest alerts</button>}
    {message && <p className="notice" role="alert">{message}</p>}
  </section>;
}
