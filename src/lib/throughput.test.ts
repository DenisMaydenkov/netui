import { describe, expect, it } from 'vitest';
import { ThroughputSeries, counterRate } from './throughput';

describe('counterRate', () => {
  it('computes bytes per second', () => {
    expect(counterRate(1_000, 4_000, 3_000)).toBe(1_000);
  });

  it('returns null when the counter resets', () => {
    expect(counterRate(5_000, 100, 3_000)).toBeNull();
  });
});

describe('ThroughputSeries', () => {
  it('emits a rate per reading after the first', () => {
    const s = new ThroughputSeries();
    s.add({ t: 0, rxBytes: 0, txBytes: 0 });
    s.add({ t: 3_000, rxBytes: 3_000, txBytes: 6_000 });
    expect(s.toAligned()).toEqual([[3], [1_000], [2_000]]);
    expect(s.latest()).toEqual({ t: 3, rx: 1_000, tx: 2_000 });
  });

  it('keeps the line across a gap in the readings, flat at the exact average over it', () => {
    // The tab was in the background for a minute; the router kept counting.
    const s = new ThroughputSeries();
    s.add({ t: 0, rxBytes: 0, txBytes: 0 });
    s.add({ t: 3_000, rxBytes: 3_000, txBytes: 0 });
    s.add({ t: 63_000, rxBytes: 123_000, txBytes: 6_000 });
    s.add({ t: 66_000, rxBytes: 126_000, txBytes: 6_000 });
    expect(s.toAligned()).toEqual([
      [3, 3.001, 63, 66],
      [1_000, 2_000, 2_000, 1_000],
      [0, 100, 100, 0],
    ]);
  });

  it('does not present an average over a long gap as the current rate', () => {
    const s = new ThroughputSeries();
    s.add({ t: 0, rxBytes: 0, txBytes: 0 });
    s.add({ t: 60_000, rxBytes: 60_000, txBytes: 0 });
    expect(s.latest()).toEqual({ t: 60, rx: null, tx: null });
  });

  it('breaks the line only across a counter reset', () => {
    const s = new ThroughputSeries();
    s.add({ t: 0, rxBytes: 10_000, txBytes: 10_000 });
    s.add({ t: 3_000, rxBytes: 50, txBytes: 13_000 });
    expect(s.toAligned()).toEqual([[3], [null], [1_000]]);
  });

  it('keeps ten minutes, plus the reading whose interval enters at the left edge', () => {
    const s = new ThroughputSeries();
    for (let t = 0; t <= 900_000; t += 3_000) s.add({ t, rxBytes: t, txBytes: 0 });
    const [x] = s.toAligned();
    expect(x[0]).toBe(303);
    expect(x.at(-1)).toBe(900);
  });

  it('ignores a reading that is not newer than the last one', () => {
    const s = new ThroughputSeries();
    s.add({ t: 3_000, rxBytes: 0, txBytes: 0 });
    s.add({ t: 3_000, rxBytes: 9, txBytes: 9 });
    s.add({ t: 6_000, rxBytes: 3_000, txBytes: 0 });
    expect(s.toAligned()).toEqual([[6], [1_000], [0]]);
  });
});
