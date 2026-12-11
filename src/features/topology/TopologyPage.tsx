import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Link } from 'wouter-preact';
import {
  firstError,
  useDeviceLinks,
  useUci,
  useDeviceRadios,
  useInterfaces,
  useManagedDevices,
  useSystemBoard,
  useSystemInfo,
} from '../../api/queries';
import { uplinkLabel, uplinkOf } from '../../model/mesh';
import type { ManagedDevice } from '../../api/types';
import { useClients, useSwitch } from '../../model/hooks';
import { findUplink, lanUplink, networkLabel, normalizeSystem, wanNetworks } from '../../model/network';
import { buildTopology, clientsOfAp, type TopoClient, type TopoRadio } from '../../model/topology';
import { formatDuration } from '../../lib/format';
import { IconAccessPoint, IconEthernet, IconGlobe, IconRouter, IconWifi, SignalBars } from '../../components/icons';
import { PortPanel, PortTile } from '../../components/PortTile';
import { Dot, LoadError, Page, Pill, Spinner, cx } from '../../components/ui';

// Topology, drawn like the dashboard's connection card: round nodes with a
// status dot, curved links between them, and dashes running along a link
// while it carries devices. Internet -> gateway -> one lane per branch (the
// wired ports, each radio, each access point) with its devices as chips.
// Left to right on a wide screen, a tree down the left edge on a narrow one.
// The links are measured from the laid-out nodes (data-node), so the layout
// stays plain HTML.

type Tone = 'up' | 'down' | 'off';

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** A round node; `node` names it for the links. */
function Bead({
  node,
  icon,
  tone,
  main,
  size = 'md',
}: {
  node: string;
  icon: ComponentChildren;
  tone: Tone;
  main?: boolean;
  size?: 'md' | 'lg';
}) {
  return (
    <span
      data-node={node}
      class={cx(
        'relative grid shrink-0 place-items-center rounded-full border bg-surface transition-colors',
        size === 'lg' ? 'size-14' : 'size-11',
        main ? 'border-accent text-accent' : tone === 'off' ? 'border-line text-faint' : 'border-line-strong text-fg/75',
      )}
    >
      {icon}
      <span
        class={cx(
          'absolute -top-0.5 -right-0.5 size-3 rounded-full ring-2 ring-surface',
          tone === 'up' ? 'bg-ok' : tone === 'down' ? 'bg-bad' : 'bg-faint',
        )}
      />
    </span>
  );
}

function ClientChip({ c }: { c: TopoClient }) {
  return (
    <Link
      href={`/clients/${c.mac}`}
      title={[c.name, c.ip, c.port && (c.port === 'mesh' ? 'through the mesh' : `port ${c.port}`), c.ssid].filter(Boolean).join(' · ')}
      class="inline-flex h-8 max-w-60 items-center gap-1.5 rounded-full border border-line bg-subtle pr-3 pl-2.5 transition-colors hover:border-accent hover:text-accent"
    >
      {c.signal != null ? <SignalBars dbm={c.signal} /> : <IconEthernet size={13} class="shrink-0 text-muted" />}
      <span class="truncate">{c.name}</span>
      {c.port && <span class="shrink-0 font-mono text-[11px] text-muted">{c.port}</span>}
    </Link>
  );
}

function Chips({ clients, empty = 'No devices connected.' }: { clients: TopoClient[]; empty?: string }) {
  if (clients.length === 0) return <p class="text-xs text-faint">{empty}</p>;
  return (
    <ul class="flex flex-wrap gap-1.5">
      {clients.map((c) => (
        <li key={c.mac}>
          <ClientChip c={c} />
        </li>
      ))}
    </ul>
  );
}

