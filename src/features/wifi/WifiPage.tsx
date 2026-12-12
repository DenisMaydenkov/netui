import { useMemo, useState } from 'preact/hooks';
import { useManagedDevices, useUci } from '../../api/queries';
import { andList } from '../../lib/format';
import { usePackages } from '../../api/packages';
import { useApply } from '../../api/useApply';
import { useApBroadcasts, useClients, useNetworks } from '../../model/hooks';
import { networkLabel } from '../../model/network';
import {
  SECURITY_LABEL,
  bssTransitionBlock,
  bssTransitionOffOps,
  isolatedNetworks,
  offChannel,
  offChannelReason,
  type BssTransitionBlock,
  type Radio,
  type Wlan,
} from '../../model/wifi';
import type { Client } from '../../model/clients';
import { IconLock, IconPlus, IconQr, IconWifi, SignalBars } from '../../components/icons';
import { Banner, Button, Card, Dot, Empty, Meter, Page, Pill, Spinner } from '../../components/ui';
import { WIFI_PLAN, WlanForm } from './WlanForm';
import { RadioForm, pct, useChannelLoad } from './RadioForm';
import { ScheduleCard } from './Schedule';
import { MeshCard } from './Mesh';
import { SteeringCard } from './Steering';
import { ShareWifi } from './ShareWifi';

type Selection =
  | { kind: 'wlan'; id: string }
  | { kind: 'new' }
  | { kind: 'radio'; section: string }
  | { kind: 'schedule'; id: string }
  | null;

/** WiFi experience from the average client signal. */
function experience(dbms: number[]): { dbm: number; label: string } | undefined {
  if (!dbms.length) return undefined;
  const dbm = Math.round(dbms.reduce((a, b) => a + b, 0) / dbms.length);
  const label = dbm >= -60 ? 'Excellent' : dbm >= -70 ? 'Good' : dbm >= -80 ? 'Fair' : 'Poor';
  return { dbm, label };
}

