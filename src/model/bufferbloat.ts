// Bufferbloat: how much ping rises while the line is busy, graded like
// Waveform's test (A+ under 5 ms, F at 400 ms or more).

import type { SpeedTestResult } from '../api/types';

export type BloatGrade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';

export interface Bufferbloat {
  grade: BloatGrade;
  /** Rise over idle ping in ms; null when not measured. */
  download: number | null;
  upload: number | null;
}

const STEPS: [number, BloatGrade][] = [
  [5, 'A+'],
  [30, 'A'],
  [60, 'B'],
  [200, 'C'],
  [400, 'D'],
];

export function gradeFor(rise: number): BloatGrade {
  return STEPS.find(([ms]) => rise < ms)?.[1] ?? 'F';
}

const rise = (idle: number, loaded: number | null | undefined) =>
  loaded == null ? null : Math.max(0, loaded - idle);

/** Null when the run has no idle and loaded ping (older runs, or ping failed). */
export function bufferbloat(r: SpeedTestResult): Bufferbloat | null {
  const l = r.latency;
  if (l?.idle == null) return null;
  // speedtestcpp: one rise for the whole run, shown for both directions.
  const both = rise(l.idle, l.loaded);
  const download = rise(l.idle, l.download) ?? both;
  const upload = rise(l.idle, l.upload) ?? both;
  if (download == null && upload == null) return null;
  return { grade: gradeFor(Math.max(download ?? 0, upload ?? 0)), download, upload };
}

/** C or worse: worth turning on Smart Queues. */
export const bloated = (b: Bufferbloat) => !['A+', 'A', 'B'].includes(b.grade);
