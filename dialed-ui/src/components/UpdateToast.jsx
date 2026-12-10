import { useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

const HOUR = 60 * 60 * 1000;

/**
 * The service worker uses the "prompt" strategy: a new build installs in the background
 * and waits. This toast lets the person choose when to switch, so an update can never
 * reload the page in the middle of a set.
 */
export default function UpdateToast() {
  const [updating, setUpdating] = useState(false);
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      // Home-screen apps on iOS resume instead of relaunching, so a launch-time check
      // is not enough: also check on return to the foreground, and hourly while open.
      const check = () => {
        if (document.visibilityState === 'visible' && navigator.onLine !== false) registration.update().catch(() => {});
      };
      document.addEventListener('visibilitychange', check);
      setInterval(check, HOUR);
    },
  });
  if (!needRefresh) return null;
  return <div className="update-toast" role="status" aria-live="polite">
    <p><strong>Update available</strong><span>Your workouts stay saved on this device.</span></p>
    <div className="update-toast-actions">
      <button type="button" className="text-button" onClick={() => setNeedRefresh(false)}>Later</button>
      <button type="button" className="button primary" disabled={updating} onClick={() => { setUpdating(true); void updateServiceWorker(true); }}>{updating ? 'Updating…' : 'Reload'}</button>
    </div>
  </div>;
}
