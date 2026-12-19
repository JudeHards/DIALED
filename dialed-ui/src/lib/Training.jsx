import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { exercises } from '@dialed/shared';
import { apiFor } from './api';
import { cached, discardAbandoned, discardDraft, drafts, mergeRemote, restoreDraft, syncDrafts } from './offline';
import { useAuth } from './Auth';
import { clearStravaConnecting, stravaConnecting } from './stravaConnect';

const TrainingContext = createContext(null);
// Older cached catalogues lack muscle targets. Start from the bundled catalogue
// until a current catalogue has been fetched; workout snapshots stay untouched.
const catalogCacheKey = 'catalog:delt-groups:v2';
// How long a discarded workout can be brought back before the server copy is deleted.
// A little longer than the Undo toast, so a tap at the last moment still lands.
const DISCARD_UNDO_MS = 6000;
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export function TrainingProvider({ children }) {
  const { user } = useAuth(); const userId = user.id;
  const api = useMemo(() => apiFor(userId), [userId]);
  const [catalog, setCatalog] = useState(exercises); const [routines, setRoutines] = useState([]); const [rows, setRows] = useState([]);
  const [runs, setRuns] = useState([]); const [strava, setStrava] = useState(null);
  const [timezone, setTimezone] = useState(browserTimezone);
  const [error, setError] = useState(''); const [ready, setReady] = useState(false); const [online, setOnline] = useState(navigator.onLine);
  const active = useRef(false); const localRead = useRef(0); const refreshing = useRef(null);
  const readLocal = useCallback(async () => {
    const sequence = ++localRead.current;
    const [list, routineList, exerciseList, profile, runList, stravaStatus] = await Promise.all([
      drafts(userId), cached(userId, 'routines'), cached(userId, catalogCacheKey), cached(userId, 'profile'), cached(userId, 'runs'), cached(userId, 'strava'),
    ]);
    if (!active.current || sequence !== localRead.current) return;
    setRows(list);
    if (runList) setRuns(runList.runs);
    if (stravaStatus) setStrava(stravaStatus);
    if (routineList) setRoutines(routineList);
    if (exerciseList) setCatalog(exerciseList);
    if (profile) setTimezone(profile.timezone);
    setReady(true);
  }, [userId]);
  const refresh = useCallback(() => {
    if (refreshing.current) return refreshing.current;
    const run = async () => {
      // Discard abandoned empty sessions first so this refresh's sync deletes them too.
      await discardAbandoned(userId);
      await readLocal();
      if (!navigator.onLine) return;
      try {
        await syncDrafts(userId, api);
        const settled = new Set((await drafts(userId)).filter(row => row.state === 'synced').map(row => row.id));
        // Strava first, so the run list fetched below includes anything it imported.
        const stravaResult = await (stravaConnecting(userId) ? api.stravaFinish() : api.syncStrava()).then(value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }));
        if (stravaResult.status === 'fulfilled') {
          if (stravaResult.value.linked || stravaResult.value.connected) clearStravaConnecting(userId);
          await cached(userId, 'strava', stravaResult.value);
        }
        const runCache = await cached(userId, 'runs');
        const results = await Promise.allSettled([api.exercises(), api.routines(), api.workouts(), api.profile(), api.runs(runCache?.etag)]);
        const [catalogResult, routineResult, workoutResult, profileResult, runsResult] = results;
        if (runsResult.status === 'fulfilled' && !runsResult.value.unchanged) await cached(userId, 'runs', { etag: runsResult.value.etag, runs: runsResult.value.runs });
        if (catalogResult.status === 'fulfilled') await cached(userId, catalogCacheKey, catalogResult.value);
        if (routineResult.status === 'fulfilled') await cached(userId, 'routines', routineResult.value);
        if (workoutResult.status === 'fulfilled') await mergeRemote(userId, workoutResult.value, settled);
        if (profileResult.status === 'fulfilled') {
          const profile = profileResult.value ?? await api.saveProfile(browserTimezone());
          await cached(userId, 'profile', profile);
        }
        const failure = [...results, stravaResult].find(r => r.status === 'rejected');
        if (active.current) setError(failure ? failure.reason.message : '');
      } catch (err) { if (active.current) setError(err.message); }
      await readLocal();
    };
    refreshing.current = run().finally(() => { refreshing.current = null; });
    return refreshing.current;
  }, [api, userId, readLocal]);
  useEffect(() => {
    active.current = true; let timer;
    const report = err => { if (active.current) { setError(err.message); setReady(true); } };
    const changed = event => {
      if (event.detail?.userId && event.detail.userId !== userId) return;
      clearTimeout(timer);
      timer = setTimeout(() => { if (active.current) readLocal().catch(report); }, 80);
    };
    const connected = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) refresh().catch(report);
    };
    // A StrictMode remount can reuse the in-flight refresh; load local state
    // independently so an offline remount cannot stay on the loading screen.
    readLocal().catch(report);
    refresh().catch(report);
    const interval = setInterval(() => { if (navigator.onLine) syncDrafts(userId, api).catch(report); }, 10000);
    window.addEventListener('dialed:changed', changed);
    window.addEventListener('online', connected); window.addEventListener('offline', connected); window.addEventListener('focus', connected);
    // Returning from Strava's page in an iOS sheet may not fire focus.
    const visible = () => { if (document.visibilityState === 'visible') connected(); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      active.current = false; localRead.current += 1;
      clearTimeout(timer); clearInterval(interval);
      window.removeEventListener('dialed:changed', changed);
      window.removeEventListener('online', connected); window.removeEventListener('offline', connected); window.removeEventListener('focus', connected);
    };
  }, [api, userId, refresh, readLocal]);
  // Runs are saved online; keep the device copy in step so pages update at once.
  // A null etag makes the next refresh download the list again.
  const storeRun = useCallback(async (run, removed = false) => {
    const current = (await cached(userId, 'runs'))?.runs ?? [];
    const next = removed ? current.filter(item => item.id !== run.id) : [run, ...current.filter(item => item.id !== run.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    await cached(userId, 'runs', { etag: null, runs: next });
  }, [userId]);
  const storeStrava = useCallback(status => cached(userId, 'strava', status), [userId]);
  // Discard now, delete later: the workout disappears at once, and the server delete
  // waits out the Undo window. If the app closes first, the next sync finishes the job.
  const [discarded, setDiscarded] = useState(null);
  const discardTimer = useRef();
  useEffect(() => () => clearTimeout(discardTimer.current), []);
  const discardWorkout = useCallback(async row => {
    await discardDraft(userId, row.id, { holdMs: DISCARD_UNDO_MS });
    setDiscarded({ key: crypto.randomUUID(), id: row.id, message: `“${row.workout.name}” discarded` });
    clearTimeout(discardTimer.current);
    discardTimer.current = setTimeout(() => { if (navigator.onLine) syncDrafts(userId, api).catch(() => {}); }, DISCARD_UNDO_MS + 100);
  }, [userId, api]);
  const undoDiscard = useCallback(async () => {
    const toast = discarded; setDiscarded(null);
    if (!toast) return false;
    const restored = await restoreDraft(userId, toast.id);
    if (!restored) setError('That workout was already deleted.');
    return restored;
  }, [userId, discarded]);
  const dismissDiscard = useCallback(() => setDiscarded(null), []);
  return <TrainingContext.Provider value={{ userId, api, catalog, routines, rows, runs, strava, timezone, ready, online, error, refresh, storeRun, storeStrava, discarded, discardWorkout, undoDiscard, dismissDiscard }}>{children}</TrainingContext.Provider>;
}
export function useTraining() { return useContext(TrainingContext); }
