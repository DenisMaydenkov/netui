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
  /** bytes per second; null across a counter reset */
  rx: number | null;
  tx: number | null;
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
 * Counter readings for one device, as a rate series. The counters are
 * cumulative, so the rate between any two readings is exact: the true average
 * over that interval, whether it is 3 s or the half hour the tab spent in the
 * background (polling stops then). So the line never breaks for missing
 * readings: a long interval is drawn flat at its average. Only a counter reset
 * (the router restarted) breaks it. Readings come from every page that reads
 * network.device status (api/queries.ts), so moving around netui leaves no
 * hole either.
 */
export class ThroughputSeries {
  private samples: CounterSample[] = [];
  private readonly keepMs: number;
  /** Longer than this, an interval is drawn flat rather than as one point. */
  private readonly flatMs: number;

  constructor(historyMs = HISTORY_MS, intervalMs = POLL_INTERVAL_MS) {
    this.keepMs = historyMs;
    this.flatMs = intervalMs * 3;
  }

  add(sample: CounterSample): void {
    const last = this.samples.at(-1);
    if (last && sample.t <= last.t) return;
    this.samples.push(sample);
    // Keep one reading from before the window: its interval enters at the left edge.
    let drop = 0;
    while (drop + 1 < this.samples.length && this.samples[drop + 1]!.t <= sample.t - this.keepMs) drop++;
    if (drop) this.samples.splice(0, drop);
  }

  /** The rate over the last interval; null after a long one (an average is not "now") or a reset. */
  latest(): RatePoint | undefined {
    const [a, b] = this.samples.slice(-2);
    if (!a || !b) return undefined;
    const dt = b.t - a.t;
    const now = dt <= this.flatMs;
    return {
      t: b.t / 1000,
      rx: now ? counterRate(a.rxBytes, b.rxBytes, dt) : null,
      tx: now ? counterRate(a.txBytes, b.txBytes, dt) : null,
    };
  }

  /** uPlot AlignedData: [x[], rx[], tx[]] */
  toAligned(): [number[], (number | null)[], (number | null)[]] {
    const x: number[] = [];
    const rx: (number | null)[] = [];
    const tx: (number | null)[] = [];
    const push = (t: number, r: number | null, w: number | null) => {
      x.push(t);
      rx.push(r);
      tx.push(w);
    };
    for (let i = 1; i < this.samples.length; i++) {
      const a = this.samples[i - 1]!;
      const b = this.samples[i]!;
      const dt = b.t - a.t;
      const r = counterRate(a.rxBytes, b.rxBytes, dt);
      const w = counterRate(a.txBytes, b.txBytes, dt);
      // Flat across a long interval: its average from start to end (1 ms in, so x keeps rising).
      if (dt > this.flatMs) push(a.t / 1000 + 0.001, r, w);
      push(b.t / 1000, r, w);
    }
    return [x, rx, tx];
  }
}
