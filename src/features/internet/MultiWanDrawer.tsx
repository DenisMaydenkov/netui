// The multi-WAN editor: WAN2's source (port, WiFi repeater, USB tethering),
// its address and the mode. Loaded when it opens.

import { useMemo } from 'preact/hooks';
import { useUci, useWifiScan, useWifiState } from '../../api/queries';
import { useApply } from '../../api/useApply';
import { usePackages } from '../../api/packages';
import type { UciConfig } from '../../api/types';
import { useSwitch } from '../../model/hooks';
import { readMultiWan, type MultiWanMode, type StaSecurity, type Wan2Source } from '../../model/multiwan';
import { multiWanDraft, multiWanOps, needsKey, staSecurityFor, validateMultiWan, wan2Ports, type MultiWanDraft } from '../../model/multiwanEdit';
import { normalizeScan, type Neighbor } from '../../model/rf';
import { BAND_LABEL, frequencyBand, type Band } from '../../model/wifi';
import { sectionsOfType, str } from '../../api/uci';
import { useDraft } from '../../lib/useDraft';
import { Drawer } from '../../components/overlay';
import { IconEthernet, IconGlobe, IconLock, IconPhone, IconRefresh, IconWifi } from '../../components/icons';
import { Banner, Button, Field, FormSection, Spinner, ToggleRow } from '../../components/ui';
import { MODE_TEXT, PLAN } from './MultiWan';
import { InstallAddon } from '../../components/InstallAddon';
import { readMesh } from '../../model/mesh';

const SOURCE_TEXT: Record<Wan2Source, { label: string; hint: string }> = {
  port: { label: 'Ethernet port', hint: 'A second modem or router on a spare port.' },
  wifi: { label: 'WiFi (repeater)', hint: 'Join another WiFi network, like a hotel, café or phone hotspot.' },
  usb: { label: 'USB tethering', hint: 'A phone or mobile hotspot plugged into the USB port.' },
};
const SOURCE_ICON = { port: IconEthernet, wifi: IconWifi, usb: IconPhone };

const SECURITY_LABEL: Record<StaSecurity, string> = {
  none: 'Open (no password)',
  owe: 'Enhanced Open (OWE)',
  psk2: 'WPA2',
  'sae-mixed': 'WPA2/WPA3',
  sae: 'WPA3',
};

/** Radios by band from the wireless config: { radio0: '2g', ... }. */
function radioBands(wireless: UciConfig | undefined): { name: string; band: Band }[] {
  return sectionsOfType(wireless ?? {}, 'wifi-device').flatMap((r) => {
    const band = str(r.band) as Band | undefined;
    return band ? [{ name: r['.name'], band }] : [];
  });
}

/**
 * Nearby networks to join as WAN2. Scans every radio's access point once
 * (scanning briefly takes the radio off-channel), strongest first, one row per
 * network name and band.
 */
