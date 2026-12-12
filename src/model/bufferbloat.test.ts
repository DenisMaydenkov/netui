import { describe, expect, it } from 'vitest';
import { bloated, bufferbloat, gradeFor } from './bufferbloat';
import type { SpeedTestResult, SpeedTestStatus } from '../api/types';
import recorded from '../../test/fixtures/ubus/dl-wrx36/netui.speedtest.status.vpn.json';

const run = (latency?: SpeedTestResult['latency']): SpeedTestResult => ({ at: 0, download: 1, upload: 1, ping: 10, jitter: 1, latency });

describe('bufferbloat', () => {
  it('grades the rise in ping: A+ under 5 ms up to F at 400 ms', () => {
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

  it('fails a direction whose ping lost its replies under load', () => {
    expect(bufferbloat(run({ idle: 10, download: 12, upload: null }))).toEqual({ grade: 'F', download: 2, upload: 'lost' });
    expect(bufferbloat(run({ idle: 10, download: null, upload: null }))).toEqual({ grade: 'F', download: 'lost', upload: 'lost' });
    expect(bufferbloat(run({ idle: 10, loaded: null }))).toEqual({ grade: 'F', download: 'lost', upload: 'lost' });
  });

  it('grades the directions that were measured', () => {
    expect(bufferbloat(run({ idle: 10, download: 45 }))).toEqual({ grade: 'B', download: 35, upload: null });
  });

  it('has nothing for older runs or a failed ping', () => {
    expect(bufferbloat(run())).toBeNull();
    expect(bufferbloat(run({ idle: null, download: 40, upload: 40 }))).toBeNull();
    expect(bufferbloat(run({ idle: 10 }))).toBeNull();
  });

  it('suggests Smart Queues from C down', () => {
    expect(bloated({ grade: 'B', download: 50, upload: 0 })).toBe(false);
    expect(bloated({ grade: 'C', download: 70, upload: 0 })).toBe(true);
  });

  it('grades a run recorded on a router: through a VPN tunnel, ping barely rose', () => {
    const r = (recorded as SpeedTestStatus).history[0]!;
    expect(bufferbloat(r)).toEqual({ grade: 'A+', download: expect.closeTo(0.93, 2), upload: expect.closeTo(0.74, 2) });
  });
});
