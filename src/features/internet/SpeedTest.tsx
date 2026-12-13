import { useState } from 'preact/hooks';
import { useInterfaces, useThroughput } from '../../api/queries';
import { findUplink } from '../../model/network';
import { THROUGHPUT_SERIES, TimeSeriesChart } from '../../components/TimeSeriesChart';
import { useSpeedTest } from '../../api/speedtest';
import type { SpeedTestResult, UciConfig } from '../../api/types';
import { formatBitrate } from '../../lib/format';
import { relativeTime } from '../../model/events';
import { bloated, bufferbloat, type Bufferbloat, type Rise } from '../../model/bufferbloat';
import { readOffload } from '../../model/offload';
import { shapingOn } from '../../model/offloadBypasses';
import { IconArrowDown, IconArrowUp } from '../../components/icons';
import { Banner, Button, Card, Pill, Spinner, Stat } from '../../components/ui';
import { AddonCard } from '../../components/InstallAddon';

/** Bits per second in (what the plugin stores). */
export const mbps = (bits: number) => formatBitrate(bits / 8, 0);

const when = (r: SpeedTestResult) =>
  new Date(r.at * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

const GRADE_TONE: Record<string, string> = { 'A+': 'text-ok', A: 'text-ok', B: 'text-ok', C: 'text-warn', D: 'text-bad', F: 'text-bad' };

const rise = (ms: Rise) => (ms == null ? '–' : ms === 'lost' ? 'ping lost' : `+${Math.round(ms)} ms`);

function BloatStat({ b }: { b: Bufferbloat | null }) {
  if (!b) return <Stat label="Bufferbloat" value="–" hint="Not measured" />;
  return (
    <Stat
      label="Bufferbloat"
      value={<span class={GRADE_TONE[b.grade]}>{b.grade}</span>}
      hint={`${rise(b.download)} down · ${rise(b.upload)} up`}
    />
  );
}

const PHASE: Record<string, string> = {
  ping: 'Measuring ping…',
  download: 'Measuring download…',
  upload: 'Measuring upload…',
  both: 'Measuring download and upload…',
};

/** Live WAN rates while a test runs (the dashboard's traffic graph). */
function LiveSpeed({ phase }: { phase?: string | null }) {
  const ifaces = useInterfaces();
  const uplink = ifaces.data ? findUplink(ifaces.data) : undefined;
  const tp = useThroughput(uplink?.device);
  // Rates are bytes/s here; mbps() takes bits.
  const live = (v: number | null | undefined) => (v == null ? '–' : mbps(v * 8));
  return (
    <div>
      {phase && PHASE[phase] && <p class="mb-2 text-sm font-medium">{PHASE[phase]}</p>}
      <div class="grid grid-cols-2 gap-4">
        <Stat
          label="Download now"
          value={
            <span class="inline-flex items-center gap-1 text-accent">
              <IconArrowDown size={16} />
              {live(tp.latest?.rx)}
            </span>
          }
        />
        <Stat
          label="Upload now"
          value={
            <span class="inline-flex items-center gap-1 text-live">
              <IconArrowUp size={16} />
              {live(tp.latest?.tx)}
            </span>
          }
        />
      </div>
      <div class="mt-3">
        <TimeSeriesChart data={tp.data} series={THROUGHPUT_SERIES} height={170} formatValue={(v) => formatBitrate(v, 0)} />
      </div>
      <p class="mt-1 text-xs text-muted">All traffic on the internet port, updated every 3 s.</p>
    </div>
  );
}

/** What to do about bufferbloat, given what is on now. */
function bloatAdvice(fw?: UciConfig, sqm?: UciConfig): string {
  if (fw && readOffload(fw) === 'hardware')
    return 'Smart Queues fixes most of this, but hardware offloading skips it: set Acceleration to Software first.';
  if (shapingOn(sqm)) return 'Smart Queues is on: lower its download and upload limits a little and test again.';
  return 'Smart Queues fixes most of this.';
}

/** fw and sqm: the Internet page's firewall and Smart Queues config, for the advice on bufferbloat. */
export function SpeedTestCard({ fw, sqm }: { fw?: UciConfig; sqm?: UciConfig }) {
  const { status, start } = useSpeedTest();
  const [error, setError] = useState<string | null>(null);
  const s = status.data;
  // No plugin (an older netui on the router): leave the card out.
  if (!s) return null;
  if (!s.available) {
    return (
      <AddonCard addon="speedtest" title="Speed Test">Test the internet speed from the router, without WiFi in the way.</AddonCard>
    );
  }
  const [last, ...earlier] = s.history;
  const bloat = last ? bufferbloat(last) : null;
  const run = async () => {
    setError(null);
    try {
      await start();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Card
      title="Speed Test"
      actions={
        <Button variant="primary" disabled={s.running} onClick={() => void run()}>
          {s.running ? (
            <>
              <Spinner /> Testing…
            </>
          ) : (
            'Run Speed Test'
          )}
        </Button>
      }
    >
      <div class="space-y-4">
        {s.running && (
          <>
            <p role="status" class="text-muted">
              Measuring download, then upload, and how much ping rises while the line is busy. This takes about 40 seconds and uses as much data as the line moves in that time.
            </p>
            <LiveSpeed phase={s.phase} />
          </>
        )}
        {(error ?? s.error) && (
          <Banner tone="bad" role="alert">
            {error ?? s.error}
          </Banner>
        )}
        {last ? (
          <div>
            <div class="grid grid-cols-2 gap-4 sm:grid-cols-5">
              <Stat
                label="Download"
                value={
                  <span class="inline-flex items-center gap-1 text-accent">
                    <IconArrowDown size={16} />
                    {mbps(last.download)}
                  </span>
                }
              />
              <Stat
                label="Upload"
                value={
                  <span class="inline-flex items-center gap-1 text-live">
                    <IconArrowUp size={16} />
                    {mbps(last.upload)}
                  </span>
                }
              />
              <Stat label="Ping" value={`${Math.round(last.ping)} ms`} />
              <Stat label="Jitter" value={`${Math.round(last.jitter)} ms`} />
              <BloatStat b={bloat} />
            </div>
            {bloat && bloated(bloat) && (
              <div class="mt-3">
                <Banner tone="warn">
                  {bloat.download === 'lost' || bloat.upload === 'lost'
                    ? 'Ping went unanswered while the line was busy, so calls and games stall during downloads.'
                    : 'Ping rises a lot while the line is busy, so calls and games lag during downloads.'}{' '}
                  {bloatAdvice(fw, sqm)}
                </Banner>
              </div>
            )}
            <p class="mt-2 text-xs text-muted">
              {relativeTime(last.at * 1000, Date.now())}
              {last.server && ` · ${last.server}`}
            </p>
          </div>
        ) : (
          !s.running && (
            <p class="text-muted">
              No speed test yet. Running one measures the router's own connection, without WiFi in the way.
            </p>
          )
        )}
        {/* The whole history, the latest included: a table that starts at the second test reads as one missing. */}
        {earlier.length > 0 && (
          <div class="overflow-x-auto">
            <h3 class="mb-1 text-xs font-semibold tracking-wider text-muted uppercase">History</h3>
            <table class="table" aria-label="Speed test history">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Download</th>
                  <th>Upload</th>
                  <th>Ping</th>
                  <th>Bufferbloat</th>
                </tr>
              </thead>
              <tbody>
                {s.history.slice(0, 10).map((r, i) => (
                  <tr key={r.at}>
                    <td>
                      {when(r)}
                      {i === 0 && (
                        <span class="ml-2">
                          <Pill>Latest</Pill>
                        </span>
                      )}
                    </td>
                    <td class="tabular-nums">{mbps(r.download)}</td>
                    <td class="tabular-nums">{mbps(r.upload)}</td>
                    <td class="tabular-nums">{Math.round(r.ping)} ms</td>
                    <td>{bufferbloat(r)?.grade ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