function NetworkPicker({ radios, draft, update }: { radios: { name: string; band: Band }[]; draft: MultiWanDraft; update: (p: Partial<MultiWanDraft>) => void }) {
  const live = useWifiState();
  const seen = new Set<string>();
  const aps = live.devices.filter((d) => {
    const phy = d.info?.phy;
    if (!phy || !frequencyBand(d.info?.frequency) || (d.info?.mode ?? 'Master') !== 'Master' || seen.has(phy)) return false;
    seen.add(phy);
    return true;
  });
  const scan = useWifiScan(aps.map((d) => d.ifname));
  const own = new Set(live.devices.map((d) => d.info?.bssid?.toLowerCase()));
  const best = new Map<string, Neighbor>();
  for (const n of scan.results.flatMap((r) => (r.data ? normalizeScan(r.data, r.ifname) : []))) {
    if (!n.ssid || n.mesh || own.has(n.bssid)) continue;
    const k = `${n.ssid}\u0000${n.band}`;
    if (!best.has(k) || best.get(k)!.signal < n.signal) best.set(k, n);
  }
  const found = [...best.values()].sort((a, b) => b.signal - a.signal);
  const pick = (n: Neighbor) => {
    const radio = radios.find((r) => r.band === n.band)?.name;
    const security = staSecurityFor(n.security);
    if (!radio || !security) return;
    update({ ssid: n.ssid!, radio, security, key: security === draft.security && n.ssid === draft.ssid ? draft.key : '' });
  };
  const scanned = scan.results.some((r) => r.data);

  return (
    <div class="space-y-2 py-2">
      <div class="flex items-center justify-between">
        <span class="text-xs text-muted">{scanned ? `${found.length} networks nearby` : 'Find networks in range.'}</span>
        <Button onClick={() => void scan.scan()} disabled={scan.scanning || aps.length === 0}>
          {scan.scanning ? <Spinner /> : <IconRefresh size={14} />} {scan.scanning ? 'Scanning…' : 'Scan'}
        </Button>
      </div>
      {found.length > 0 && (
        <ul class="max-h-64 divide-y divide-line overflow-y-auto rounded-md border border-line">
          {found.map((n) => {
            const usable = !!staSecurityFor(n.security) && radios.some((r) => r.band === n.band);
            const chosen = n.ssid === draft.ssid && radios.find((r) => r.name === draft.radio)?.band === n.band;
            return (
              <li key={n.bssid}>
                <button
                  type="button"
                  class={`flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover disabled:opacity-50 ${chosen ? 'bg-accent-soft' : ''}`}
                  disabled={!usable}
                  onClick={() => pick(n)}
                  title={usable ? undefined : `${n.security} networks are not supported here`}
                >
                  <span class="min-w-0 flex-1 truncate">{n.ssid}</span>
                  {n.security !== 'Open' && <IconLock size={12} class="text-muted" />}
                  <span class="text-xs text-muted">{BAND_LABEL[n.band]}</span>
                  <span class="w-16 text-right font-mono text-xs text-muted">{n.signal} dBm</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function MultiWanDrawer({
  mwan3,
  network,
  firewall,
  wireless,
  onClose,
}: {
  mwan3: UciConfig;
  network: UciConfig;
  firewall: UciConfig;
  wireless?: UciConfig;
  onClose: () => void;
}) {
  const apply = useApply();
  const { sw } = useSwitch();
  const sqm = useUci('sqm');
  const m = useMemo(() => readMultiWan(network, mwan3, wireless), [network, mwan3, wireless]);
  // Unknown (an older router, or still loading): say nothing.
  const addons = usePackages().data?.addons;
  const tether = addons?.usbtether?.installed;
  const pairing = addons?.usbpair?.installed;
  const ports = sw ? wan2Ports(sw, m.port) : [];
  const radios = radioBands(wireless);
  const mesh = wireless ? readMesh(wireless, network) : undefined;
  const meshOn = mesh?.enabled ? mesh.radio : undefined;
  const source = useMemo(
    () => (sw ? multiWanDraft(m, ports.filter((p) => !p.carrier).map((p) => p.name), radios.map((r) => r.name)) : undefined),
    [m, sw],
  );
  const { draft, dirty, update } = useDraft<MultiWanDraft | undefined>(source);
  if (!draft || !sw) return null;
  const errors = validateMultiWan(draft);
  const valid = Object.keys(errors).length === 0;
  const chosen = ports.find((p) => p.name === draft.port);
  const submit = () =>
    void apply.start(multiWanOps(draft, { network, firewall, mwan3, sw, wireless, sqm: sqm.data }), { ...PLAN, onConfirmed: onClose });
  const text = (key: 'address' | 'prefix' | 'gateway' | 'dns', label: string, hint?: string) => (
    <Field label={label} stacked error={errors[key]} hint={hint}>
      {(id) => <input id={id} class="input font-mono" value={draft[key]} onInput={(e) => update({ [key]: e.currentTarget.value.trim() })} />}
    </Field>
  );

  return (
    <Drawer
      title="Second Internet Connection (WAN2)"
      subtitle="Failover or load balancing with mwan3"
      icon={<IconGlobe size={20} />}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={apply.busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={apply.busy || !valid || (m.enabled && !dirty)}>
            Apply Changes
          </Button>
        </>
      }
    >
      <div class="px-5">
        <FormSection title="Source">
          <div role="radiogroup" aria-label="Source" class="grid grid-cols-3 gap-2 py-2">
            {(Object.keys(SOURCE_TEXT) as Wan2Source[]).map((k) => {
              const Icon = SOURCE_ICON[k];
              return (
                <label
                  key={k}
                  class="flex cursor-pointer flex-col items-center gap-1 rounded-md border border-line p-3 text-center has-[:checked]:border-accent has-[:checked]:bg-accent-soft"
                >
                  <input type="radio" name="wan2-source" class="sr-only" checked={draft.source === k} onChange={() => update({ source: k })} />
                  <Icon size={20} />
                  <span class="text-sm">{SOURCE_TEXT[k].label}</span>
                </label>
              );
            })}
          </div>
          <p class="pb-2 text-xs text-muted">{SOURCE_TEXT[draft.source].hint}</p>
        </FormSection>
        {draft.source === 'port' && (
          <FormSection title="Port">
            <Field label="Port" stacked error={errors.port} hint="The port leaves the LAN and becomes an internet port. Plug the second modem or router into it.">
              {(id) => (
                <select id={id} class="input" value={draft.port} onChange={(e) => update({ port: e.currentTarget.value })}>
                  {ports.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                      {p.name === m.port ? ' (WAN2 now)' : p.carrier ? ' (something is plugged in)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {chosen?.carrier && chosen.name !== m.port && (
              <Banner tone="warn" role="status">
                Something is plugged into {chosen.name}. It loses its LAN connection; if that is this computer, use another port.
              </Banner>
            )}
          </FormSection>
        )}
        {draft.source === 'wifi' && (
          <FormSection title="WiFi Network">
            <NetworkPicker radios={radios} draft={draft} update={update} />
            <Field label="Network name" stacked error={errors.ssid}>
              {(id) => <input id={id} class="input" value={draft.ssid} onInput={(e) => update({ ssid: e.currentTarget.value })} />}
            </Field>
            <Field label="Radio" stacked error={errors.radio} hint="This radio’s own WiFi moves to the other network’s channel.">
              {(id) => (
                <select id={id} class="input" value={draft.radio} onChange={(e) => update({ radio: e.currentTarget.value })}>
                  {radios.map((r) => (
                    <option key={r.name} value={r.name}>
                      {BAND_LABEL[r.band]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {meshOn && draft.radio === meshOn && (
              <Banner tone="warn" role="status">
                This radio carries the wireless mesh. Joining another network moves it to that network’s channel, which cuts
                off access points connected through the mesh. Choose another radio if you can.
              </Banner>
            )}
            <Field label="Security" stacked>
              {(id) => (
                <select id={id} class="input" value={draft.security} onChange={(e) => update({ security: e.currentTarget.value as StaSecurity })}>
                  {(Object.keys(SECURITY_LABEL) as StaSecurity[]).map((k) => (
                    <option key={k} value={k}>
                      {SECURITY_LABEL[k]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {needsKey(draft.security) && (
              <Field label="Password" stacked error={errors.key}>
                {(id) => (
                  <input id={id} class="input font-mono" type="password" autocomplete="off" value={draft.key} onInput={(e) => update({ key: e.currentTarget.value })} />
                )}
              </Field>
            )}
          </FormSection>
        )}
        {draft.source === 'usb' && (
          <FormSection title="USB">
            <p class="py-2 text-sm text-muted">
              Plug a phone into the USB port and turn on USB tethering, or plug in a USB mobile hotspot. It connects by itself
              whenever it is plugged in.
            </p>
            {tether === false && (
              <Banner tone="warn" role="status" actions={<InstallAddon addon="usbtether" />}>
                USB tethering needs its drivers: install them first.
              </Banner>
            )}
            {pairing === false && (
              <div class="flex flex-wrap items-center justify-between gap-2 pb-2 text-sm text-muted">
                <span>Does your phone ask you to trust this device? It needs the pairing add-on (about 7.5 MB).</span>
                <InstallAddon addon="usbpair" />
              </div>
            )}
          </FormSection>
        )}
        <FormSection title="Connection">
          <Field label="Connection type" stacked>
            {(id) => (
              <select id={id} class="input" value={draft.proto} onChange={(e) => update({ proto: e.currentTarget.value as 'dhcp' | 'static' })}>
                <option value="dhcp">DHCP (automatic)</option>
                <option value="static">Static IP</option>
              </select>
            )}
          </Field>
          {draft.proto === 'static' && (
            <>
              {text('address', 'IP address')}
              {text('prefix', 'Prefix length', 'For example 24 for 255.255.255.0.')}
              {text('gateway', 'Gateway')}
              {text('dns', 'DNS servers', 'Separate with commas.')}
            </>
          )}
        </FormSection>
        <FormSection title="How to Use It">
          <div role="radiogroup" aria-label="Mode" class="space-y-2 py-2">
            {(Object.keys(MODE_TEXT) as MultiWanMode[]).map((k) => (
              <label key={k} class="flex cursor-pointer items-start gap-3 rounded-md border border-line p-3 has-[:checked]:border-accent">
                <input type="radio" name="mwan-mode" class="mt-1" checked={draft.mode === k} onChange={() => update({ mode: k })} />
                <span>
                  <span class="block">{MODE_TEXT[k].label}</span>
                  <span class="block text-xs text-muted">{MODE_TEXT[k].hint}</span>
                </span>
              </label>
            ))}
          </div>
          {draft.source === 'wifi' && draft.mode === 'failover' && (
            <ToggleRow
              label="Stay idle while WAN1 works"
              hint={`The repeater connects only when WAN1 goes down, and goes idle once WAN1 is back. Switching over takes about a minute, and the WiFi on that radio restarts briefly each time.${
                radios.find((r) => r.name === draft.radio)?.band === '5g'
                  ? ' On 5 GHz, if that network uses a radar (DFS) channel, your 5 GHz WiFi is off for about a minute each time it switches.'
                  : ''
              }`}
              checked={draft.standby}
              onChange={(standby) => update({ standby })}
            />
          )}
          <p class="pb-2 text-xs text-muted">
            Each connection is checked by pinging public DNS servers. IPv6 stays on WAN1.
          </p>
        </FormSection>
      </div>
    </Drawer>
  );
}
