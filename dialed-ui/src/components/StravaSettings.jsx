import { useEffect, useRef, useState } from 'react';
import { useTraining } from '../lib/Training';
import { markStravaConnecting } from '../lib/stravaConnect';

const authorizeTtlMs = 8 * 60 * 1000;
const since = iso => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// Apple Watch → Strava → Dialed. Strava receives Watch runs through its Watch app
// or its Apple Health connection; Dialed imports them each time it syncs.
export default function StravaSettings() {
  const { api, userId, online, strava, runs = [], refresh, storeStrava } = useTraining();
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  const authorize = useRef(null);
  const imported = runs.filter(run => run.source === 'strava').length;
  const needsLink = online && strava?.configured && (!strava.connected || strava.needsReconnect);

  // Strava's page is opened straight from the tap: Safari blocks pop-ups opened
  // after an await. So fetch the signed link ahead of time.
  useEffect(() => {
    if (!needsLink) return undefined;
    let cancelled = false;
    const load = () => api.stravaAuthorize().then(({ url }) => { if (!cancelled) authorize.current = { url, at: Date.now() }; }).catch(() => {});
    void load();
    const timer = setInterval(load, authorizeTtlMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, needsLink]);

  // Back from the callback page: finish the connection now.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('strava');
    if (!outcome) return;
    window.history.replaceState(null, '', window.location.pathname);
    if (outcome === 'connected') { setMessage('Finishing your Strava connection…'); void refresh().then(() => setMessage('')); }
    else setMessage('Strava wasn’t connected. You can try again below.');
  }, [refresh]);

  async function connect() {
    setMessage('');
    markStravaConnecting(userId);
    const prepared = authorize.current;
    if (prepared && Date.now() - prepared.at < authorizeTtlMs) {
      const opened = window.open(prepared.url, '_blank');
      if (opened) { opened.opener = null; setMessage('Approve Dialed on Strava, then come back here. Your runs will start importing.'); return; }
      window.location.assign(prepared.url); return;
    }
    setBusy('connect');
    try { window.location.assign((await api.stravaAuthorize()).url); }
    catch (err) { setMessage(err.message); setBusy(''); }
  }
  async function syncNow() {
    setBusy('sync'); setMessage('');
    try {
      const status = await api.syncStrava(true);
      await storeStrava(status);
      await refresh();
      setMessage(status.error ?? (status.imported ? `${status.imported} ${status.imported === 1 ? 'run' : 'runs'} updated from Strava.` : 'Your runs are up to date.'));
    } catch (err) { setMessage(err.message); } finally { setBusy(''); }
  }
  async function disconnect() {
    setBusy('disconnect'); setMessage('');
    try {
      const { removedRuns } = await api.disconnectStrava();
      await storeStrava({ ...strava, connected: false, athleteName: null, needsReconnect: false, historyComplete: false, lastSyncedAt: null });
      setConfirming(false);
      await refresh();
      setMessage(`Strava disconnected. ${removedRuns} imported ${removedRuns === 1 ? 'run was' : 'runs were'} removed from Dialed; they’re still on Strava.`);
    } catch (err) { setMessage(err.message); } finally { setBusy(''); }
  }

  let body;
  if (!strava) body = <p className="muted">{online ? 'Checking your Strava connection…' : 'Connect to the internet to set up Strava.'}</p>;
  else if (!strava.configured) body = <p className="muted">Strava isn’t set up on the Dialed server yet. Add the Strava API keys to the server to turn this on (see the README).</p>;
  else if (!strava.connected) body = <>
    <p>Record runs on your Apple Watch with the Workout app or Strava’s Watch app. Once they reach Strava, Dialed imports them with distance, pace, heart rate and route.</p>
    <p className="muted small-text">Using the Workout app? In the Strava iPhone app, turn on its Apple Health connection so Watch runs upload automatically.</p>
    <button type="button" className="button strava-button" disabled={!online || busy === 'connect'} onClick={connect}>{busy === 'connect' ? 'Opening Strava…' : 'Connect with Strava'}</button>
  </>;
  else body = <>
    <p role="status"><strong>Connected{strava.athleteName ? ` as ${strava.athleteName}` : ''}.</strong> {strava.lastSyncedAt ? `Last synced ${since(strava.lastSyncedAt)}.` : 'First sync pending.'} {imported} {imported === 1 ? 'run' : 'runs'} imported{strava.historyComplete ? '.' : ', and older history is still importing.'}</p>
    {strava.needsReconnect && <div className="notice error"><p>Strava access has expired or was revoked, so new runs can’t import. Reconnect to continue; runs already imported stay.</p>
      <button type="button" className="button strava-button" disabled={!online} onClick={connect}>Reconnect Strava</button></div>}
    {strava.error && <p className="notice" role="status">{strava.error}</p>}
    <p className="muted small-text">Dialed checks Strava each time it opens or comes back to the foreground, at most every two minutes. Edits and deletions you make on Strava within a week of a run are picked up too.</p>
    <div className="row wrap"><button type="button" className="button" disabled={!online || Boolean(busy) || strava.needsReconnect} onClick={syncNow}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
      {!confirming && <button type="button" className="text-button danger-text" disabled={!online || Boolean(busy)} onClick={() => setConfirming(true)}>Disconnect Strava</button>}</div>
    {confirming && <div className="notice"><p>Disconnect Strava? Dialed will remove the {imported} {imported === 1 ? 'run' : 'runs'} it imported from Strava, as Strava’s terms require. They stay on Strava, and runs you added by hand stay in Dialed.</p>
      <div className="row wrap"><button type="button" className="button" disabled={Boolean(busy)} onClick={disconnect}>{busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect and remove imported runs'}</button><button type="button" className="text-button" onClick={() => setConfirming(false)}>Keep connected</button></div></div>}
  </>;
  return <section className="panel stack section-gap" aria-labelledby="strava-settings-heading">
    <h2 id="strava-settings-heading">Running · Apple Watch via Strava</h2>
    {body}
    {message && <p className="notice" role="status">{message}</p>}
    <p className="muted small-text strava-powered">Powered by Strava</p>
  </section>;
}
