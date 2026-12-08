// A rest timer stores when rest ends, never how many seconds are left.
// iOS freezes a backgrounded web app (no timers, no JavaScript), so a
// counter that decrements every second drifts or stops. An end timestamp is
// correct the moment the app wakes, after a reload, or on another tab.

export const warmupRestSeconds = 60;
export const defaultRestSeconds = exercise => exercise?.movement === 'compound' ? 150 : 90;
export const minRestSeconds = 15;
export const maxRestSeconds = 15 * 60;
// A finished timer is still shown briefly when the app reopens, then dropped.
export const staleAfterMs = 60 * 1000;

const clampSeconds = seconds => Math.min(maxRestSeconds, Math.max(minRestSeconds, Math.round(seconds)));

export function createTimer({ seconds, exerciseId = null, exerciseName = '', workoutId = null, now = Date.now() }) {
  return { id: crypto.randomUUID(), startedAt: now, endsAt: now + clampSeconds(seconds) * 1000, exerciseId, exerciseName, workoutId };
}
export const remainingMs = (timer, now = Date.now()) => timer ? Math.max(0, timer.endsAt - now) : 0;
export const totalMs = timer => timer ? timer.endsAt - timer.startedAt : 0;
export const progress = (timer, now = Date.now()) => timer && totalMs(timer) > 0 ? remainingMs(timer, now) / totalMs(timer) : 0;
export function adjustTimer(timer, deltaMs, now = Date.now()) {
  const total = clampSeconds((totalMs(timer) + deltaMs) / 1000) * 1000;
  return { ...timer, endsAt: Math.max(now, timer.startedAt + total) };
}
export function formatClock(ms) {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
export function spokenDuration(ms) {
  const seconds = Math.ceil(ms / 1000); const minutes = Math.floor(seconds / 60); const rest = seconds % 60;
  return [minutes && `${minutes} minute${minutes === 1 ? '' : 's'}`, rest && `${rest} second${rest === 1 ? '' : 's'}`].filter(Boolean).join(' ') || '0 seconds';
}

const timerKey = userId => `dialed:restTimer:${userId}`;
const prefsKey = userId => `dialed:restPrefs:${userId}`;
export const defaultPrefs = () => ({ autoStart: true, sound: true, alerts: false, rest: {} });
function read(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function write(key, value) { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch { /* Private mode or full storage: the timer still runs in memory. */ } }

export function loadTimer(userId, now = Date.now()) {
  const timer = read(timerKey(userId));
  if (!timer || !Number.isFinite(timer.endsAt) || !Number.isFinite(timer.startedAt)) return null;
  return now - timer.endsAt > staleAfterMs ? null : timer;
}
export const saveTimer = (userId, timer) => write(timerKey(userId), timer);
export const loadPrefs = userId => ({ ...defaultPrefs(), ...read(prefsKey(userId)) });
export const savePrefs = (userId, prefs) => write(prefsKey(userId), prefs);
export function restSecondsFor(prefs, exercise, warmup = false) {
  if (warmup) return warmupRestSeconds;
  return prefs.rest?.[exercise?.exerciseId ?? exercise?.id] ?? defaultRestSeconds(exercise?.snapshot ?? exercise);
}

export function urlBase64ToUint8Array(value) {
  const padded = (value + '='.repeat((4 - value.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
// iOS only exposes Web Push to web apps added to the Home Screen (16.4+).
export function alertSupport(prefs) {
  if (isIOS() && !isStandalone()) return 'install';
  if (!('serviceWorker' in navigator) || typeof window.PushManager === 'undefined' || typeof window.Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return prefs.alerts && Notification.permission === 'granted' ? 'on' : 'off';
}
