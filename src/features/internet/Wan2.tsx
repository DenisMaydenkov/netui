import { Suspense } from 'preact/compat';
import { useState } from 'preact/hooks';
import { useQuery } from '@tanstack/react-query';
import { keys, useThroughput } from '../../api/queries';
import { read } from '../../api/ubus';
import type { AssocList, DeviceStatusMap, InterfaceStatus, IwinfoInfo, UciConfig } from '../../api/types';
import { wan2State, WAN2_STATE, type MultiWan, standbyIdle, STA_DEVICE } from '../../model/multiwan';
import { formatBitrate, formatBytes, formatDuration } from '../../lib/format';
import { IconChevronRight, IconGlobe } from '../../components/icons';
import { Button, Card, Detail, Dot, Pill, Stat } from '../../components/ui';
import { MultiWanDrawer } from './MultiWan';
import { speed } from './Wan';
import { PROTO_LABEL } from '../../model/network';

const STA_POLL_MS = 5_000;

/** The repeater's link: iwinfo info, and the access point it joined (its only assoclist entry). */
function useStaLink(ifname: string | undefined) {
  const info = useQuery({
    queryKey: keys.wifiInfo(ifname ?? ''),
    queryFn: () => read<IwinfoInfo>('iwinfo', 'info', { device: ifname }),
    enabled: !!ifname,
    refetchInterval: STA_POLL_MS,
  });
  const assoc = useQuery({
    queryKey: keys.assoc(ifname ?? ''),
    queryFn: async () => (await read<AssocList>('iwinfo', 'assoclist', { device: ifname })).results,
    enabled: !!ifname,
    refetchInterval: STA_POLL_MS,
  });
  return { info: info.data, ap: assoc.data?.[0] };
}

const GEN: Record<string, string> = { EHT: 'WiFi 7', HE: 'WiFi 6', VHT: 'WiFi 5', HT: 'WiFi 4' };

/** "HE80" -> "WiFi 6 · 80 MHz". */
function wifiMode(htmode: string | undefined): string | undefined {
  const m = /^(EHT|HE|VHT|HT)(\d+)/.exec(htmode ?? '');
  return m ? `${GEN[m[1]!]} · ${m[2]} MHz` : undefined;
}

function signalText(dbm: number | undefined): string | undefined {
  if (dbm == null || dbm === 0) return undefined;
  const label = dbm >= -55 ? 'Excellent' : dbm >= -67 ? 'Good' : dbm >= -75 ? 'Fair' : 'Weak';
  return `${dbm} dBm · ${label}`;
}

const mbps = (kbit: number | undefined) => (kbit ? `${Math.round(kbit / 100) / 10} Mbps` : '—');

/** The joined network, band, signal and link rates, while the repeater is connected. */
function RepeaterLink({ ifname, ssid }: { ifname: string; ssid?: string }) {
  const { info, ap } = useStaLink(ifname);
  if (!info && !ap) return null;
  const band = [info?.band, info?.channel ? `channel ${info.channel}` : undefined, wifiMode(info?.htmode)].filter(Boolean).join(' · ');
  return (
    // Collapsed by default; no `open` prop, so refreshes keep whatever the user chose.
    <details class="group pt-3">
      <summary class="flex cursor-pointer list-none items-center justify-between gap-4 py-1.5 text-sm [&::-webkit-details-marker]:hidden">
        <span class="inline-flex items-center gap-1.5 font-medium">
          <IconChevronRight size={14} class="text-muted transition-transform group-open:rotate-90" />
          WiFi connection
        </span>
        <span class="truncate text-muted">{[info?.band, signalText(ap?.signal ?? info?.signal)].filter(Boolean).join(' · ')}</span>
      </summary>
      <Detail
        rows={[
          ['Network', `“${info?.ssid ?? ssid ?? ''}”`],
          ['Access point', info?.bssid || ap?.mac ? <span class="font-mono text-xs">{info?.bssid ?? ap?.mac}</span> : undefined],
          ['Band', band || undefined],
          ['Signal', signalText(ap?.signal ?? info?.signal)],
          ['Link rate', ap ? `↓ ${mbps(ap.rx.rate)} · ↑ ${mbps(ap.tx.rate)}` : info?.bitrate ? mbps(info.bitrate) : undefined],
          ['Connected for', ap?.connected_time != null ? formatDuration(ap.connected_time) : undefined],
          ['Security', info?.encryption?.description],
        ]}
      />
    </details>
  );
}

const defaultRoute = (i?: InterfaceStatus) => i?.route?.find((r) => r.target === '0.0.0.0' && r.mask === 0);

/**
 * WAN2's live status, laid out like WAN1's card. Shown while
 * multi-WAN is on; Edit opens the multi-WAN editor.
 */
