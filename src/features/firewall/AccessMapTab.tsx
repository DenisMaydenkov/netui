import { useMemo, useState } from 'preact/hooks';
import type { UciConfig } from '../../api/types';
import { useApply } from '../../api/useApply';
import { AccessDiagram, AccessLegend, EdgeLabel } from '../../components/AccessDiagram';
import { accessNodes, edgeKind, rowsOf } from '../../components/accessNodes';
import { IconCheckCircle, IconGlobe, IconNetwork, IconSearch, IconShield, IconWarning } from '../../components/icons';
import { ClientIcon } from '../../components/ClientIcon';
import { Banner, Button, Card, cx, Field, Pill } from '../../components/ui';
import { NatNotice } from '../../components/NatNotice';
import { useAccessContext } from '../../model/accessHooks';
import {
  accessCaveats,
  accessGrid,
  focusView,
  forwardGroups,
  isolationChecks,
  isTunnel,
  localNetworks,
  net,
  parsePlace,
  pathBetween,
  placeKey,
  PURPOSES,
  THE_ROUTER,
  type AccessContext,
  type Check,
  type FocusView,
  type Grid,
  type GridAxis,
  type Path,
  type Place,
  type Purpose,
  type Row,
  type Why,
} from '../../model/access';
import { displayName, isOffline, type Client } from '../../model/clients';
import { networkLabel, type Subnet } from '../../model/network';
import { PLAN } from './shared';

// Firewall & Security > Access Map: who can start a connection to whom.
// Pick a network or a device: what can reach it on the left, what it can
// reach on the right, the rules behind each arrow, and for a network, checks
// against what it is for. Below, every network against every other.

export type AccessTabLink = 'rules' | 'forwards' | 'policies' | 'filtering';

const PURPOSE_KEY = 'netui.networkPurposes';

function loadPurposes(): Record<string, Purpose> {
  try {
    const saved = JSON.parse(localStorage.getItem(PURPOSE_KEY) ?? '{}') as Record<string, string>;
    const known = new Set<string>(PURPOSES.map((p) => p.value));
    return Object.fromEntries(Object.entries(saved).filter(([, v]) => known.has(v))) as Record<string, Purpose>;
  } catch {
    return {};
  }
}

function usePurposes(): [Record<string, Purpose>, (network: string, p: Purpose | undefined) => void] {
  const [p, setP] = useState(loadPurposes);
  return [
    p,
    (network, purpose) => {
      const next = { ...p };
      if (purpose) next[network] = purpose;
      else delete next[network];
      setP(next);
      try {
        localStorage.setItem(PURPOSE_KEY, JSON.stringify(next));
      } catch {
        // Private browsing: the choice lasts for this page only.
      }
    },
  ];
}

function defaultFocus(ctx: AccessContext): Place {
  const nets = localNetworks(ctx);
  // Start on a network that is held back in some way, if there is one: that is where the map says most.
  const untrusted = nets.find((n) => pathBetween(net(n), THE_ROUTER, ctx).level !== 'all');
  return net(untrusted ?? nets[0] ?? 'lan');
}

