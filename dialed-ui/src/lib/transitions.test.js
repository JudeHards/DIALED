import { describe, expect, it } from 'vitest';
import { directionFor } from './transitions';

describe('route transition direction', () => {
  it('slides between tabs in tab-bar order', () => {
    expect(directionFor('/', '/routines')).toBe('forward');
    expect(directionFor('/workout', '/routines')).toBe('back');
  });

  it('pushes into detail screens and pops back out to a tab', () => {
    expect(directionFor('/routines', '/start-workout/abc')).toBe('forward');
    expect(directionFor('/workout', '/workout/abc')).toBe('forward');
    expect(directionFor('/start-workout/abc', '/')).toBe('back');
    expect(directionFor('/workout/abc', '/workout?x=1')).toBe('back');
  });

  it('cross-fades between screens at the same depth and on same-page links', () => {
    expect(directionFor('/start-workout/abc', '/workout/abc')).toBe('fade');
    expect(directionFor('/routines', '/routines')).toBe('fade');
  });
});