/** One branch off the gateway: its node on the line, a card with what hangs off it. */
function Lane({
  node,
  icon,
  tone,
  title,
  href,
  label,
  meta,
  count,
  extra,
  children,
}: {
  node: string;
  icon: ComponentChildren;
  tone: Tone;
  title: ComponentChildren;
  href?: string;
  label?: string;
  meta?: ComponentChildren;
  count?: ComponentChildren;
  extra?: ComponentChildren;
  children?: ComponentChildren;
}) {
  return (
    <div class="flex items-start gap-3">
      <div class="pt-2.5">
        <Bead node={node} icon={icon} tone={tone} />
      </div>
      <section class="min-w-0 flex-1 rounded-lg border border-line bg-surface p-4 shadow-card">
        <header class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div class="min-w-0">
            {href ? (
              <Link href={href} aria-label={label} class="font-semibold hover:text-accent">
                {title}
              </Link>
            ) : (
              <span class="font-semibold">{title}</span>
            )}
            {meta && <span class="ml-2 text-xs text-muted">{meta}</span>}
          </div>
          {count != null && <span class="text-xs text-muted tabular-nums">{count}</span>}
        </header>
        {extra && <div class="mt-2.5">{extra}</div>}
        {children && <div class="mt-3">{children}</div>}
      </section>
    </div>
  );
}

function Ssids({ ssids, empty }: { ssids: string[]; empty: string }) {
  if (ssids.length === 0) return <p class="text-xs text-faint">{empty}</p>;
  return (
    <div class="flex flex-wrap gap-1">
      {ssids.map((s) => (
        <Pill key={s} tone="accent">
          {s}
        </Pill>
      ))}
    </div>
  );
}

function RadioLane({ r }: { r: TopoRadio }) {
  return (
    <Lane
      node={`radio:${r.section}`}
      icon={<IconWifi size={18} />}
      tone={r.enabled ? 'up' : 'off'}
      title={`${r.band} radio`}
      href="/settings/wifi"
      label={`${r.band} radio settings`}
      meta={r.enabled ? [r.channel && `Channel ${r.channel}`, r.width].filter(Boolean).join(' · ') : 'Disabled'}
      count={plural(r.clients.length, 'device')}
      extra={<Ssids ssids={r.ssids} empty="No WiFi network on this radio." />}
    >
      <Chips clients={r.clients} />
    </Lane>
  );
}

/** An adopted access point: its WiFi, how it is connected, and the devices on it. */
function AccessPointLane({ d, clients }: { d: ManagedDevice; clients: TopoClient[] }) {
  const radios = useDeviceRadios(d.mac, d.online);
  const links = useDeviceLinks(d.mac, d.online);
  const uplink = uplinkOf(links.data, radios.data);
  const ssids = [
    ...new Set(
      (radios.data ?? [])
        .filter((r) => !r.mesh)
        .map((r) => r.info.ssid)
        .filter((s): s is string => !!s),
    ),
  ];
  return (
    <Lane
      node={`ap:${d.mac}`}
      icon={<IconAccessPoint size={18} />}
      tone={d.online ? 'up' : 'down'}
      title={d.name}
      href={`/devices/${d.mac}`}
      label={`${d.name} details`}
      meta={d.online && uplink.kind !== 'unknown' ? uplinkLabel(uplink) : [d.model, d.ip].filter(Boolean).join(' · ')}
      count={d.online ? plural(clients.length, 'device') : <span class="text-bad">Offline</span>}
      extra={d.online ? <Ssids ssids={ssids} empty="No WiFi broadcasting." /> : <p class="text-xs text-faint">Not reachable.</p>}
    >
      {d.online && <Chips clients={clients} />}
    </Lane>
  );
}

// ---------------------------------------------------------------------------
// The links, measured from the nodes once they are laid out.

type Wire = { from: string; to: string; up: boolean; busy: boolean; color: string };
type Pt = { x: number; y: number };

/**
 * Left to right: a straight trunk of `trunk` px (clear of the node's label),
 * then an S into the next node. Down the left edge: an elbow into the node.
 */
export function wirePath(s: Pt, t: Pt, across: boolean, trunk = 0): string {
  if (across) {
    const x0 = Math.min(s.x + trunk, t.x);
    const mx = (x0 + t.x) / 2;
    return `M${s.x},${s.y}H${x0}C${mx},${s.y} ${mx},${t.y} ${t.x},${t.y}`;
  }
  if (Math.abs(t.x - s.x) < 1) return `M${s.x},${s.y}V${t.y}`;
  const r = Math.min(14, Math.abs(t.y - s.y), Math.abs(t.x - s.x));
  const dir = t.x > s.x ? 1 : -1;
  return `M${s.x},${s.y}V${t.y - r}Q${s.x},${t.y} ${s.x + dir * r},${t.y}H${t.x}`;
}