function FocusPicker({ value, onChange, networks, clients }: { value: Place; onChange: (p: Place) => void; networks: string[]; clients: Client[] }) {
  const devices = [...clients].filter((c) => c.ip || c.reservation?.ip).sort((a, b) => Number(isOffline(a)) - Number(isOffline(b)) || displayName(a).localeCompare(displayName(b)));
  return (
    <Field label="Show access for" stacked>
      {(id) => (
        <select id={id} class="input min-w-56" value={placeKey(value)} onChange={(e) => onChange(parsePlace(e.currentTarget.value) ?? value)}>
          <optgroup label="Networks">
            {networks.map((n) => (
              <option key={n} value={`network:${n}`}>
                {networkLabel(n)}
              </option>
            ))}
          </optgroup>
          {devices.length > 0 && (
            <optgroup label="Devices">
              {devices.map((c) => (
                <option key={c.mac} value={`device:${c.mac}`}>
                  {displayName(c)}
                  {c.network ? ` (${networkLabel(c.network)})` : ''}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
    </Field>
  );
}

function Summary({ v }: { v: FocusView }) {
  const s = v.summary;
  return (
    <section class="mb-4 flex flex-wrap items-start gap-4 rounded-lg border border-line bg-surface px-5 py-4 shadow-card">
      <span class="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
        <IconShield size={22} />
      </span>
      <div class="min-w-0 flex-1">
        <h2 class="text-[17px] font-semibold tracking-[-0.01em]">{s.title}</h2>
        <p class="mt-0.5 max-w-3xl text-fg/80">{s.detail}</p>
        <div class="mt-2.5 flex flex-wrap gap-1.5">
          {s.facts.map((f) => (
            <Pill key={f.text} tone={f.tone === 'warn' ? 'warn' : 'neutral'}>
              {f.text}
            </Pill>
          ))}
        </div>
      </div>
    </section>
  );
}

function WhyList({ items, onTab }: { items: Why[]; onTab: (t: AccessTabLink) => void }) {
  return (
    <ol class="divide-y divide-line">
      {items.map((w, i) => (
        <li key={`${w.section ?? ''}${i}`} class="flex items-start gap-3 py-2.5">
          <span class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-line bg-subtle text-[11px] font-semibold text-fg/80">{i + 1}</span>
          <span class="min-w-0 flex-1">{w.text}</span>
          {w.tab && w.section && (
            <Button class="h-7 shrink-0 px-2.5 text-xs" onClick={() => onTab(w.tab!)}>
              {w.tab === 'forwards' ? 'Port Forwarding' : w.tab === 'policies' ? 'Policies' : 'Traffic Rules'}
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

function Forwards({ path }: { path: Path }) {
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const groups = forwardGroups(
    path.forwards.filter((f) => !query || f.name.toLowerCase().includes(query) || f.external.includes(query) || f.internal.includes(query)),
  ).filter((g) => !query || g.forwards.length);
  return (
    <div class="mb-3">
      <div class="mb-2 flex flex-wrap items-center gap-2">
        <span class="flex-1 text-xs text-muted">
          {path.forwards.length} port forward{path.forwards.length === 1 ? '' : 's'}, by service
        </span>
        {path.forwards.length > 6 && (
          <label class="flex h-8 items-center gap-2 rounded-md border border-line px-2.5 text-muted">
            <IconSearch size={14} />
            <input class="w-44 bg-transparent text-fg outline-none" placeholder="Port, service or name" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
          </label>
        )}
      </div>
      <ul class="divide-y divide-line rounded-lg border border-line">
        {groups.map((g) => (
          <li key={g.service}>
            <details open={groups.length <= 2}>
              <summary class="flex cursor-pointer list-none items-center gap-3 px-3 py-2">
                <span class="min-w-0 flex-1">
                  <span class="block font-medium">{g.service}</span>
                  <span class="block text-xs text-muted">
                    {g.forwards.length} forward{g.forwards.length === 1 ? '' : 's'}
                  </span>
                </span>
                <span class="font-mono text-xs text-fg/80">{g.ports}</span>
                {g.risky ? <Pill tone="warn">Risky</Pill> : <Pill>{g.count} port{g.count === 1 ? '' : 's'}</Pill>}
              </summary>
              <ul class="border-t border-dashed border-line px-3 text-[12.5px]">
                {g.forwards.slice(0, 50).map((f) => (
                  <li key={`${f.section}:${f.name}:${f.proto}:${f.external}`} class="flex flex-wrap items-center gap-2 py-1.5">
                    <span class="font-medium">{f.name}</span>
                    <span class="font-mono text-xs text-muted">
                      {f.external}
                      {f.internal !== f.external && ` → ${f.internal}`}
                    </span>
                    <span class="text-xs text-muted">{f.srcIp ? `from ${f.srcIp}` : 'from anyone'}</span>
                    {f.shadowed?.map((s) => (
                      <Pill key={s.by} tone="warn">
                        {s.ports} never applies: “{s.by}” first
                      </Pill>
                    ))}
                  </li>
                ))}
                {g.forwards.length > 50 && <li class="py-1.5 text-muted">and {g.forwards.length - 50} more</li>}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EdgeDetail({ v, side, rowKey, onTab }: { v: FocusView; side: 'in' | 'out'; rowKey: string; onTab: (t: AccessTabLink) => void }) {
  const rows = rowsOf(side === 'in' ? v.incoming : v.outgoing, rowKey);
  if (!rows.length) return null;
  const folded = rows.length > 1;
  const r = rows[0]!;
  const p = r.path;
  const title = folded ? `${v.title} and ${rows.length} networks` : side === 'in' ? `${r.title} → ${v.title}` : `${v.title} → ${r.title}`;
  const kind = edgeKind(p.level, side === 'in' && r.place.kind === 'internet');
  return (
    <Card
      title={title}
      icon={<IconNetwork size={15} />}
      actions={<EdgeLabel kind={kind}>{folded ? 'Blocked' : p.label}</EdgeLabel>}
    >
      {folded ? (
        <p class="text-fg/80">
          {side === 'in'
            ? `None of these can start connections to ${v.title}: ${rows.map((x) => x.title).join(', ')}.`
            : `${v.title} cannot start connections to any of these: ${rows.map((x) => x.title).join(', ')}.`}{' '}
          The other direction is on the other side of the map. Choose "Show Every Network" for the rule behind each.
        </p>
      ) : (
        <>
          {p.forwards.length > 0 && <Forwards path={p} />}
          <WhyList items={p.why.filter((w) => !(p.forwards.length && w.tab === 'forwards' && !w.text.includes('never')))} onTab={onTab} />
          {p.unsure.length > 0 && (
            <div class="mt-3 rounded-lg border border-dashed border-muted bg-subtle px-3 py-2.5">
              <div class="mb-1 flex items-center gap-2 font-semibold">
                <span class="grid size-4 place-items-center rounded-full bg-muted text-[10px] font-bold text-surface">?</span>
                Not Checked
              </div>
              <ul class="space-y-1 text-fg/80">
                {p.unsure.map((u, i) => (
                  <li key={i}>{u.text}</li>
                ))}
              </ul>
              <p class="mt-1.5 text-xs text-muted">These can open or close more than this map shows.</p>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function CheckIcon({ status }: { status: Check['status'] }) {
  return status === 'ok' ? (
    <span class="grid size-6 shrink-0 place-items-center rounded-full bg-ok-soft text-ok">
      <IconCheckCircle size={14} />
    </span>
  ) : status === 'warn' ? (
    <span class="grid size-6 shrink-0 place-items-center rounded-full bg-warn-soft text-warn">
      <IconWarning size={14} />
    </span>
  ) : (
    <span class="grid size-6 shrink-0 place-items-center rounded-full border border-line bg-subtle text-[13px] font-bold text-muted">–</span>
  );
}

function Checks({ network, ctx, purposes, setPurpose, onTab }: { network: string; ctx: AccessContext; purposes: Record<string, Purpose>; setPurpose: (n: string, p: Purpose | undefined) => void; onTab: (t: AccessTabLink) => void }) {
  const apply = useApply();
  // Nothing is checked until someone says what the network is for: a guess (from
  // its name, say) with green ticks next to it would be comfort nobody asked for.
  // (hasOwn: a network may be named like something every object has, "constructor" say.)
  const purpose = Object.hasOwn(purposes, network) ? purposes[network] : undefined;
  const checks = useMemo(() => (purpose ? isolationChecks(network, purpose, ctx, { purposes }) : []), [network, purpose, ctx, purposes]);
  const scored = checks.filter((c) => c.status !== 'info');
  const passed = scored.filter((c) => c.status === 'ok').length;
  const fixes = checks.filter((c) => c.fix && c.status === 'warn');
  const name = networkLabel(network);
  return (
    <Card
      title="Checks"
      icon={<IconShield size={15} />}
      actions={
        purpose &&
        scored.length > 0 && (
          <span class={cx('text-xs font-medium', passed === scored.length ? 'text-ok' : 'text-warn')}>
            {passed} of {scored.length} pass
          </span>
        )
      }
    >
      <div class="mb-1 flex flex-wrap items-start gap-3">
        <div class="w-full max-w-sm">
        <Field
          label={`What is ${name} for?`}
          stacked
          hint={
            purpose
              ? `${PURPOSES.find((p) => p.value === purpose)!.hint}.`
              : 'Nothing is checked until you choose.'
          }
        >
          {(id) => (
            <select id={id} class="input min-w-48" value={purpose ?? ''} onChange={(e) => setPurpose(network, (e.currentTarget.value || undefined) as Purpose | undefined)}>
              <option value="">{purpose ? 'Not chosen (no checks)' : 'Choose…'}</option>
              {PURPOSES.filter((p) => p.value !== 'remote' || isTunnel(network, ctx)).map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        </div>
        {fixes.length > 1 && (
          <Button variant="primary" class="mt-8 ml-auto" disabled={apply.busy} onClick={() => void apply.start(fixes.flatMap((c) => c.fix!.ops), { ...PLAN, disruptive: true })}>
            Fix {fixes.length} Issues
          </Button>
        )}
      </div>
      {!purpose && (
        <p class="mt-2 rounded-lg border border-dashed border-line px-4 py-5 text-center text-muted">
          Not checked yet. Say what {name} is for, and netui compares the firewall with it: what should be blocked, what should be open,
          and what to fix.
        </p>
      )}
      {purpose && (
        <ul class="divide-y divide-line">
          {checks.map((c) => (
            <li key={c.id} class="flex items-start gap-3 py-3">
              <CheckIcon status={c.status} />
              <div class="min-w-0 flex-1">
                <div class="font-semibold">{c.title}</div>
                <p class="mt-0.5 text-fg/80">{c.detail}</p>
                {c.expected && (
                  <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    Should be <Pill>{c.expected.should}</Pill> · is <Pill tone="warn">{c.expected.is}</Pill>
                  </div>
                )}
              </div>
              {c.fix ? (
                <Button
                  variant={c.status === 'warn' ? 'primary' : 'secondary'}
                  class="h-8 shrink-0 px-3 text-xs"
                  disabled={apply.busy}
                  onClick={() => void apply.start(c.fix!.ops, { ...PLAN, disruptive: c.fix!.disruptive })}
                >
                  {c.fix.label}
                </Button>
              ) : (
                c.status === 'warn' &&
                c.tab && (
                  <Button class="h-8 shrink-0 px-3 text-xs" onClick={() => onTab(c.tab!)}>
                    {c.tab === 'forwards' ? 'Port Forwarding' : c.tab === 'rules' ? 'Traffic Rules' : c.tab === 'filtering' ? 'Ad Blocking & Filtering' : 'Policies'}
                  </Button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

type GridFilter = 'all' | 'allowed' | 'unknown';

const CELL: Record<string, string> = {
  all: 'bg-accent-soft text-accent',
  some: 'border border-dashed border-accent/35 text-accent',
  expose: 'bg-warn-soft text-warn',
  none: 'text-faint',
  same: 'text-muted bg-[repeating-linear-gradient(-45deg,var(--subtle)_0_6px,transparent_6px_12px)]',
  unknown: 'border border-dashed border-muted text-fg',
};

function GridCard({ ctx, focus, onFocus }: { ctx: AccessContext; focus: Place; onFocus: (p: Place, edge?: string) => void }) {
  const [unfold, setUnfold] = useState<string[]>([]);
  const [filter, setFilter] = useState<GridFilter>('all');
  const grid: Grid = useMemo(() => accessGrid(ctx, { unfold }), [ctx, unfold]);
  const unknownCount = grid.rows.reduce((n, r) => n + grid.cols.filter((c) => c.key !== r.key && grid.cell(r, c).level === 'unknown').length, 0);
  const focusKey = focus.kind === 'network' ? `network:${focus.network}` : undefined;
  const head = (a: GridAxis) => (
    <span class="inline-flex items-center gap-1">
      {a.label}
      {a.members && (
        <button
          type="button"
          class="rounded-full border border-line bg-subtle px-1.5 text-[11px] font-semibold text-fg/80 hover:border-line-strong"
          title={`${a.members.map(networkLabel).join(', ')}: they read the same. Unfold.`}
          onClick={(e) => {
            e.stopPropagation();
            setUnfold([...unfold, ...a.members!]);
          }}
        >
          ×{a.members.length} ▸
        </button>
      )}
    </span>
  );
  const chip = (v: GridFilter, label: string) => (
    <button
      type="button"
      aria-pressed={filter === v}
      onClick={() => setFilter(v)}
      class={cx('h-7 rounded-full border px-3 text-xs font-medium', filter === v ? 'border-fg bg-fg text-surface' : 'border-line-strong text-fg/80 hover:bg-hover')}
    >
      {label}
    </button>
  );
  return (
    <Card
      flush
      title="Who Can Start Connections"
      icon={<IconGlobe size={15} />}
      actions={
        <div class="flex gap-1.5">
          {chip('all', 'All')}
          {chip('allowed', 'Allowed Only')}
          {unknownCount > 0 && chip('unknown', `Not Checked (${unknownCount})`)}
        </div>
      }
    >
      <p class="px-5 pt-3 text-xs text-muted">Read across: the row can start connections to the column. Click a row to show it above.</p>
      <div class="overflow-x-auto px-3 pb-3">
        <table class="mt-2 w-full border-separate border-spacing-0 text-[12.5px]">
          <thead>
            <tr>
              <th class="sticky left-0 z-10 border-b border-line bg-subtle px-2.5 py-2 text-left text-xs font-medium text-muted">From ↓ To →</th>
              {grid.cols.map((c) => (
                <th key={c.key} class={cx('border-b border-line bg-subtle px-2.5 py-2 text-left text-xs font-semibold whitespace-nowrap', c.key === focusKey && 'text-accent')}>
                  {head(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r) => {
              const sel = r.key === focusKey;
              return (
                <tr key={r.key} class={cx(sel && 'bg-accent-soft/40')}>
                  <th
                    class={cx('sticky left-0 z-10 border-b border-line px-2.5 py-1.5 text-left font-semibold whitespace-nowrap', sel ? 'bg-accent-soft shadow-[inset_3px_0_0_var(--accent)]' : 'bg-surface')}
                  >
                    {r.place.kind === 'network' ? (
                      <button type="button" class="hover:text-accent" onClick={() => onFocus(r.place)}>
                        {head(r)}
                      </button>
                    ) : (
                      r.label
                    )}
                  </th>
                  {grid.cols.map((c) => {
                    const p = grid.cell(r, c);
                    const kind = r.key === c.key ? 'same' : edgeKind(p.level, r.place.kind === 'internet');
                    const dim = (filter === 'allowed' && (kind === 'none' || kind === 'same')) || (filter === 'unknown' && kind !== 'unknown');
                    const click = () => {
                      if (r.place.kind === 'network') onFocus(r.place, `out:${c.place.kind === 'network' ? `network:${c.place.network}` : c.place.kind}`);
                      else if (c.place.kind === 'network') onFocus(c.place, `in:${r.place.kind}`);
                    };
                    return (
                      <td key={c.key} class={cx('border-b border-line p-1', c.key === focusKey && !sel && 'bg-accent-soft/40')}>
                        <button
                          type="button"
                          onClick={click}
                          disabled={r.key === c.key}
                          class={cx('flex min-h-8 w-full items-center gap-1 rounded-md px-2 py-1 text-left font-medium whitespace-nowrap', CELL[kind], dim && 'opacity-25')}
                        >
                          {kind === 'unknown' && <span class="grid size-3.5 place-items-center rounded-full bg-muted text-[9px] font-bold text-surface">?</span>}
                          {p.label}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {grid.folded > 0 && (
        <p class="border-t border-line bg-subtle px-5 py-2.5 text-xs text-fg/80">
          {grid.folded + grid.rows.filter((r) => r.members).length} networks fold into {grid.rows.filter((r) => r.members).length} because their rows and columns read the same:{' '}
          {grid.rows
            .filter((r) => r.members)
            .map((r) => `${r.label} ×${r.members!.length} (${r.members!.map(networkLabel).join(', ')})`)
            .join('; ')}
          . Click ×N to unfold.
        </p>
      )}
      {unfold.length > 0 && (
        <p class="border-t border-line px-5 py-2 text-xs">
          <button type="button" class="text-accent hover:underline" onClick={() => setUnfold([])}>
            Fold again
          </button>
        </p>
      )}
    </Card>
  );
}

/** What the map cannot see, said once and plainly. */
function NotOnMap({ ctx }: { ctx: AccessContext }) {
  const notes = accessCaveats(ctx);
  return (
    <Card title="What This Map Does Not See" icon={<IconWarning size={15} />}>
      <p class="mb-2 text-fg/80">
        The map is read from the firewall's configuration: zones, traffic rules, forwardings and port forwards, the way the firewall
        evaluates them. It does not watch traffic. These can change the picture:
      </p>
      <ul class="list-disc space-y-1 pl-5 text-fg/80">
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </Card>
  );
}

export function AccessMapTab({
  fw,
  subnets,
  clients,
  uiZone,
  initialFocus,
  onTab,
}: {
  fw: UciConfig;
  subnets: Subnet[];
  clients: Client[];
  uiZone?: string;
  initialFocus?: string;
  onTab: (t: AccessTabLink) => void;
}) {
  const { ctx, staged, exposure, accessPoint } = useAccessContext({ fw, subnets, clients, uiZone });
  const networks = useMemo(() => localNetworks(ctx), [ctx]);
  // What a link asked for is shown only if it is one of this router's
  // networks or known devices (the client list may still be loading):
  // anything else, a look-alike name say, would get a map of nothing.
  const [wanted, setFocus] = useState<Place | undefined>(() => (initialFocus ? parsePlace(initialFocus) : undefined));
  const valid = (p: Place | undefined): p is Place =>
    !!p && ((p.kind === 'network' && networks.includes(p.network)) || (p.kind === 'device' && clients.some((c) => c.mac === p.mac)));
  const focus = valid(wanted) ? wanted : defaultFocus(ctx);
  const [selected, setSelected] = useState<string | undefined>();
  const [foldBlocked, setFoldBlocked] = useState(true);
  const [purposes, setPurpose] = usePurposes();
  const v = useMemo(() => focusView(focus, ctx), [focus, ctx]);

  const left = accessNodes(v.incoming, 'in', clients, foldBlocked ? 3 : Infinity);
  const right = accessNodes(v.outgoing, 'out', clients, foldBlocked ? 3 : Infinity);
  const blocked = (rows: Row[]) => rows.filter((r) => r.path.level === 'none' && r.place.kind === 'network').length;
  const foldable = Math.max(blocked(v.incoming), blocked(v.outgoing)) > 3;
  // The first arrow that lets something through, else the first one.
  const firstOpen = [...left.map((n) => ({ k: `in:${n.key}`, n })), ...right.map((n) => ({ k: `out:${n.key}`, n }))];
  const sel =
    selected && firstOpen.some((x) => x.k === selected)
      ? selected
      : (firstOpen.find((x) => x.n.kind !== 'none' && x.n.kind !== 'same') ?? firstOpen[0])?.k;
  const [side, rowKey] = sel ? [sel.slice(0, sel.indexOf(':')) as 'in' | 'out', sel.slice(sel.indexOf(':') + 1)] : [];
  const client = focus.kind === 'device' ? clients.find((c) => c.mac === focus.mac) : undefined;

  const pick = (p: Place, edge?: string) => {
    setFocus(p);
    setSelected(edge);
    document.getElementById('access-map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const center = {
    icon: client ? <ClientIcon c={client} size={22} /> : <IconNetwork size={22} />,
    title: v.title,
    sub:
      focus.kind === 'device' ? (
        <>
          <span class="font-mono">{client?.reservation?.ip ?? client?.ip}</span>
          <br />
          {v.network ? networkLabel(v.network) : 'Not connected'}
        </>
      ) : (
        `${clients.filter((c) => c.network === v.network).length} devices`
      ),
  };

  return (
    <div class="space-y-4">
      <div class="max-w-xs">
        <FocusPicker value={focus} onChange={(p) => pick(p)} networks={networks} clients={clients} />
      </div>
      {staged && (
        <Banner tone="warn" role="status">
          The firewall has changes that are not applied yet. This map shows the firewall as it will be once they are.
        </Banner>
      )}
      {accessPoint && (
        <Banner tone="accent" role="status">
          This router gets its internet through its LAN: it works as an access point. "Internet" below is its unused WAN port; what reaches
          your devices from the internet is decided by the router in front of it.
        </Banner>
      )}
      {exposure && exposure.scope !== 'public' && [...v.incoming].some((r) => r.place.kind === 'internet' && r.path.level !== 'none') && <NatNotice exposure={exposure} />}
      <Summary v={v} />
      <div id="access-map">
        <Card
          title="Access Map"
          icon={<IconGlobe size={15} />}
          actions={
            foldable && (
              <Button class="h-7 px-2.5 text-xs" onClick={() => setFoldBlocked(!foldBlocked)}>
                {foldBlocked ? 'Show Every Network' : 'Fold Blocked'}
              </Button>
            )
          }
        >
          <AccessDiagram
            center={center}
            left={left}
            right={right}
            leftTitle="Can reach it"
            rightTitle="It can reach"
            selected={sel}
            onSelect={(s, k) => {
              const rows = rowsOf(s === 'in' ? v.incoming : v.outgoing, k);
              const only = rows.length === 1 ? rows[0] : undefined;
              // A second click on a network or device moves the focus to it.
              if (sel === `${s}:${k}` && only && (only.place.kind === 'network' || only.place.kind === 'device') && !only.peers) pick(only.place);
              else setSelected(`${s}:${k}`);
            }}
          />
          <AccessLegend />
          <p class="mt-2 text-center text-xs text-muted">Arrows point the way a connection starts. Replies always come back.</p>
        </Card>
      </div>
      <div class="grid items-start gap-4 xl:grid-cols-2">
        {side && rowKey && <EdgeDetail v={v} side={side} rowKey={rowKey} onTab={onTab} />}
        {focus.kind === 'network' && <Checks network={focus.network} ctx={ctx} purposes={purposes} setPurpose={setPurpose} onTab={onTab} />}
        {focus.kind === 'device' && v.network && (
          <Card title="Network" icon={<IconNetwork size={15} />}>
            <p class="text-fg/80">
              {v.title} is on {networkLabel(v.network)}. What a device may reach is decided for its network, plus any rules for the device itself.
            </p>
            <Button class="mt-3" onClick={() => pick(net(v.network!))}>
              Show {networkLabel(v.network)}
            </Button>
          </Card>
        )}
      </div>
      <GridCard ctx={ctx} focus={focus} onFocus={pick} />
      <NotOnMap ctx={ctx} />
    </div>
  );
}

export type { Row };
