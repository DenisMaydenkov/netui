import type { ComponentChildren } from 'preact';
import { cx } from './ui';
import { IconBlock } from './icons';

// One thing in the middle, what can reach it on the left, what it can reach on
// the right; arrows point the way a connection starts. Below md the arrows
// give way to two lists.
//
// Line styles carry the meaning (see the legend): accent for allowed (thick:
// everything, thin: some services), warn for open to the internet, dotted for
// the same network, dash-dot for "can't tell", grey dashes for blocked.

export type EdgeKind = 'all' | 'some' | 'expose' | 'none' | 'same' | 'unknown';

export interface DiagramNode {
  key: string;
  icon: ComponentChildren;
  title: string;
  sub?: string;
  kind: EdgeKind;
  label: string;
  /** A folded node: the names it stands for. */
  members?: string[];
}

export interface DiagramProps {
  center: { icon: ComponentChildren; title: string; sub?: ComponentChildren; badge?: ComponentChildren };
  left: DiagramNode[];
  right: DiagramNode[];
  leftTitle: string;
  rightTitle: string;
  /** "in:<key>" or "out:<key>". */
  selected?: string;
  onSelect?: (side: 'in' | 'out', key: string) => void;
}

const NODE_H = 56;
const FOLD_H = 96;
const GAP = 12;
const SIDE_GAP = 170;
const CENTER_W = 190;

const STROKE: Record<EdgeKind, { color: string; width: number; dash?: string }> = {
  all: { color: 'var(--accent)', width: 2.5 },
  some: { color: 'var(--accent)', width: 1.5 },
  expose: { color: 'var(--warn)', width: 2.2 },
  none: { color: 'var(--line-strong)', width: 1.5, dash: '4 5' },
  same: { color: 'var(--muted)', width: 1.6, dash: '1 5' },
  unknown: { color: 'var(--muted)', width: 1.6, dash: '8 4 1.5 4' },
};

const LABEL: Record<EdgeKind, string> = {
  all: 'border-accent/40 bg-accent-soft text-accent font-semibold',
  some: 'border-accent/40 bg-accent-soft text-accent font-semibold',
  expose: 'border-warn/40 bg-warn-soft text-warn font-semibold',
  none: 'border-line-strong text-muted',
  same: 'border-line-strong text-fg/80',
  unknown: 'border-dashed border-muted text-fg font-semibold',
};

function heights(nodes: DiagramNode[]): number[] {
  return nodes.map((n) => (n.members ? FOLD_H : NODE_H));
}

function centers(hs: number[], total: number): number[] {
  const used = hs.reduce((a, b) => a + b, 0) + GAP * Math.max(0, hs.length - 1);
  let y = (total - used) / 2;
  return hs.map((h) => {
    const c = y + h / 2;
    y += h + GAP;
    return c;
  });
}

function bez(p: number[][], t: number): [number, number] {
  const u = 1 - t;
  const f = (i: number) => u * u * u * p[0]![i]! + 3 * u * u * t * p[1]![i]! + 3 * u * t * t * p[2]![i]! + t * t * t * p[3]![i]!;
  return [f(0), f(1)];
}

/** Ends spread around the middle so arrows into the center stay apart. */
function spread(i: number, n: number, h: number): number {
  const step = Math.min(18, (h - 40) / Math.max(1, n));
  return (i - (n - 1) / 2) * step;
}

export function EdgeMark({ kind, class: cls }: { kind: EdgeKind; class?: string }) {
  const s = STROKE[kind];
  return (
    <svg width="28" height="8" viewBox="0 0 28 8" aria-hidden="true" class={cls}>
      <path d="M1 4h26" stroke={s.color} stroke-width={s.width} stroke-dasharray={s.dash} stroke-linecap="round" fill="none" />
    </svg>
  );
}

export function EdgeLabel({ kind, children, selected }: { kind: EdgeKind; children: ComponentChildren; selected?: boolean }) {
  return (
    <span
      class={cx(
        'inline-flex h-6 items-center gap-1 rounded-full border bg-surface px-2.5 text-[11.5px] whitespace-nowrap',
        LABEL[kind],
        selected && 'ring-3 ring-accent/25',
      )}
    >
      {kind === 'none' && <IconBlock size={11} />}
      {kind === 'unknown' && <span class="grid size-3.5 place-items-center rounded-full bg-muted text-[9px] font-bold text-surface">?</span>}
      {children}
    </span>
  );
}

