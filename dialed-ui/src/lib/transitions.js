import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

// Same-document View Transitions, layered on as progressive enhancement:
// - No View Transition API (older browsers): plain navigation, nothing animates.
// - prefers-reduced-motion: CSS keeps the snapshot swap but drops the motion.
// - Otherwise: the page slides in the direction of travel; header and tab bar stay put.

const TABS = ['/', '/routines', '/workout'];

export const supportsViewTransitions = () => typeof document !== 'undefined' && typeof document.startViewTransition === 'function';

function level(pathname) {
  return TABS.includes(pathname) ? 0 : 1;
}

/** forward / back for drilling in and out, left / right between tabs, fade otherwise. */
export function directionFor(from, to) {
  const path = typeof to === 'string' ? to.split(/[?#]/)[0] : to?.pathname ?? from;
  if (path === from) return 'fade';
  const [a, b] = [level(from), level(path)];
  if (a === 0 && b === 0) return TABS.indexOf(path) > TABS.indexOf(from) ? 'forward' : 'back';
  if (b > a) return 'forward';
  if (b < a) return 'back';
  return 'fade';
}

let reset;
/** The direction is read by CSS from <html data-nav-direction>, then cleared. */
export function setNavDirection(direction) {
  const root = document.documentElement;
  root.dataset.navDirection = direction;
  clearTimeout(reset);
  reset = setTimeout(() => { delete root.dataset.navDirection; }, 1000);
}

/** Props that give a Link or NavLink a directional view transition. */
export function useTransitionProps(to, onClick) {
  const { pathname } = useLocation();
  if (!supportsViewTransitions()) return { onClick };
  return {
    viewTransition: true,
    onClick: event => {
      onClick?.(event);
      if (!event.defaultPrevented) setNavDirection(directionFor(pathname, to));
    },
  };
}

/** useNavigate, with a directional view transition where the browser supports one. */
export function useTransitionNavigate() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Stable per page, like React Router's own navigate, so it is safe in effect deps.
  return useCallback((to, rawOptions) => {
    if (!supportsViewTransitions()) return rawOptions === undefined ? navigate(to) : navigate(to, rawOptions);
    const { direction, ...options } = rawOptions ?? {};
    setNavDirection(direction ?? directionFor(pathname, to));
    return navigate(to, { ...options, viewTransition: true });
  }, [navigate, pathname]);
}
