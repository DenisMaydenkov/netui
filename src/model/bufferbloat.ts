// Bufferbloat: how much ping rises while the line is busy. Grades by the rise
// over idle ping: A+ under 5 ms, A under 30, B under 60, C under 200, D under
// 400, F at 400 ms or more, or when ping stopped getting answers under load.

import type { SpeedTestResult } from '../api/types';

export type BloatGrade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';

/** Rise over idle ping in ms; 'lost' when ping got (almost) no replies under load; null when not measured. */
export type Rise = number | 'lost' | null;

export interface Bufferbloat {
  grade: BloatGrade;
  download: Rise;
  upload: Rise;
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

// The plugin writes null for a loaded phase with fewer than 3 replies, and
// leaves the key out when it did not measure that phase at all. Idle ping got
// replies (checked below), so null under load means the busy line dropped them.
const rise = (idle: number, loaded: number | null | undefined): Rise =>
  loaded === undefined ? null : loaded === null ? 'lost' : Math.max(0, loaded - idle);

/** Null when the run has no idle and loaded ping (older runs, or ping failed even idle). */
export function bufferbloat(r: SpeedTestResult): Bufferbloat | null {
  const l = r.latency;
  if (l?.idle == null) return null;
  // speedtestcpp: one rise for the whole run, shown for both directions.
  const both = rise(l.idle, l.loaded);
  const download = l.download === undefined ? both : rise(l.idle, l.download);
  const upload = l.upload === undefined ? both : rise(l.idle, l.upload);
  if (download == null && upload == null) return null;
  const grade =
    download === 'lost' || upload === 'lost' ? 'F' : gradeFor(Math.max(download ?? 0, upload ?? 0));
  return { grade, download, upload };
}

/** C or worse: worth turning on Smart Queues. */
export const bloated = (b: Bufferbloat) => !['A+', 'A', 'B'].includes(b.grade);