function useWires(box: { current: HTMLDivElement | null }, wires: Wire[]) {
  const [paths, setPaths] = useState<(Wire & { d: string })[]>([]);
  const key = wires.map((w) => `${w.from}>${w.to}:${+w.up}${+w.busy}`).join('|');
  const latest = useRef(wires);
  latest.current = wires;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const base = el.getBoundingClientRect();
      const at = (id: string): (Pt & { r: number }) | undefined => {
        const n = el.querySelector(`[data-node="${id}"]`);
        if (!n) return undefined;
        const r = n.getBoundingClientRect();
        return { x: r.left - base.left + r.width / 2, y: r.top - base.top + r.height / 2, r: r.width / 2 };
      };
      const i = at('internet');
      const g = at('gateway');
      const across = !!i && !!g && g.x - i.x > 24;
      setPaths(
        latest.current.flatMap((w) => {
          const s = at(w.from);
          const t = at(w.to);
          if (!s || !t) return [];
          // Left to right, a link leaves a node's right edge and enters the next one's left edge.
          const from = across ? { x: s.x + s.r, y: s.y } : s;
          const to = across ? { x: t.x - t.r, y: t.y } : t;
          // The gateway's branches share a trunk past the edge of its label.
          return [{ ...w, d: wirePath(from, to, across, w.from === 'gateway' ? 52 : 0) }];
        }),
      );
    };
    draw();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(draw) : undefined;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [key]);
  return paths;
}

// ---------------------------------------------------------------------------

