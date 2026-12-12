import { describe, expect, it } from 'vitest';
import { bloated, bufferbloat, gradeFor } from './bufferbloat';
import type { SpeedTestResult } from '../api/types';

const run = (latency?: SpeedTestResult['latency']): SpeedTestResult => ({ at: 0, download: 1, upload: 1, ping: 10, jitter: 1, latency });

describe('bufferbloat', () => {
  it('grades the rise in ping like Waveform', () => {
    expect([0, 4.9, 5, 29, 30, 59, 60, 199, 200, 399, 400, 2000].map(gradeFor)).toEqual(['A+', 'A+', 'A', 'A', 'B', 'B', 'C', 'C', 'D', 'D', 'F', 'F']);
  });

  it('grades by the worse direction', () => {
    expect(bufferbloat(run({ idle: 10, download: 12, upload: 85 }))).toEqual({ grade: 'C', download: 2, upload: 75 });
  });

  it('never reports a negative rise', () => {
    expect(bufferbloat(run({ idle: 20, download: 15, upload: 21 }))).toEqual({ grade: 'A+', download: 0, upload: 1 });
  });

  it('uses the whole-run latency when directions are not split', () => {
    expect(bufferbloat(run({ idle: 10, loaded: 50 }))).toEqual({ grade: 'B', download: 40, upload: 40 });
  });

  it('grades one direction when the other has no replies', () => {
    expect(bufferbloat(run({ idle: 10, download: 45, upload: null }))).toEqual({ grade: 'B', download: 35, upload: null });
  });

  it('has nothing for older runs or a failed ping', () => {
    expect(bufferbloat(run())).toBeNull();
    expect(bufferbloat(run({ idle: null, download: 40, upload: 40 }))).toBeNull();
    expect(bufferbloat(run({ idle: 10, download: null, upload: null }))).toBeNull();
  });

  it('suggests Smart Queues from C down', () => {
    expect(bloated({ grade: 'B', download: 50, upload: 0 })).toBe(false);
    expect(bloated({ grade: 'C', download: 70, upload: 0 })).toBe(true);
  });
});
