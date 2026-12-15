import { paceSecondsPerKm, runTypes } from '@dialed/shared';

export const runTypeLabels = { easy: 'Easy', tempo: 'Tempo', intervals: 'Intervals', long: 'Long run', race: 'Race', recovery: 'Recovery' };
export const runTypeOptions = runTypes.map(value => ({ value, label: runTypeLabels[value] }));
const pad = value => String(value).padStart(2, '0');

// 5012 m → "5.01". Long distances drop to one decimal.
export const formatKm = metres => (metres / 1000).toFixed(metres >= 100_000 ? 1 : 2);
export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600); const minutes = Math.floor((total % 3600) / 60); const rest = total % 60;
  return hours ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}
export function formatPace(secondsPerKm) {
  if (secondsPerKm == null || !Number.isFinite(secondsPerKm)) return '—';
  const total = Math.round(secondsPerKm);
  return `${Math.floor(total / 60)}:${pad(total % 60)} /km`;
}
export const runPace = run => formatPace(paceSecondsPerKm(run.distanceM, run.movingTimeS));
// "4.2 km · 5:12 /km · 21:50" for lists. Indoor runs without distance show time only.
export function runSummary(run) {
  return run.distanceM > 0 ? `${formatKm(run.distanceM)} km · ${runPace(run)} · ${formatDuration(run.movingTimeS)}` : `${formatDuration(run.movingTimeS)} · no distance recorded`;
}

// Laps are short, so 800 m reads better than 0.80 km.
export const formatLapDistance = metres => metres < 1000 ? `${Math.round(metres)} m` : `${formatKm(metres)} km`;
// A lap's pace over its whole length. Elapsed time, not moving time, so a
// standing recovery reads as slow rather than as a sprint over a few metres.
export const lapPace = lap => lap.distanceM > 0 && lap.elapsedTimeS > 0 ? formatPace(paceSecondsPerKm(lap.distanceM, lap.elapsedTimeS)) : '—';

// Accepts "1:02:03", "25:30" or plain minutes ("45"). Returns seconds, or null.
export function parseDuration(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) { const seconds = Math.round(Number(value) * 60); return seconds >= 1 ? seconds : null; }
  const parts = value.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some(part => !/^\d+$/.test(part))) return null;
  const numbers = parts.map(Number);
  if (numbers.slice(1).some(part => part >= 60)) return null;
  const seconds = numbers.reduce((total, part) => total * 60 + part, 0);
  return seconds >= 1 ? seconds : null;
}
// Distance typed in km, with either a decimal point or comma. Returns metres, or null.
export function parseKm(text) {
  const value = String(text ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  const metres = Math.round(Number(value) * 1000 * 10) / 10;
  return metres > 0 && metres <= 1_000_000 ? metres : null;
}

// <input type="datetime-local"> works in local time without a zone.
export function toLocalInput(iso) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function fromLocalInput(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function newRun(now = new Date()) {
  return { id: crypto.randomUUID(), name: 'Run', version: 0, source: 'manual', stravaActivityId: null, startedAt: now.toISOString(),
    distanceM: 0, movingTimeS: 1, elapsedTimeS: null, elevationGainM: null, avgHeartRate: null, maxHeartRate: null, indoor: false,
    routePolyline: null, laps: null, runType: null, rpe: null, notes: null };
}
export const stravaActivityUrl = id => `https://www.strava.com/activities/${id}`;

// Lifting sessions and runs, newest first, as one history.
export function historyItems(rows, runs, filter = 'all') {
  const lifts = filter === 'running' ? [] : rows.filter(r => r.workout.status === 'completed').map(row => ({ kind: 'workout', id: row.id, at: row.workout.completedAt, row }));
  const runItems = filter === 'lifting' ? [] : runs.map(run => ({ kind: 'run', id: run.id, at: run.startedAt, run }));
  return [...lifts, ...runItems].sort((a, b) => b.at.localeCompare(a.at));
}