export function Wan2StatusCard({
  m,
  live,
  live6,
  devices,
  mwan3,
  network,
  firewall,
  wireless,
  wan1Online,
}: {
  m: MultiWan;
  live?: InterfaceStatus;
  live6?: InterfaceStatus;
  devices?: DeviceStatusMap;
  mwan3: UciConfig;
  network: UciConfig;
  firewall: UciConfig;
  wireless?: UciConfig;
  /** WAN1 has its connection: a standby repeater is idle meanwhile. */
  wan1Online: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const ifname = live?.l3_device ?? live?.device ?? m.port;
  const dev = devices?.[ifname ?? ''];
  // rx: what WAN2 receives, i.e. downloads.
  const now = useThroughput(ifname).latest;
  const online = !!live?.up && !!defaultRoute(live) && dev?.carrier !== false;
  // The repeater's connection: idle has no carrier (networks disabled; older netui took the link down).
  const sta = devices?.[live?.device ?? STA_DEVICE];
  const linkUp = m.source === 'wifi' ? (sta?.carrier ?? sta?.up) : undefined;
  const state = wan2State(m, online, live?.pending, wan1Online, linkUp);
  const idle = standbyIdle(m, online, wan1Online, linkUp);
  const v4 = live?.['ipv4-address']?.[0];
  const v6 = live6?.['ipv6-address']?.[0] ?? live?.['ipv6-address']?.[0];
  const { label, tone } = WAN2_STATE[state];
  const ssid = `“${m.ssid ?? ''}”`;
  // Standby: the repeater stays disconnected while WAN1 works.
  const note = !m.standby
    ? undefined
    : idle
      ? `On standby: disconnected while WAN1 works. It joins ${ssid} as soon as WAN1 goes down.`
      : online
        ? undefined
        : wan1Online
          ? `Checking ${ssid} reaches the internet before standby. If this stays, check its name and password.`
          : `WAN1 is down: joining ${ssid}.`;
  const via =
    m.source === 'wifi' ? (
      `WiFi “${m.ssid ?? ''}”`
    ) : m.source === 'usb' ? (
      'USB phone or modem'
    ) : (
      <span class="font-mono text-xs">{m.port || '—'}</span>
    );
  const link = m.source === 'port' ? speed(dev) : dev ? (dev.carrier ? 'Connected' : 'Not connected') : undefined;
  return (
    <Card
      title={
        <span class="inline-flex items-center gap-2">
          <IconGlobe size={16} class="text-muted" /> Secondary (WAN2)
        </span>
      }
      actions={
        <>
          <Pill tone={tone}>
            <Dot tone={tone} /> {label}
          </Pill>
          <Button onClick={() => setEditing(true)}>Edit</Button>
        </>
      }
    >
      <div class="grid grid-cols-2 gap-4 pb-4 sm:grid-cols-4">
        <Stat label="IPv4 address" value={v4 ? v4.address : '—'} hint={v4 && `/${v4.mask}`} />
        <Stat label="Gateway" value={defaultRoute(live)?.nexthop ?? '—'} />
        <Stat label="Uptime" value={online && live?.uptime != null ? formatDuration(live.uptime) : '—'} />
        <Stat label="Connection" value={PROTO_LABEL[m.proto] ?? m.proto} />
      </div>
      {note && <p class="pb-3 text-muted">{note}</p>}
      <Detail
        rows={[
          [m.source === 'port' ? 'Port' : 'Via', via],
          ...(m.standby ? [['Standby mode', idle ? 'Waiting for WAN1 to go down' : 'Awake'] as [string, string]] : []),
          ['Link', idle ? 'Disconnected on standby' : link],
          ['MAC address', dev?.macaddr ? <span class="font-mono text-xs">{dev.macaddr}</span> : undefined],
          ['Traffic now', online && now && now.rx != null && now.tx != null ? `↓ ${formatBitrate(now.rx)} · ↑ ${formatBitrate(now.tx)}` : undefined],
          [
            'Received / sent',
            online && dev ? `↓ ${formatBytes(dev.statistics.rx_bytes)} · ↑ ${formatBytes(dev.statistics.tx_bytes)}` : undefined,
          ],
          ['DNS servers', live?.['dns-server']?.length ? live['dns-server'].join(', ') : undefined],
          [
            'IPv6',
            v6 ? (
              <span class="font-mono text-xs">
                {v6.address}/{v6.mask}
              </span>
            ) : (
              'No address'
            ),
          ],
        ]}
      />
      {m.source === 'wifi' && online && ifname && <RepeaterLink ifname={ifname} ssid={m.ssid} />}
      {editing && (
        <Suspense fallback={null}>
          <MultiWanDrawer mwan3={mwan3} network={network} firewall={firewall} wireless={wireless} onClose={() => setEditing(false)} />
        </Suspense>
      )}
    </Card>
  );
}
