// Haptic feedback that works on both Android and iPhone.
// Android Chrome supports the Vibration API. iOS Safari does not, but since
// iOS 17.4 toggling an <input type="checkbox" switch> plays the system
// selection haptic, and clicking its <label> from a user gesture triggers it.
// Both paths are no-ops elsewhere (desktop, older iOS, reduced motion).
const patterns = { selection: 8, success: [12, 40, 12], warning: [20, 60, 20] };
const iosPulses = { selection: 1, success: 2, warning: 3 };
let label = null;

function iosLabel() {
  if (label?.isConnected) return label;
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.id = 'dialed-haptic-switch';
  input.tabIndex = -1;
  input.setAttribute('aria-hidden', 'true');
  label = document.createElement('label');
  label.htmlFor = input.id;
  label.setAttribute('aria-hidden', 'true');
  label.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;clip-path:inset(50%)';
  label.append(input);
  document.body.append(label);
  return label;
}

export function haptic(kind = 'selection') {
  if (typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (typeof navigator.vibrate === 'function') { navigator.vibrate(patterns[kind] ?? patterns.selection); return; }
  if (!/iP(hone|ad|od)/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent))) return;
  const target = iosLabel();
  const pulses = iosPulses[kind] ?? 1;
  target.click();
  for (let i = 1; i < pulses; i += 1) setTimeout(() => target.click(), i * 90);
}