function RadioRow({
  radio,
  clients,
  selected,
  onSelect,
}: {
  radio: Radio;
  clients: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const load = useChannelLoad(radio);
  const noise = load?.noise ?? radio.live?.noise;
  const width = radio.htmode?.replace(/^[A-Z]+/, '');
  return (
    <tr data-clickable aria-selected={selected} onClick={onSelect}>
      <td class="font-medium">{radio.bandLabel}</td>
      <td>
        <span class="inline-flex items-center gap-1.5">
          <Dot tone={!radio.enabled ? 'neutral' : radio.live ? 'ok' : 'warn'} />
          {!radio.enabled ? 'Off' : radio.live ? 'On' : 'Idle'}
        </span>
      </td>
      <td>
        {offChannel(radio) ? (
          <span title={offChannelReason(radio)}>{offChannel(radio)}*</span>
        ) : radio.channel === 'auto' ? (
          'Auto'
        ) : (
          radio.channel
        )}
        {radio.live?.channel && radio.channel === 'auto' && <span class="text-muted"> ({radio.live.channel})</span>}
      </td>
      <td>{width ? `${width} MHz` : '—'}</td>
      <td>
        {radio.txpower !== undefined ? `${radio.txpower} dBm` : 'Auto'}
        {radio.txpower === undefined && radio.live?.txpower !== undefined && (
          <span class="text-muted"> ({radio.live.txpower} dBm)</span>
        )}
      </td>
      <td class="min-w-28">
        {load ? (
          <div class="flex items-center gap-2" title="Share of time the channel was busy">
            <div class="w-16">
              <Meter value={load.busy} tone={load.busy > 0.7 ? 'bad' : load.busy > 0.4 ? 'warn' : 'ok'} />
            </div>
            <span class="tabular-nums">{pct(load.busy)}</span>
          </div>
        ) : (
          <span class="text-faint">—</span>
        )}
      </td>
      <td class="tabular-nums">{noise ? `${noise} dBm` : '—'}</td>
      <td class="tabular-nums">{clients}</td>
      <td>{radio.country ?? '—'}</td>
    </tr>
  );
}

export function WifiPage() {
  const { clients, wifi, wirelessError, firewall } = useClients();
  // Access points that broadcast this router's WiFi: monitored ones keep their own.
  const all = useManagedDevices().data;
  const devices = useMemo(() => all?.filter((d) => !d.monitor), [all]);
  const aps = !!devices?.length;
  const broadcasts = useApBroadcasts(devices);
  const { networks } = useNetworks();
  const wireless = useUci('wireless').data;
  const [sel, setSel] = useState<Selection>(null);
  const [share, setShare] = useState<string | null>(null);
  const apply = useApply();
  const basicWifi = usePackages().data?.addons.mesh?.installed === false;
  const blocked = basicWifi && wireless ? bssTransitionBlock(wireless) : undefined;

  const networkIds = useMemo(() => (networks ?? []).map((n) => n.id), [networks]);
  const isolated = useMemo(() => isolatedNetworks(networkIds, firewall.data), [networkIds, firewall.data]);
  const wlans = wifi?.wlans ?? [];
  const radios = wifi?.radios ?? [];
  // This router's own interfaces only: an access point's ifnames (phy1-ap0, ...) can repeat the router's.
  const onIfaces = (ifnames: (string | undefined)[]) => (c: Client) =>
    !!c.wireless && !c.wireless.ap && ifnames.includes(c.wireless.ifname);
  // A network's clients include those on access points broadcasting it.
  const wlanClients = (w: Wlan) =>
    clients.filter((c) => onIfaces(w.members.map((m) => m.ifname))(c) || (!!c.wireless?.ap && c.wireless.ssid === w.ssid));
  const radioClients = (r: Radio) =>
    clients.filter(onIfaces(wlans.flatMap((w) => w.members.filter((m) => m.radio === r.section).map((m) => m.ifname)))).length;

  const current = sel?.kind === 'wlan' ? wlans.find((w) => w.id === sel.id) : undefined;
  const radio = sel?.kind === 'radio' ? radios.find((r) => r.section === sel.section) : undefined;
  const sharing = wlans.find((w) => w.id === share);

  if (wirelessError) {
    return (
      <Page title="WiFi">
        <Card>
          <Empty>
            This router has no wireless configuration.
            <br />
            <span class="text-xs">({wirelessError.message})</span>
          </Empty>
        </Card>
      </Page>
    );
  }

  return (
    <Page
      title="WiFi"
      subtitle={aps ? 'Wireless networks broadcast by this router and its access points' : 'Wireless networks broadcast by this router'}
      actions={
        <Button variant="primary" onClick={() => setSel({ kind: 'new' })} disabled={!wifi}>
          <IconPlus size={14} /> Create New
        </Button>
      }
    >
      <div class="space-y-4">
        {blocked && (
          <Banner
            tone="bad"
            actions={
              <Button disabled={apply.busy} onClick={() => void apply.start(bssTransitionOffOps(wireless!), WIFI_PLAN)}>
                Turn it off
              </Button>
            }
          >
            <BlockedText block={blocked} radios={radios} />
          </Banner>
        )}
        <Card flush>
          {!wifi ? (
            <div class="flex justify-center py-10">
              <Spinner />
            </div>
          ) : wlans.length === 0 ? (
            <Empty>No WiFi networks yet.</Empty>
          ) : (
            <div class="overflow-x-auto">
              <table class="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Network</th>
                    <th>Bands</th>
                    <th>Security</th>
                    <th>Clients</th>
                    <th>Experience</th>
                    <th>
                      <span class="sr-only">Share</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {wlans.map((w) => {
                    const live = w.members.some((m) => m.ifname);
                    const onAps = broadcasts.ssids.get(w.ssid) ?? [];
                    const cs = wlanClients(w);
                    const exp = experience(cs.map((c) => c.wireless!.signal));
                    return (
                      <tr
                        key={w.id}
                        data-clickable
                        aria-selected={sel?.kind === 'wlan' && sel.id === w.id}
                        onClick={() => setSel({ kind: 'wlan', id: w.id })}
                      >
                        <td>
                          <span class="flex items-center gap-2.5 font-medium">
                            <IconWifi size={16} class={w.enabled && !w.radioOff ? 'text-accent' : 'text-faint'} />
                            {w.ssid || <span class="text-muted">(no name)</span>}
                            {w.isolate && isolated.includes(w.network[0] ?? '') && <Pill tone="accent">Guest</Pill>}
                            {w.apsOnly && <Pill>Access points only</Pill>}
                            {w.hidden && <Pill>Hidden</Pill>}
                          </span>
                        </td>
                        <td>
                          <WlanStatus wlan={w} live={live} onAps={onAps} aps={aps} known={broadcasts.known} />
                        </td>
                        <td>{w.network.map(networkLabel).join(', ') || '—'}</td>
                        <td>
                          <span class="flex gap-1">
                            {w.members.map((m) => (
                              <Pill key={m.section} tone={m.ifname ? 'accent' : 'neutral'}>
                                {m.bandLabel}
                              </Pill>
                            ))}
                          </span>
                        </td>
                        <td>
                          <span class="inline-flex items-center gap-1.5 text-muted">
                            {w.security !== 'none' && <IconLock size={13} />}
                            {SECURITY_LABEL[w.security]}
                          </span>
                        </td>
                        <td class="tabular-nums">{cs.length}</td>
                        <td>
                          {exp ? (
                            <span class="inline-flex items-center gap-1.5" title={`Average signal ${exp.dbm} dBm`}>
                              <SignalBars dbm={exp.dbm} />
                              {exp.label}
                            </span>
                          ) : (
                            <span class="text-faint">—</span>
                          )}
                        </td>
                        <td class="text-right">
                          <button
                            type="button"
                            aria-label={`Share ${w.ssid}`}
                            class="rounded p-1 text-muted hover:bg-hover hover:text-fg"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShare(w.id);
                            }}
                          >
                            <IconQr size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Radios" flush>
          {radios.length === 0 ? (
            <Empty>
              {!wifi ? (
                <Spinner />
              ) : aps ? (
                'This router has no WiFi radios. The WiFi networks above are broadcast by your access points.'
              ) : (
                'This router has no WiFi radios. Adopt an access point under Devices to broadcast WiFi.'
              )}
            </Empty>
          ) : (
            <div class="overflow-x-auto">
              <table class="table">
                <thead>
                  <tr>
                    <th>Band</th>
                    <th>Status</th>
                    <th>Channel</th>
                    <th>Width</th>
                    <th>Tx power</th>
                    <th>Utilization</th>
                    <th>Noise</th>
                    <th>Clients</th>
                    <th>Country</th>
                  </tr>
                </thead>
                <tbody>
                  {radios.map((r) => (
                    <RadioRow
                      key={r.section}
                      radio={r}
                      clients={radioClients(r)}
                      selected={sel?.kind === 'radio' && sel.section === r.section}
                      onSelect={() => setSel({ kind: 'radio', section: r.section })}
                    />
                  ))}
                </tbody>
              </table>
              {radios
                .filter((r) => offChannel(r))
                .map((r) => (
                  <p key={r.section} class="px-4 py-2 text-xs text-muted">
                    * {radios.filter((x) => offChannel(x)).length > 1 ? `${r.bandLabel}: ` : ''}
                    {offChannelReason(r)}
                  </p>
                ))}
            </div>
          )}
        </Card>

        <MeshCard />

        <SteeringCard />

        <ScheduleCard
          sel={sel?.kind === 'schedule' ? sel.id : null}
          setSel={(id) => setSel(id === null ? null : { kind: 'schedule', id })}
        />
      </div>

      {wireless && sel?.kind === 'new' && (
        <WlanForm
          wlans={wlans}
          radios={radios}
          aps={aps}
          networks={networkIds}
          isolated={isolated}
          wireless={wireless}
          onClose={() => setSel(null)}
        />
      )}
      {wireless && current && (
        <WlanForm
          key={current.id}
          wlan={current}
          wlans={wlans}
          radios={radios}
          aps={aps}
          networks={networkIds}
          isolated={isolated}
          wireless={wireless}
          onClose={() => setSel(null)}
        />
      )}
      {wireless && radio && (
        <RadioForm
          key={radio.section}
          radio={radio}
          wireless={wireless}
          clients={radioClients(radio)}
          onClose={() => setSel(null)}
        />
      )}
      {sharing && <ShareWifi wlan={sharing} onClose={() => setShare(null)} />}
    </Page>
  );
}

/**
 * Whether a WiFi is on the air: on this router (its live interfaces) and on
 * access points (their live radios).
 */
function WlanStatus({ wlan: w, live, onAps, aps, known }: { wlan: Wlan; live: boolean; onAps: string[]; aps: boolean; known: boolean }) {
  const here = !w.apsOnly;
  const apText = onAps.length === 1 ? onAps[0]! : `${onAps.length} access points`;
  let tone: 'neutral' | 'ok' | 'warn' = 'warn';
  let text: string;
  if (!w.enabled) {
    tone = 'neutral';
    text = 'Disabled';
  } else if (!here) {
    if (onAps.length) {
      tone = 'ok';
      text = `On ${apText}`;
    } else if (!known) {
      // Still loading, an access point did not answer, or this login cannot ask them.
      tone = 'neutral';
      text = 'On access points';
    } else text = aps ? 'Not running on any access point' : 'No access points';
  } else if (live) {
    tone = 'ok';
    text = 'Broadcasting';
  } else text = w.radioOff ? 'Radio off' : 'Not running';
  return (
    <span class="inline-flex flex-col">
      <span class="inline-flex items-center gap-1.5">
        <Dot tone={tone} />
        {text}
      </span>
      {here && w.enabled && onAps.length > 0 && <span class="text-xs text-muted">and on {apText}</span>}
    </span>
  );
}

const quoted = (xs: string[]) => andList(xs.map((x) => `"${x}"`));

/** Why WiFi is down under the basic WiFi package, naming every network it takes with it. */
function BlockedText({ block, radios }: { block: BssTransitionBlock; radios: Radio[] }) {
  const bands = radios.filter((r) => block.radios.includes(r.section)).map((r) => r.bandLabel);
  const many = bands.length > 1;
  return (
    <>
      {quoted(block.ssids)} {block.ssids.length > 1 ? 'have' : 'has'} BSS transition (802.11v) on, which this router's basic WiFi
      package does not support, so no WiFi on the {andList(bands)} radio{many ? 's' : ''} can start
      {block.others.length > 0 && <>, {quoted(block.others)} included</>}. Turn it off, or install the full WiFi package in System,
      Add-ons.
    </>
  );
}
