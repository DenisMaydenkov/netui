import { RingBuffer } from './ringbuffer';

export const POLL_INTERVAL_MS = 3_000;
export const HISTORY_MS = 10 * 60_000;

export interface CounterSample {
  /** ms since epoch */
  t: number;
  rxBytes: number;
  txBytes: number;
}

export interface RatePoint {
  /** seconds since epoch, uPlot's native x unit */
  t: number;
  /** bytes per second; null across a counter reset or a polling gap */
  rx: number | null;
  tx: number | null;
  /**
   * Across a polling gap (the tab was in the background, the page closed):
   * the average over the gap, from the counters, which the router kept
   * counting. Set on the two points that bound the gap, null elsewhere.
   */
  rxAvg?: number | null;
  txAvg?: number | null;
}

/**
 * Bytes/s between two counter readings. Null when the counter went backwards
 * (interface restart, wrap) so the chart shows a gap instead of a spike.
 */
export function counterRate(prev: number, next: number, dtMs: number): number | null {
  if (dtMs <= 0 || next < prev) return null;
  return ((next - prev) * 1000) / dtMs;
}

/**
 * Turns successive counter samples for one device into a rolling rate series.
 * A gap longer than `maxGapMs` (polling stops while the tab is in the
 * background) is not drawn as a live rate: the counters only say how much
 * went through in all, so it becomes an average across the gap, drawn apart
 * (rxAvg/txAvg), and the live line picks up again after it.
 */
export class ThroughputSeries {
  private prev: CounterSample | null = null;
  readonly points: RingBuffer<RatePoint>;
  private readonly maxGapMs: number;

  constructor(historyMs = HISTORY_MS, intervalMs = POLL_INTERVAL_MS) {
    this.points = new RingBuffer(Math.ceil(historyMs / intervalMs));
    this.maxGapMs = intervalMs * 3;
  }

  add(sample: CounterSample): void {
    const prev = this.prev;
    this.prev = sample;
    if (!prev) return;
    const dt = sample.t - prev.t;
    if (dt <= 0) return;
    if (dt > this.maxGapMs) {
      const rxAvg = counterRate(prev.rxBytes, sample.rxBytes, dt);
      const txAvg = counterRate(prev.txBytes, sample.txBytes, dt);
      // Just after the last live point, so the live line ends where it was
      // and x stays strictly increasing.
      this.points.push({ t: prev.t / 1000 + 0.001, rx: null, tx: null, rxAvg, txAvg });
      this.points.push({ t: sample.t / 1000, rx: null, tx: null, rxAvg, txAvg });
      return;
    }
    this.points.push({
      t: sample.t / 1000,
      rx: counterRate(prev.rxBytes, sample.rxBytes, dt),
      tx: counterRate(prev.txBytes, sample.txBytes, dt),
    });
  }

  /** Whether an averaged gap ends inside the last `windowS` seconds before `now`. */
  averagedSince(now: number, windowS = HISTORY_MS / 1000): boolean {
    return this.points.toArray().some((p) => p.rxAvg != null && p.t >= now - windowS);
  }

  /** uPlot AlignedData: [x[], rx[], tx[], rxAvg[], txAvg[]] */
  toAligned(): [number[], (number | null)[], (number | null)[], (number | null)[], (number | null)[]] {
    const pts = this.points.toArray();
    return [pts.map((p) => p.t), pts.map((p) => p.rx), pts.map((p) => p.tx), pts.map((p) => p.rxAvg ?? null), pts.map((p) => p.txAvg ?? null)];
  }
}
