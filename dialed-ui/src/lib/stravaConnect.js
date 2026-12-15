// Set when the user leaves for Strava's consent page. The OAuth callback may land
// in another browser, so the app claims the connection itself when it returns.
const connectKey = userId => `dialed:stravaConnect:${userId}`;
const connectWindowMs = 15 * 60 * 1000;
export function markStravaConnecting(userId) { try { localStorage.setItem(connectKey(userId), String(Date.now())); } catch { /* Private mode: finishing waits for Settings. */ } }
export function stravaConnecting(userId) {
  try {
    const started = Number(localStorage.getItem(connectKey(userId)));
    if (started && Date.now() - started < connectWindowMs) return true;
    localStorage.removeItem(connectKey(userId));
  } catch { /* Unavailable storage. */ }
  return false;
}
export function clearStravaConnecting(userId) { try { localStorage.removeItem(connectKey(userId)); } catch { /* Unavailable storage. */ } }
