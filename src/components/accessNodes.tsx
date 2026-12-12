import type { Client } from '../model/clients';
import type { Level, Path, Row } from '../model/access';
import { placeKey } from '../model/access';
import { ClientIcon } from './ClientIcon';
import type { DiagramNode, EdgeKind } from './AccessDiagram';
import { IconGlobe, IconLock, IconNetwork, IconRouter } from './icons';

/** The line style for a path: anything the internet can use is "open to the internet". */
export function edgeKind(level: Level, fromInternet: boolean): EdgeKind {
  if (level === 'unknown') return 'unknown';
  if (fromInternet && (level === 'all' || level === 'some')) return 'expose';
  return level;
}

export function rowIcon(r: Row, clients: Client[], size = 16) {
  switch (r.place.kind) {
    case 'internet':
      return <IconGlobe size={size} />;
    case 'router':
      return <IconRouter size={size} />;
    case 'device': {
      const mac = r.place.mac;
      const c = clients.find((x) => x.mac === mac);
      return c ? <ClientIcon c={c} size={size} /> : <IconNetwork size={size} />;
    }
    default:
      return <IconNetwork size={size} />;
  }
}

/**
 * Diagram nodes for one side. With more than `foldAt` blocked networks, they
 * fold into one node that lists them.
 */
export function accessNodes(rows: Row[], side: 'in' | 'out', clients: Client[], foldAt = 3): DiagramNode[] {
  const key = (r: Row) => `${placeKey(r.place)}${r.path.level === 'same' ? ':same' : ''}`;
  const node = (r: Row): DiagramNode => ({
    key: key(r),
    icon: rowIcon(r, clients),
    title: r.title,
    sub: r.place.kind === 'router' && r.path.level === 'all' ? 'Settings and SSH included' : r.sub,
    kind: edgeKind(r.path.level, side === 'in' && r.place.kind === 'internet'),
    label: r.path.label,
  });
  const blocked = rows.filter((r) => r.path.level === 'none' && r.place.kind === 'network');
  if (blocked.length <= foldAt) return rows.map(node);
  return [
    ...rows.filter((r) => !blocked.includes(r)).map(node),
    {
      key: 'blocked',
      icon: <IconLock size={16} />,
      title: `Blocked: ${blocked.length} networks`,
      kind: 'none',
      label: 'Blocked',
      members: blocked.map((r) => r.title),
    },
  ];
}

/** The rows a node stands for (several for the folded node). */
export function rowsOf(rows: Row[], key: string): Row[] {
  if (key === 'blocked') return rows.filter((r) => r.path.level === 'none' && r.place.kind === 'network');
  return rows.filter((r) => `${placeKey(r.place)}${r.path.level === 'same' ? ':same' : ''}` === key);
}

export type { Path };
