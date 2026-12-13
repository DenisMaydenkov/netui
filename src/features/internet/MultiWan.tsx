import { useState } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import { useMwanStatus, useUci } from '../../api/queries';
import { useApply } from '../../api/useApply';
import type { MwanInterfaceStatus, UciConfig } from '../../api/types';
import { useSwitch } from '../../model/hooks';
import {
  readMultiWan,
  removeMultiWanOps,
  WAN1,
  WAN2,
  type MultiWan,
  type MultiWanMode,
} from '../../model/multiwan';
import { assignedDevices, WAN_CHOICES } from '../../model/wanRules';
import { sectionsOfType, str } from '../../api/uci';
import { Modal } from '../../components/overlay';
import { IconExternal } from '../../components/icons';
import { Banner, Button, Card, Detail, Dot, Pill } from '../../components/ui';
import { usePackages } from '../../api/packages';
import { AddonCard } from '../../components/InstallAddon';

export const MultiWanDrawer = lazy(() => import('./MultiWanDrawer').then((m) => ({ default: m.MultiWanDrawer })));

export const PLAN = { returnTo: '/settings/internet', disruptive: true };

export const MODE_TEXT: Record<MultiWanMode, { label: string; hint: string }> = {
  failover: { label: 'Failover', hint: 'Everything uses WAN1. WAN2 takes over when WAN1 stops answering, and hands back when it recovers.' },
  balance: { label: 'Load balance', hint: 'New connections are spread over both. Sites that care about your address (banking) stay on one; if either fails, the other carries everything.' },
};

export function sourceLabel(m: MultiWan): string {
  if (m.source === 'wifi') return `WiFi: ${m.ssid ?? '?'}`;
  if (m.source === 'usb') return 'USB';
  return m.port ?? '?';
}

function StatusPill({ s }: { s?: MwanInterfaceStatus }) {
  // mwan3 reports an enabled interface without link as "disabled" (tracking paused).
  const status = s?.enabled && !s.up && s.status !== 'connecting' ? 'down' : (s?.status ?? 'unknown');
  const tone = status === 'online' ? 'ok' : status === 'connecting' ? 'warn' : status === 'disabled' || status === 'unknown' ? 'neutral' : 'bad';
  const label =
    status === 'online'
      ? 'Online'
      : status === 'offline'
        ? 'Offline'
        : status === 'down'
          ? 'No connection'
          : status === 'connecting'
            ? 'Connecting'
            : status === 'disabled'
              ? 'Off'
              : 'Not tracked';
  return (
    <span class="inline-flex items-center gap-1.5">
      {tone !== 'neutral' && <Dot tone={tone} />}
      {label}
    </span>
  );
}


