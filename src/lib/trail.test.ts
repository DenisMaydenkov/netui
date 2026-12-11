import { describe, expect, it } from 'vitest';
import { sample } from './trail';

describe('sample', () => {
  it('adds a value once per sample time and keeps the last n', () => {
    expect(sample('t1', 1, 100, 3)).toEqual([1]);
    // The same poll rendered again adds nothing.
    expect(sample('t1', 9, 100, 3)).toEqual([1]);
    sample('t1', 2, 200, 3);
    sample('t1', 3, 300, 3);
    expect(sample('t1', 4, 400, 3)).toEqual([2, 3, 4]);
  });

  it('skips a value that is not known yet', () => {
    expect(sample('t2', undefined, 100)).toEqual([]);
    expect(sample('t2', Number.NaN, 200)).toEqual([]);
    // A missed sample does not hold back the next one.
    expect(sample('t2', 5, 150)).toEqual([5]);
  });
});
