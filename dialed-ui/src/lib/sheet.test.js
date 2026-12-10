import { describe, expect, it } from 'vitest';
import { releaseVelocity, rubberBand, shouldDismiss } from './sheet';

describe('bottom sheet drag physics', () => {
  it('dismisses past 30% of the height or on a fast flick, otherwise springs back', () => {
    expect(shouldDismiss({ distance: 240, velocity: 0.1, height: 800 })).toBe(true);
    expect(shouldDismiss({ distance: 120, velocity: 0.1, height: 800 })).toBe(false);
    expect(shouldDismiss({ distance: 40, velocity: 0.9, height: 800 })).toBe(true);
    expect(shouldDismiss({ distance: 0, velocity: 2, height: 800 })).toBe(false);
    expect(shouldDismiss({ distance: -30, velocity: 0, height: 800 })).toBe(false);
  });

  it('measures release velocity from the last 100ms of movement', () => {
    expect(releaseVelocity([{ y: 0, t: 0 }])).toBe(0);
    const samples = [{ y: 0, t: 0 }, { y: 10, t: 200 }, { y: 30, t: 250 }, { y: 70, t: 300 }];
    expect(releaseVelocity(samples)).toBeCloseTo(0.6);
  });

  it('follows the finger downward and resists upward', () => {
    expect(rubberBand(50)).toBe(50);
    expect(rubberBand(-100)).toBe(-20);
  });
});
