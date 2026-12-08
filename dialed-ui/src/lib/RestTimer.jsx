import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTraining } from './Training';
import { adjustTimer, alertSupport, createTimer, loadPrefs, loadTimer, remainingMs, restSecondsFor, savePrefs, saveTimer, totalMs, urlBase64ToUint8Array } from './restTimer';

const noop = () => {};
// Two contexts: controls change rarely, the clock changes four times a second.
// Only the timer bar subscribes to the clock, so the workout page does not re-render on every tick.
const RestTimerContext = createContext({ active: false, prefs: { autoStart: false }, start: noop, adjust: noop, skip: noop, setPrefs: noop, enableAlerts: async () => 'unsupported', alerts: 'unsupported' });
const RestClockContext = createContext({ timer: null, now: 0, done: false, remaining: 0 });
const doneVisibleMs = 8000;

// Keep the screen on while resting so the countdown stays visible on the
// bench. Wake locks are dropped whenever the page is hidden, so re-request on
// return. iOS supports this in Safari from 16.4 and in Home Screen apps from 18.4.
export function useWakeLock(active) {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined' || !navigator.wakeLock) return;
    let sentinel = null; let cancelled = false;
    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (cancelled) lock.release().catch(noop); else sentinel = lock;
      } catch { /* Low battery mode or an unfocused page can refuse; the timer still works. */ }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', acquire); sentinel?.release().catch(noop); };
  }, [active]);
}

// iOS only plays Web Audio after a user gesture has resumed the context.
// Unlock once on the first tap, so the end-of-rest chime can play later.
let audioContext = null;
function unlockAudio() {
  const AudioContext = window.AudioContext ?? window.webkitAudioContext;
  if (!AudioContext) return;
  audioContext ??= new AudioContext();
  if (audioContext.state === 'suspended') audioContext.resume().catch(noop);
}
function chime() {
  if (!audioContext || audioContext.state !== 'running') return;
  // Audio Session API (Safari 17+): a short "transient" sound briefly ducks
  // the lifter's music instead of stopping it, and respects the mute switch.
  if (navigator.audioSession) navigator.audioSession.type = 'transient';
  const start = audioContext.currentTime;
  [0, 0.22, 0.44].forEach((offset, index) => {
    const oscillator = audioContext.createOscillator(); const gain = audioContext.createGain();
    oscillator.frequency.value = index === 2 ? 1175 : 880;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.35, start + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.18);
    oscillator.connect(gain).connect(audioContext.destination);
    oscillator.start(start + offset); oscillator.stop(start + offset + 0.2);
  });
  setTimeout(() => { if (navigator.audioSession) navigator.audioSession.type = 'auto'; }, 1000);
}

async function registration() {
  if (!('serviceWorker' in navigator)) return null;
  // `ready` never settles without a service worker (for example in development).
  return Promise.race([navigator.serviceWorker.ready, new Promise(resolve => setTimeout(() => resolve(null), 3000))]);
}