/** Devices with a connection of their own (Clients › device › Internet connection). */
function AssignedDevices({ mwan3, dhcp }: { mwan3: UciConfig; dhcp?: UciConfig }) {
  const devices = assignedDevices(mwan3);
  if (!devices.length) {
    return <p class="pt-2 text-xs text-muted">Choose a device’s connection in Clients › the device › Settings.</p>;
  }
  const names = new Map<string, string>();
  for (const h of sectionsOfType(dhcp ?? {}, 'host')) {
    const name = str(h.name);
    const macs = Array.isArray(h.mac) ? h.mac : typeof h.mac === 'string' ? h.mac.split(/\s+/) : [];
    if (name) for (const mac of macs) names.set(mac.toLowerCase(), name);
  }
  return (
    <div class="pt-3">
      <p class="pb-1 text-xs font-medium">Devices with their own connection</p>
      <ul class="divide-y divide-line text-sm">
        {devices.map((d) => (
          <li key={d.section} class="flex justify-between py-1.5">
            <span class="truncate">{names.get(d.mac) ?? d.ip ?? d.mac}</span>
            <span class="text-muted">{WAN_CHOICES[d.choice].label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * WAN2 with mwan3. Shows the live state of both connections; set up, edit and
 * remove go through the apply flow (the port change moves LAN membership).
 */
export function MultiWanCard({ network, firewall }: { network: UciConfig; firewall?: UciConfig }) {
  const apply = useApply();
  const mwan3 = useUci('mwan3');
  const wireless = useUci('wireless');
  const dhcp = useUci('dhcp');
  const sqm = useUci('sqm');
  const status = useMwanStatus(!!mwan3.data);
  const packages = usePackages();
  const tailscale = packages.data?.addons.tailscale?.installed;
  // mwan3's config outlives the package (removing a package keeps its config):
  // without the package nothing would act on WAN2.
  const mwanMissing = packages.data?.addons.multiwan?.installed === false;
  const { sw } = useSwitch();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);

  if (mwan3.isPending) return null;
  if (!mwan3.data || !firewall || mwanMissing) {
    return (
      <AddonCard addon="multiwan" title="Multi-WAN">Add a second internet connection for failover or load balancing.</AddonCard>
    );
  }
  const m = readMultiWan(network, mwan3.data, wireless.data);
  if (!m.supported) {
    return (
      <Card title="Multi-WAN">
        <p class="text-muted">
          mwan3 has a custom setup here, so netui leaves it alone.{' '}
          <a class="inline-flex items-center gap-1 text-accent hover:underline" href="/cgi-bin/luci/admin/network/mwan3" target="_blank" rel="noreferrer">
            Manage it in LuCI <IconExternal size={12} />
          </a>
        </p>
      </Card>
    );
  }
  const live = status.data?.interfaces;

  return (
    <Card
      title="Multi-WAN"
      actions={
        m.enabled ? (
          <>
            <Button onClick={() => setRemoving(true)} disabled={apply.busy}>
              Remove WAN2
            </Button>
            <Button onClick={() => setEditing(true)} disabled={apply.busy}>
              Edit
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => setEditing(true)} disabled={apply.busy || !sw}>
            Add WAN2
          </Button>
        )
      }
    >
      {m.enabled ? (
        <Detail
          rows={[
            ['Mode', m.mode === 'custom' ? <Pill>Custom policy</Pill> : MODE_TEXT[m.mode].label],
            ['WAN1', <StatusPill s={live?.[WAN1]} />],
            [
              `WAN2 (${sourceLabel(m)})`,
              // On standby WAN2 waits while WAN1 works: not a lost connection.
              (m.standby && live?.[WAN1]?.status === 'online' && live?.[WAN2]?.status !== 'online') ? (
                <span class="inline-flex items-center gap-1.5">
                  <Dot tone="warn" />
                  Standby
                </span>
              ) : (
                <StatusPill s={live?.[WAN2]} />
              ),
            ],
          ]}
        />
      ) : null}
      {m.enabled && <AssignedDevices mwan3={mwan3.data} dhcp={dhcp.data} />}
      {tailscale && (
        // Tailscale's own firewall rules (nftables mode, the package's default)
        // make mwan3's iptables refuse the mangle table: mwan3 then marks
        // nothing ("table `mangle' is incompatible", seen on the bench gateway).
        // Its iptables mode needs the iptables NAT modules for MASQUERADE.
        <Banner tone="warn" role="status">
          Tailscale is installed. With its standard firewall mode, multi-WAN cannot switch connections. To use both, over
          ssh: install the packages <code class="font-mono text-xs">kmod-ipt-nat</code> and{' '}
          <code class="font-mono text-xs">kmod-ipt-nat6</code>, run{' '}
          <code class="font-mono text-xs">uci set tailscale.settings.fw_mode=iptables; uci commit tailscale</code>, then
          restart the router.
        </Banner>
      )}
      {m.enabled ? null : (
        <p class="text-muted">
          Add a second internet connection: a spare port, another WiFi network (repeater) or a phone over USB. netui keeps
          you online through it when the primary one fails, or spreads traffic over both.
        </p>
      )}
      {editing && (
        <Suspense fallback={null}>
          <MultiWanDrawer mwan3={mwan3.data} network={network} firewall={firewall} wireless={wireless.data} onClose={() => setEditing(false)} />
        </Suspense>
      )}
      {removing && sw && (
        <Modal
          title="Remove WAN2?"
          onClose={() => setRemoving(false)}
          footer={
            <>
              <Button onClick={() => setRemoving(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  setRemoving(false);
                  void apply.start(removeMultiWanOps({ network, firewall, mwan3: mwan3.data!, sw, wireless: wireless.data, sqm: sqm.data }), PLAN);
                }}
              >
                Remove
              </Button>
            </>
          }
        >
          <p class="text-muted">
            Only WAN1 carries traffic afterwards
            {m.source === 'port' ? `, and ${m.port} goes back to being a LAN port` : m.source === 'wifi' ? `, and the router leaves ${m.ssid}` : ''}.
            {assignedDevices(mwan3.data!).length > 0 && ' Devices with their own connection go back to automatic.'}
          </p>
        </Modal>
      )}
    </Card>
  );
}
