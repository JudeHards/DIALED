// Bottom sheet physics for the native <dialog>. The dialog keeps its built-in modal
// behaviour (top layer, focus trap, inert page, Escape); this file only adds motion.

export const SHEET_QUERY = '(max-width: 640px)';
const DISMISS_FRACTION = 0.3; // dragged past 30% of its height
const DISMISS_VELOCITY = 0.6; // or flicked faster than 0.6px/ms (about 600px/s)
const EASE_OUT = 'cubic-bezier(.32,.72,0,1)'; // the curve iOS uses for sheets

export function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isSheetLayout() {
  return typeof window.matchMedia === 'function' && window.matchMedia(SHEET_QUERY).matches;
}

/** Decide whether a released drag should close the sheet or spring back. */
export function shouldDismiss({ distance, velocity, height }) {
  if (distance <= 0) return false;
  if (velocity >= DISMISS_VELOCITY) return true;
  return height > 0 && distance / height >= DISMISS_FRACTION;
}

/** Dragging upward past the top resists, like a native sheet, instead of stopping dead. */
export function rubberBand(offset) {
  return offset >= 0 ? offset : -Math.sqrt(-offset) * 2;
}

/** Velocity in px/ms from the most recent pointer samples. */
export function releaseVelocity(samples) {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  const first = samples.find(sample => last.t - sample.t <= 100) ?? samples[0];
  const elapsed = last.t - first.t;
  return elapsed > 0 ? (last.y - first.y) / elapsed : 0;
}

/**
 * Animate the dialog out, then call done. Uses the Web Animations API where it exists;
 * anywhere it doesn't (older browsers, tests), or with reduced motion, it closes at once.
 */
export function animateOut(element, from = 0) {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return Promise.resolve();
  const sheet = isSheetLayout();
  const keyframes = sheet
    ? [{ translate: `0 ${from}px` }, { translate: '0 100%' }]
    : [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.96 }];
  element.classList.add('picker-closing');
  const animation = element.animate(keyframes, { duration: sheet ? 260 : 160, easing: sheet ? EASE_OUT : 'ease-in', fill: 'forwards' });
  return animation.finished.catch(() => {});
}

/**
 * Pointer handlers that let a grabber drag the sheet down. Movement is written to a
 * CSS custom property so styling stays in CSS and React does not re-render per frame.
 */
export function sheetDrag(getElement, onDismiss) {
  let start = null;
  let samples = [];
  let offset = 0;
  const set = value => {
    const element = getElement();
    offset = value;
    element.style.setProperty('--sheet-drag', `${value}px`);
    element.style.setProperty('--sheet-progress', String(Math.max(0, Math.min(1, value / element.offsetHeight || 0))));
  };
  return {
    onPointerDown(event) {
      if (!isSheetLayout() || event.button !== 0 || event.target.closest('button,a,input,select')) return;
      start = event.clientY;
      samples = [{ y: event.clientY, t: event.timeStamp }];
      event.currentTarget.setPointerCapture?.(event.pointerId);
      // Close the keyboard so the sheet follows the finger, not a resizing viewport.
      if (document.activeElement?.matches('input,select,textarea')) document.activeElement.blur();
      getElement().classList.add('picker-dragging');
    },
    onPointerMove(event) {
      if (start === null) return;
      samples.push({ y: event.clientY, t: event.timeStamp });
      if (samples.length > 8) samples.shift();
      set(rubberBand(event.clientY - start));
    },
    onPointerUp() {
      if (start === null) return;
      start = null;
      const element = getElement();
      element.classList.remove('picker-dragging');
      if (shouldDismiss({ distance: offset, velocity: releaseVelocity(samples), height: element.offsetHeight })) onDismiss(offset);
      else set(0); // the CSS transition springs it back
    },
    onPointerCancel() {
      if (start === null) return;
      start = null;
      getElement().classList.remove('picker-dragging');
      set(0);
    },
  };
}