function Gap({
  side,
  nodes,
  ys,
  height,
  cy,
  selected,
  onSelect,
}: {
  side: 'in' | 'out';
  nodes: DiagramNode[];
  ys: number[];
  height: number;
  cy: number;
  selected?: string;
  onSelect?: DiagramProps['onSelect'];
}) {
  const W = SIDE_GAP;
  const id = `ad-${side}`;
  const paths = nodes.map((_n, i) => {
    const y = ys[i]!;
    const t = cy + spread(i, nodes.length, NODE_H * 2);
    // In: from the node (left edge of the gap) into the center (right edge).
    return side === 'in'
      ? [
          [0, y],
          [W * 0.5, y],
          [W * 0.5, t],
          [W - 2, t],
        ]
      : [
          [2, t],
          [W * 0.5, t],
          [W * 0.5, y],
          [W, y],
        ];
  });
  return (
    <div class="relative" style={{ height: `${height}px` }}>
      <svg width={W} height={height} class="absolute inset-0 overflow-visible" aria-hidden="true">
        <defs>
          {(['accent', 'warn', 'line-strong', 'muted'] as const).map((c) => (
            <marker key={c} id={`${id}-${c}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M0 1L9 5L0 9z" fill={`var(--${c})`} />
            </marker>
          ))}
        </defs>
        {nodes.map((n, i) => {
          const p = paths[i]!;
          const d = `M${p[0]} C${p[1]} ${p[2]} ${p[3]}`;
          const s = STROKE[n.kind];
          const color = s.color.slice(6, -1);
          const isSel = selected === `${side}:${n.key}`;
          return (
            <g key={n.key}>
              {isSel && <path d={d} fill="none" stroke={s.color} stroke-opacity="0.18" stroke-width="10" stroke-linecap="round" />}
              <path
                d={d}
                fill="none"
                stroke={s.color}
                stroke-width={s.width}
                stroke-dasharray={s.dash}
                stroke-linecap="round"
                marker-end={`url(#${id}-${color})`}
                marker-start={n.kind === 'same' ? `url(#${id}-${color})` : undefined}
              />
            </g>
          );
        })}
      </svg>
      {nodes.map((n, i) => {
        const [x, y] = bez(paths[i]!, side === 'in' ? 0.3 : 0.7);
        return (
          <button
            key={n.key}
            type="button"
            class="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${x}px`, top: `${y}px` }}
            onClick={() => onSelect?.(side, n.key)}
            aria-label={`${side === 'in' ? `${n.title} to here` : `To ${n.title}`}: ${n.label}`}
          >
            <EdgeLabel kind={n.kind} selected={selected === `${side}:${n.key}`}>
              {n.label}
            </EdgeLabel>
          </button>
        );
      })}
    </div>
  );
}

function NodeBox({ n, side, selected, onSelect }: { n: DiagramNode; side: 'in' | 'out'; selected: boolean; onSelect?: DiagramProps['onSelect'] }) {
  const faded = n.kind === 'none';
  return (
    <button
      type="button"
      onClick={() => onSelect?.(side, n.key)}
      class={cx(
        'flex w-full min-w-0 gap-2.5 rounded-lg border bg-surface px-3 text-left shadow-card transition-colors hover:border-line-strong',
        n.members ? 'items-start pt-2.5' : 'items-center',
        n.kind === 'unknown' ? 'border-dashed border-muted' : 'border-line',
        selected && 'border-accent ring-3 ring-accent/15',
      )}
      style={{ height: `${n.members ? FOLD_H : NODE_H}px` }}
    >
      <span class={cx('grid size-8 shrink-0 place-items-center rounded-md border border-line bg-subtle text-fg/80', faded && 'opacity-50')}>{n.icon}</span>
      <span class={cx('min-w-0 flex-1', faded && !n.members && 'opacity-55')}>
        <span class="block truncate text-[13px] font-semibold">{n.title}</span>
        {n.sub && <span class="block truncate text-[11.5px] text-muted">{n.sub}</span>}
        {n.members && (
          <span class="mt-1.5 flex max-h-[42px] flex-wrap gap-1 overflow-hidden">
            {n.members.map((m) => (
              <span key={m} class="rounded-full border border-line bg-subtle px-1.5 text-[11px] text-muted">
                {m}
              </span>
            ))}
          </span>
        )}
      </span>
    </button>
  );
}

function Column({ title, nodes, ys, height, side, selected, onSelect }: { title: string; nodes: DiagramNode[]; ys: number[]; height: number; side: 'in' | 'out'; selected?: string; onSelect?: DiagramProps['onSelect'] }) {
  return (
    <div class="relative min-w-0" style={{ height: `${height}px` }}>
      <div class={cx('absolute -top-7 text-[11px] font-semibold tracking-wider text-muted uppercase', side === 'out' && 'right-0')}>{title}</div>
      {nodes.map((n, i) => {
        const h = n.members ? FOLD_H : NODE_H;
        return (
          <div key={n.key} class="absolute inset-x-0" style={{ top: `${ys[i]! - h / 2}px` }}>
            <NodeBox n={n} side={side} selected={selected === `${side}:${n.key}`} onSelect={onSelect} />
          </div>
        );
      })}
    </div>
  );
}

export function AccessList({ title, nodes, side, selected, onSelect }: { title: string; nodes: DiagramNode[]; side: 'in' | 'out'; selected?: string; onSelect?: DiagramProps['onSelect'] }) {
  return (
    <div>
      <h3 class="mb-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">{title}</h3>
      <ul class="divide-y divide-line rounded-lg border border-line">
        {nodes.map((n) => (
          <li key={n.key}>
            <button
              type="button"
              onClick={() => onSelect?.(side, n.key)}
              class={cx('flex w-full items-center gap-2.5 px-3 py-2 text-left', selected === `${side}:${n.key}` && 'bg-accent-soft/50')}
            >
              <span class="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-subtle text-fg/80">{n.icon}</span>
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">{n.title}</span>
                {(n.members || n.sub) && <span class="block truncate text-xs text-muted">{n.members ? n.members.join(', ') : n.sub}</span>}
              </span>
              <EdgeLabel kind={n.kind}>{n.label}</EdgeLabel>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AccessDiagram(p: DiagramProps) {
  const lh = heights(p.left);
  const rh = heights(p.right);
  const sum = (hs: number[]) => hs.reduce((a, b) => a + b, 0) + GAP * Math.max(0, hs.length - 1);
  const height = Math.max(sum(lh), sum(rh), 200);
  const cy = height / 2;
  const ly = centers(lh, height);
  const ry = centers(rh, height);
  return (
    <>
      <div
        class="mt-8 hidden md:grid"
        style={{ gridTemplateColumns: `minmax(0,1fr) ${SIDE_GAP}px ${CENTER_W}px ${SIDE_GAP}px minmax(0,1fr)` }}
      >
        <Column title={p.leftTitle} nodes={p.left} ys={ly} height={height} side="in" selected={p.selected} onSelect={p.onSelect} />
        <Gap side="in" nodes={p.left} ys={ly} height={height} cy={cy} selected={p.selected} onSelect={p.onSelect} />
        <div class="relative" style={{ height: `${height}px` }}>
          <CenterBox c={p.center} style={{ top: `${cy - 90}px`, height: '180px' }} />
        </div>
        <Gap side="out" nodes={p.right} ys={ry} height={height} cy={cy} selected={p.selected} onSelect={p.onSelect} />
        <Column title={p.rightTitle} nodes={p.right} ys={ry} height={height} side="out" selected={p.selected} onSelect={p.onSelect} />
      </div>
      <div class="space-y-4 md:hidden">
        <CenterBox c={p.center} flat />
        <AccessList title={p.leftTitle} nodes={p.left} side="in" selected={p.selected} onSelect={p.onSelect} />
        <AccessList title={p.rightTitle} nodes={p.right} side="out" selected={p.selected} onSelect={p.onSelect} />
      </div>
    </>
  );
}

function CenterBox({ c, style, flat }: { c: DiagramProps['center']; style?: Record<string, string>; flat?: boolean }) {
  return (
    <div
      class={cx(
        'flex flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-accent bg-surface px-3 py-4 text-center shadow-[0_0_0_5px_var(--accent-soft)]',
        !flat && 'absolute inset-x-0',
      )}
      style={style}
    >
      <span class="grid size-11 place-items-center rounded-xl bg-accent-soft text-accent">{c.icon}</span>
      <span class="max-w-full truncate text-[15px] font-semibold">{c.title}</span>
      {c.sub && <span class="text-xs text-muted">{c.sub}</span>}
      {c.badge}
    </div>
  );
}

export function AccessLegend() {
  const items: [EdgeKind, string][] = [
    ['all', 'Everything'],
    ['some', 'Some services'],
    ['expose', 'Open to the internet'],
    ['same', 'Same network'],
    ['unknown', 'Can’t tell'],
    ['none', 'Blocked'],
  ];
  return (
    <div class="mt-5 hidden flex-wrap justify-center gap-x-5 gap-y-1 border-t border-line pt-3 text-xs text-muted md:flex">
      {items.map(([k, l]) => (
        <span key={k} class="inline-flex items-center gap-1.5">
          <EdgeMark kind={k} />
          {l}
        </span>
      ))}
    </div>
  );
}
