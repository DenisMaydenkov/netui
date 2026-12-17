import { useEffect, useRef, useState } from 'preact/hooks';
import { onThemeChange, themeKey } from '../lib/theme';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

export interface SeriesSpec {
  label: string;
  /** A CSS color or a theme variable name such as "--accent". */
  color: string;
}

/** Download and upload: the order of ThroughputSeries.toAligned(). */
export const THROUGHPUT_SERIES: SeriesSpec[] = [
  { label: 'Download', color: '--accent' },
  { label: 'Upload', color: '--live' },
];

/** How far back the charts look: the sample history (lib/throughput HISTORY_MS). */
export const WINDOW_S = 600;

/** Canvas cannot read CSS variables; resolve them against the current theme. */
function resolve(color: string): string {
  if (!color.startsWith('--')) return color;
  return getComputedStyle(document.documentElement).getPropertyValue(color).trim() || '#808893';
}

/**
 * x range in seconds: up to now, and at most the last WINDOW_S. Spanning the
 * data instead squeezed it after a pause (polling stops while the tab is in
 * the background): the samples from before sat at the left edge, the new ones
 * in a sliver at the right, and the chart looked empty. uPlot widens a
 * zero-width span by orders of magnitude, so with fewer than two samples a
 * single timestamp spans years; show the last minute instead until there is
 * a real span.
 */
export function xRange(min: number | null, max: number | null, now = Date.now() / 1000): uPlot.Range.MinMax {
  if (min == null || max == null) return [now - 60, now];
  if (max - min < 1) return [max - 60, max];
  const end = Math.max(max, now);
  return [Math.max(min, end - WINDOW_S), end];
}

/**
 * What to draw: nothing until there are two samples. With a single point uPlot
 * does not consult the x range above and spans years; empty data takes the
 * "last minute" path instead (the caller shows a "collecting" note meanwhile).
 */
export function drawable(data: uPlot.AlignedData): uPlot.AlignedData {
  return data[0].length < 2 ? (data.map(() => []) as unknown as uPlot.AlignedData) : data;
}

/** CSS minifies `#000000` to `#000`, so accept both forms (and rgb()). */
export function withAlpha(color: string, alpha: number): string | null {
  let hex = color;
  if (/^#[\da-f]{3}$/i.test(hex)) hex = `#${[...hex.slice(1)].map((c) => c + c).join('')}`;
  if (/^#[\da-f]{6}$/i.test(hex)) {
    return `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${alpha})`;
  }
  const rgb = hex.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  return null;
}

/** The series color fading from the top of the plot to nothing at the axis. */
function fade(color: string): uPlot.Series.Fill {
  // Without this, an opaque colour such as #000 in a light theme paints a
  // solid black area under the line instead of a soft tint.
  const top = withAlpha(color, 0.22);
  const bottom = withAlpha(color, 0);
  if (!top || !bottom) return color;
  return (u) => {
    const g = u.ctx.createLinearGradient(0, u.bbox.top, 0, u.bbox.top + u.bbox.height);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    return g;
  };
}

/** Re-render when the theme changes: the account menu's choice or the system's. */
function useColorScheme(): string {
  const [scheme, setScheme] = useState(themeKey);
  useEffect(() => onThemeChange(() => setScheme(themeKey())), []);
  return scheme;
}

/**
 * Live area chart on uPlot. `data` is AlignedData: [x seconds[], ...y[]];
 * null y values render as gaps. Data updates do not rebuild the plot.
 */
const pad2 = (n: number) => String(n).padStart(2, '0');

/** "8:32am" on the minute, ":45" between when ticks are seconds apart. */
export function timeTick(t: number, incr: number): string {
  const d = new Date(t * 1000);
  if (incr < 60 && d.getSeconds() !== 0) return `:${pad2(d.getSeconds())}`;
  const h = d.getHours();
  return `${h % 12 || 12}:${pad2(d.getMinutes())}${h < 12 ? 'am' : 'pm'}`;
}

export function TimeSeriesChart({
  data,
  series,
  height = 180,
  formatValue = String,
}: {
  data: uPlot.AlignedData;
  series: SeriesSpec[];
  height?: number;
  formatValue?: (v: number) => string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const fmt = useRef(formatValue);
  fmt.current = formatValue;
  const scheme = useColorScheme();
  const seriesKey = series.map((s) => `${s.label}:${s.color}`).join('|');

  useEffect(() => {
    const host = el.current!;
    const line = resolve('--line');
    const muted = resolve('--muted');
    const grid = { stroke: line, width: 1, dash: [2, 4] };
    const smooth = uPlot.paths?.spline?.();
    const opts: uPlot.Options = {
      width: host.clientWidth || 300,
      height,
      legend: { show: false },
      cursor: { drag: { x: false, y: false }, points: { size: 6 } },
      scales: {
        x: { time: true, range: (_u, min, max) => xRange(min, max) },
        y: { range: (_u, _min, max) => [0, Math.max(max ?? 0, 1) * 1.1] },
      },
      axes: [
        // Whole seconds at the finest: with a few seconds of data uPlot would label ":41.500".
        {
          stroke: muted,
          grid: { show: false },
          ticks: { show: false },
          font: '11px sans-serif',
          gap: 6,
          incrs: [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600],
          // Times only: uPlot's own labels put the date on the first tick, which runs into the next one.
          values: (_u, ticks, _axis, _space, incr) => ticks.map((t) => timeTick(t, incr)),
        },
        {
          stroke: muted,
          grid,
          ticks: { show: false },
          size: 64,
          font: '11px sans-serif',
          values: (_u, ticks) => ticks.map((v) => fmt.current(v)),
        },
      ],
      series: [
        {},
        ...series.map((s) => {
          const c = resolve(s.color);
          return {
            label: s.label,
            stroke: c,
            fill: fade(c),
            width: 1.75,
            paths: smooth,
            points: { show: false },
          };
        }),
      ],
    };
    plot.current = new uPlot(opts, drawable(data), host);

    const ro = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) plot.current?.setSize({ width: entry.contentRect.width, height });
    });
    ro.observe(host);
    return () => {
      ro.disconnect();
      plot.current?.destroy();
      plot.current = null;
    };
    // Rebuild only when the shape or theme changes; data flows through setData below.
  }, [height, seriesKey, scheme]);

  useEffect(() => {
    plot.current?.setData(drawable(data));
  }, [data]);

  return <div ref={el} class="w-full" />;
}
