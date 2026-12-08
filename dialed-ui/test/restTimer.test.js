import { describe, expect, it } from 'vitest';
import { adjustTimer, createTimer, formatClock, progress, remainingMs, restSecondsFor, spokenDuration, staleAfterMs, urlBase64ToUint8Array } from '../src/lib/restTimer';

const now = Date.parse('2026-12-08T12:00:00Z');
describe('rest timer maths', () => {
  it('derives remaining time from the end timestamp, so a frozen app is correct on wake', () => {
    const timer = createTimer({ seconds: 90, now });
    expect(remainingMs(timer, now)).toBe(90_000);
    // Nothing ran for 70 seconds (backgrounded on iOS): still exact.
    expect(remainingMs(timer, now + 70_000)).toBe(20_000);
    expect(remainingMs(timer, now + 600_000)).toBe(0);
    expect(progress(timer, now + 45_000)).toBe(0.5);
  });

  it('adjusts by whole steps within 15 seconds and 15 minutes', () => {
    const timer = createTimer({ seconds: 30, now });
    expect(remainingMs(adjustTimer(timer, 15_000, now), now)).toBe(45_000);
    expect(remainingMs(adjustTimer(timer, -60_000, now), now)).toBe(15_000);
    expect(remainingMs(adjustTimer(createTimer({ seconds: 900, now }), 15_000, now), now)).toBe(900_000);
    // Shortening below the elapsed time ends rest now rather than in the past.
    expect(adjustTimer(timer, -15_000, now + 20_000).endsAt).toBe(now + 20_000);
  });

  it('formats for eyes and for screen readers', () => {
    expect(formatClock(150_000)).toBe('2:30');
    expect(formatClock(59_001)).toBe('1:00');
    expect(formatClock(0)).toBe('0:00');
    expect(spokenDuration(61_000)).toBe('1 minute 1 second');
    expect(spokenDuration(120_000)).toBe('2 minutes');
  });

  it('starts compound lifts longer than isolation and honours remembered rests', () => {
    const compound = { exerciseId: 'a', snapshot: { movement: 'compound' } };
    const isolation = { exerciseId: 'b', snapshot: { movement: 'isolation' } };
    expect(restSecondsFor({ rest: {} }, compound)).toBe(150);
    expect(restSecondsFor({ rest: {} }, isolation)).toBe(90);
    expect(restSecondsFor({ rest: { b: 75 } }, isolation)).toBe(75);
    expect(restSecondsFor({ rest: { a: 200 } }, compound, true)).toBe(60);
  });

  it('decodes VAPID keys', () => {
    expect([...urlBase64ToUint8Array('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
  });

  it('exposes the stale cutoff', () => { expect(staleAfterMs).toBe(60_000); });
});