export function RestTimerProvider({ children }) {
  const { userId, api } = useTraining();
  const [timer, setTimerState] = useState(() => loadTimer(userId));
  const [prefs, setPrefsState] = useState(() => loadPrefs(userId));
  const [now, setNow] = useState(() => Date.now());
  const [alerts, setAlerts] = useState(() => alertSupport(loadPrefs(userId)));
  const announced = useRef(null);
  const pushed = useRef(null);
  const timerRef = useRef(timer);
  timerRef.current = timer;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const setTimer = useCallback(next => { timerRef.current = next; setTimerState(next); saveTimer(userId, next); setNow(Date.now()); }, [userId]);
  const setPrefs = useCallback(update => setPrefsState(current => {
    const next = typeof update === 'function' ? update(current) : update;
    savePrefs(userId, next); prefsRef.current = next; setAlerts(alertSupport(next));
    return next;
  }), [userId]);

  const cancelPush = useCallback(id => {
    if (!id || pushed.current !== id) return;
    pushed.current = null;
    api.cancelRestAlert?.(id).catch(noop);
  }, [api]);
  const schedulePush = useCallback(async next => {
    if (!prefsRef.current.alerts || typeof Notification === 'undefined' || Notification.permission !== 'granted' || !api.scheduleRestAlert) return;
    try {
      const reg = await registration();
      const subscription = await reg?.pushManager.getSubscription();
      if (!subscription || timerRef.current?.id !== next.id) return;
      const navigate = new URL(next.workoutId ? `/start-workout/${next.workoutId}` : '/', window.location.origin).href;
      pushed.current = next.id;
      await api.scheduleRestAlert(next.id, { endsAt: new Date(next.endsAt).toISOString(), title: 'Rest complete', body: next.exerciseName ? `Time for your next set of ${next.exerciseName}.` : 'Time for your next set.', navigate, subscription: subscription.toJSON() });
    } catch { /* Offline or not configured: the in-app timer and chime still work. */ }
  }, [api]);

  const start = useCallback((exercise, { warmup = false } = {}) => {
    cancelPush(timerRef.current?.id);
    const next = createTimer({ seconds: restSecondsFor(prefsRef.current, exercise, warmup), exerciseId: exercise?.exerciseId ?? null, exerciseName: exercise?.snapshot?.name ?? '', workoutId: exercise?.workoutId ?? null });
    next.warmup = warmup;
    announced.current = null;
    setTimer(next);
    void schedulePush(next);
  }, [cancelPush, schedulePush, setTimer]);
  const adjust = useCallback(deltaMs => {
    const current = timerRef.current;
    if (!current || remainingMs(current) === 0) return;
    const next = adjustTimer(current, deltaMs);
    setTimer(next);
    // Remember the lifter's preferred rest for this exercise next time.
    if (current.exerciseId && !current.warmup) setPrefs(value => ({ ...value, rest: { ...value.rest, [current.exerciseId]: totalMs(next) / 1000 } }));
    if (pushed.current === current.id) void schedulePush(next);
  }, [schedulePush, setPrefs, setTimer]);
  const skip = useCallback(() => { cancelPush(timerRef.current?.id); setTimer(null); }, [cancelPush, setTimer]);

  const enableAlerts = useCallback(async () => {
    const support = alertSupport(prefsRef.current);
    if (support === 'install' || support === 'unsupported' || support === 'denied') return support;
    // Ask from the tap itself: iOS only shows the permission prompt for a user gesture.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { setPrefs(value => ({ ...value, alerts: false })); return alertSupport(prefsRef.current); }
    const { publicKey } = await api.restAlertConfig();
    if (!publicKey) throw new Error('Rest alerts are not set up on the server yet.');
    const reg = await registration();
    if (!reg) throw new Error('Alerts need the installed app. Reload Dialed and try again.');
    const existing = await reg.pushManager.getSubscription();
    if (!existing) await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    setPrefs(value => ({ ...value, alerts: true }));
    return 'on';
  }, [api, setPrefs]);

  const remaining = remainingMs(timer, now);
  const done = Boolean(timer) && remaining === 0;

  // Tick only while counting down. Each tick recomputes from the end time,
  // so a throttled or frozen interval cannot make the countdown wrong.
  useEffect(() => {
    if (!timer) return;
    const tick = () => setNow(Date.now());
    const interval = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('pageshow', tick);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick); window.removeEventListener('pageshow', tick); };
  }, [timer]);

  useEffect(() => {
    if (!timer) return;
    const left = remainingMs(timer, now);
    // About to finish on screen: the chime covers it, so drop the push.
    if (left > 0 && left <= 2000 && document.visibilityState === 'visible') cancelPush(timer.id);
    if (left > 0 || announced.current === timer.id) return;
    announced.current = timer.id;
    // Only chime if we saw it finish; after waking from the background the push already alerted.
    if (now - timer.endsAt < 2000 && document.visibilityState === 'visible') {
      if (prefsRef.current.sound) chime();
      navigator.vibrate?.([180, 90, 180]);
    }
  }, [timer, now, cancelPush]);

  useEffect(() => {
    if (!done) return;
    const id = timer.id;
    const clear = setTimeout(() => { if (timerRef.current?.id === id) setTimer(null); }, Math.max(0, timer.endsAt + doneVisibleMs - Date.now()));
    return () => clearTimeout(clear);
  }, [done, timer, setTimer]);

  useEffect(() => {
    window.addEventListener('pointerdown', unlockAudio, { capture: true });
    window.addEventListener('keydown', unlockAudio, { capture: true });
    return () => { window.removeEventListener('pointerdown', unlockAudio, { capture: true }); window.removeEventListener('keydown', unlockAudio, { capture: true }); };
  }, []);

  // Another tab or window of the app can start or skip the same timer.
  useEffect(() => {
    const sync = event => { if (event.key === `dialed:restTimer:${userId}`) { const next = loadTimer(userId); timerRef.current = next; setTimerState(next); } };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [userId]);

  useWakeLock(Boolean(timer) && !done);

  const active = Boolean(timer);
  const controls = useMemo(() => ({ active, prefs, alerts, start, adjust, skip, setPrefs, enableAlerts }), [active, prefs, alerts, start, adjust, skip, setPrefs, enableAlerts]);
  const clock = useMemo(() => ({ timer, now, done, remaining }), [timer, now, done, remaining]);
  return <RestTimerContext.Provider value={controls}><RestClockContext.Provider value={clock}>{children}</RestClockContext.Provider></RestTimerContext.Provider>;
}
export const useRestTimer = () => useContext(RestTimerContext);
export const useRestClock = () => useContext(RestClockContext);
