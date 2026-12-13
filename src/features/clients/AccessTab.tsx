import { useMemo, useState } from 'preact/hooks';
import { Link } from 'wouter-preact';
import type { UciConfig } from '../../api/types';
import { useUci } from '../../api/queries';
import { AccessList, EdgeLabel } from '../../components/AccessDiagram';
import { accessNodes, edgeKind, rowsOf } from '../../components/accessNodes';
import { Pill } from '../../components/ui';
import { dev, focusView, placeKey, type AccessContext } from '../../model/access';
import type { Client } from '../../model/clients';
import type { Subnet } from '../../model/network';

/** The client panel's Access tab: who can reach this device and what it can reach, as two lists. */
export function AccessTab({ c, fw, subnets, clients }: { c: Client; fw: UciConfig; subnets: Subnet[]; clients: Client[] }) {
  const wireless = useUci('wireless').data;
  const ctx = useMemo<AccessContext>(() => ({ fw, subnets, clients, wireless }), [fw, subnets, clients, wireless]);
  const v = useMemo(() => focusView(dev(c.mac), ctx), [c.mac, ctx]);
  const [sel, setSel] = useState<string | undefined>();
  const left = accessNodes(v.incoming, 'in', clients);
  const right = accessNodes(v.outgoing, 'out', clients);
  const [side, key] = sel ? [sel.slice(0, sel.indexOf(':')) as 'in' | 'out', sel.slice(sel.indexOf(':') + 1)] : [];
  const row = side && key ? rowsOf(side === 'in' ? v.incoming : v.outgoing, key) : [];
  const r = row.length === 1 ? row[0] : undefined;

  return (
    <div class="space-y-4 p-5">
      <div>
        <h3 class="text-[15px] font-semibold">{v.summary.title}</h3>
        <p class="mt-1 text-fg/80">{v.summary.detail}</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          {v.summary.facts.map((f) => (
            <Pill key={f.text} tone={f.tone === 'warn' ? 'warn' : 'neutral'}>
              {f.text}
            </Pill>
          ))}
        </div>
      </div>
      <AccessList title="Can reach it" nodes={left} side="in" selected={sel} onSelect={(s, k) => setSel(sel === `${s}:${k}` ? undefined : `${s}:${k}`)} />
      <AccessList title="It can reach" nodes={right} side="out" selected={sel} onSelect={(s, k) => setSel(sel === `${s}:${k}` ? undefined : `${s}:${k}`)} />
      {r && (
        <div class="rounded-lg border border-line bg-subtle p-3">
          <div class="mb-1.5 flex items-center justify-between gap-2 font-semibold">
            {side === 'in' ? `${r.title} → ${v.title}` : `${v.title} → ${r.title}`}
            <EdgeLabel kind={edgeKind(r.path.level, side === 'in' && r.place.kind === 'internet')}>{r.path.label}</EdgeLabel>
          </div>
          <ul class="list-disc space-y-1 pl-4 text-fg/80">
            {[...r.path.why, ...r.path.unsure].map((w, i) => (
              <li key={i}>{w.text}</li>
            ))}
          </ul>
        </div>
      )}
      <Link href={`/settings/security/access/${encodeURIComponent(placeKey(dev(c.mac)))}`} class="inline-flex text-accent hover:underline">
        Open the Access Map
      </Link>
    </div>
  );
}