export function TopologyPage() {
  const ifaces = useInterfaces();
  const board = useSystemBoard();
  const info = useSystemInfo();
  const { sw, error: swError } = useSwitch();
  const { clients, wifi } = useClients();
  const aps = useManagedDevices();
  // An access point reaches the internet through a LAN network (another router's).
  const firewall = useUci('firewall');

  const topo = useMemo(() => {
    const viaLan = ifaces.data ? lanUplink(ifaces.data, wanNetworks(firewall.data)) : undefined;
    return buildTopology({
      system: board.data && info.data ? normalizeSystem(board.data, info.data) : undefined,
      uplink: viaLan ?? (ifaces.data ? findUplink(ifaces.data) : undefined),
      viaLan: !!viaLan,
      sw,
      wifi,
      clients,
    });
  }, [board.data, info.data, ifaces.data, firewall.data, sw, wifi, clients]);

  const apList = useMemo(() => (aps.data ?? []).map((d) => ({ d, clients: clientsOfAp(clients, d.mac) })), [aps.data, clients]);

  const loading = !board.data || !ifaces.data;
  const wiredCount = topo.wired.reduce((n, g) => n + g.clients.length, 0);
  const { internet, gateway } = topo;

  const box = useRef<HTMLDivElement>(null);
  const wires = useWires(
    box,
    loading
      ? []
      : [
          { from: 'internet', to: 'gateway', up: internet.online, busy: internet.online, color: 'var(--accent)' },
          { from: 'gateway', to: 'wired', up: true, busy: wiredCount > 0, color: 'var(--live)' },
          ...topo.radios.map((r) => ({
            from: 'gateway',
            to: `radio:${r.section}`,
            up: r.enabled,
            busy: r.enabled && r.clients.length > 0,
            color: 'var(--live)',
          })),
          ...apList.map(({ d, clients: cs }) => ({
            from: 'gateway',
            to: `ap:${d.mac}`,
            up: d.online,
            busy: d.online && cs.length > 0,
            color: 'var(--live)',
          })),
          ...(topo.otherWireless.length ? [{ from: 'gateway', to: 'other', up: true, busy: true, color: 'var(--live)' }] : []),
        ],
  );

  const internetLine = internet.online
    ? `${internet.viaLan && internet.iface ? `Through the ${networkLabel(internet.iface)} · ` : ''}${internet.address ?? ''}${internet.gateway ? ` via ${internet.gateway}` : ''}`
    : internet.iface
      ? `No connection on ${internet.iface.toUpperCase()}`
      : 'No uplink configured';

  return (
    <Page title="Topology" subtitle="How the internet reaches every device: the gateway, its ports and radios, and the access points">
      <LoadError error={firstError(ifaces, board, info) ?? swError} />
      {loading ? (
        <div class="flex justify-center p-10">
          <Spinner />
        </div>
      ) : (
        <div ref={box} class="relative">
          <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" fill="none" stroke-width="2" aria-hidden="true">
            {wires.map((w) => (
              <g key={`${w.from}>${w.to}`}>
                <path d={w.d} stroke={w.up ? 'var(--line-strong)' : 'var(--faint)'} stroke-dasharray={w.up ? undefined : '4 5'} />
                {w.busy && <path d={w.d} stroke={w.color} class="flow" />}
              </g>
            ))}
          </svg>

          <div class="relative grid grid-cols-1 gap-y-6 lg:grid-cols-[9.5rem_11.5rem_minmax(0,1fr)] lg:gap-x-20">
            <Link
              href="/settings/internet"
              aria-label="Internet settings"
              class="group flex items-center gap-3 self-center lg:flex-col lg:text-center"
            >
              <Bead node="internet" icon={<IconGlobe size={22} />} tone={internet.online ? 'up' : 'down'} size="lg" />
              <span class="min-w-0 lg:max-w-36">
                <span class="block font-semibold group-hover:text-accent">Internet</span>
                <span class={cx('inline-flex items-center gap-1.5 text-xs font-medium', internet.online ? 'text-ok' : 'text-bad')}>
                  <Dot tone={internet.online ? 'ok' : 'bad'} pulse={internet.online} />
                  <span>{internet.online ? 'Online' : 'Offline'}</span>
                </span>
                <span class="block text-xs break-words text-muted">{internetLine}</span>
              </span>
            </Link>

            <Link href="/" aria-label="Gateway dashboard" class="group flex items-center gap-3 self-center lg:flex-col lg:text-center">
              <Bead node="gateway" icon={<IconRouter size={24} />} tone="up" main size="lg" />
              <span class="min-w-0 lg:max-w-36">
                <span class="block font-semibold group-hover:text-accent">{gateway.name ?? 'Gateway'}</span>
                <span class="block text-xs text-muted">
                  {[gateway.model, gateway.firmware && `OpenWrt ${gateway.firmware}`].filter(Boolean).join(' · ')}
                </span>
                {gateway.uptime != null && <span class="block text-xs text-muted">Up {formatDuration(gateway.uptime)}</span>}
              </span>
            </Link>

            <div class="flex flex-col gap-4 pl-6 lg:pl-0">
              <Lane
                node="wired"
                icon={<IconEthernet size={18} />}
                tone={topo.ports.some((p) => p.carrier) || wiredCount > 0 ? 'up' : 'off'}
                title="Wired"
                meta={topo.ports.length ? `${topo.ports.filter((p) => p.carrier).length} of ${topo.ports.length} ports linked` : undefined}
                count={plural(wiredCount, 'device')}
                extra={
                  topo.ports.length > 0 ? (
                    <PortPanel>
                      {topo.ports.map((p) => (
                        <PortTile key={p.name} p={p} />
                      ))}
                    </PortPanel>
                  ) : (
                    <p class="text-xs text-faint">No ports reported.</p>
                  )
                }
              >
                {topo.wired.length === 0 ? (
                  <Chips clients={[]} empty="No wired devices." />
                ) : (
                  <div class="space-y-3">
                    {topo.wired.map((g) => (
                      <section key={g.network} aria-label={`${g.label} clients`}>
                        <h3 class="mb-1.5 text-xs font-semibold text-muted">{g.label}</h3>
                        <Chips clients={g.clients} />
                      </section>
                    ))}
                  </div>
                )}
              </Lane>
              {topo.radios.map((r) => (
                <RadioLane key={r.section} r={r} />
              ))}
              {apList.map(({ d, clients: cs }) => (
                <AccessPointLane key={d.mac} d={d} clients={cs} />
              ))}
              {topo.otherWireless.length > 0 && (
                <Lane
                  node="other"
                  icon={<IconWifi size={18} />}
                  tone="up"
                  title="Other wireless"
                  count={plural(topo.otherWireless.length, 'device')}
                >
                  <Chips clients={topo.otherWireless} />
                </Lane>
              )}
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}
