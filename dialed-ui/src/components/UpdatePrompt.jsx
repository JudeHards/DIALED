import { useRegisterSW } from 'virtual:pwa-register/react';

const checkEveryMs = 60 * 60 * 1000;
// Installed iPhone apps resume instead of reloading, so a waiting service worker can
// keep serving an old build for weeks. Check for updates and let the user apply them.
export default function UpdatePrompt() {
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => { if (navigator.onLine && document.visibilityState === 'visible') registration.update().catch(() => {}); };
      setInterval(check, checkEveryMs);
      document.addEventListener('visibilitychange', check);
    },
  });
  if (!needRefresh) return null;
  // Workout edits are written to this device as they are typed, so reloading keeps them.
  return <div className="update-prompt notice" role="status">
    <span>A new version of Dialed is ready.</span>
    <div className="row wrap"><button className="button primary" onClick={() => updateServiceWorker(true)}>Update now</button><button className="text-button" onClick={() => setNeedRefresh(false)}>Later</button></div>
  </div>;
}
