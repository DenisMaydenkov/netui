// Flow offloading (firewall defaults flow_offloading / flow_offloading_hw).

import type { UciConfig } from '../api/types';
import { bool, diffSection, sectionsOfType, type UciOp } from '../api/uci';

export type Offload = 'off' | 'software' | 'hardware';

export function readOffload(fw: UciConfig): Offload {
  const d = sectionsOfType(fw, 'defaults')[0];
  if (!d || !bool(d.flow_offloading, false)) return 'off';
  return bool(d.flow_offloading_hw, false) ? 'hardware' : 'software';
}

/** Ops that set the mode; empty when nothing changes or there is no defaults section. */
export function offloadOps(fw: UciConfig, to: Offload): UciOp[] {
  const d = sectionsOfType(fw, 'defaults')[0];
  if (!d) return [];
  return diffSection('firewall', d['.name'], d, {
    flow_offloading: to === 'off' ? '' : '1',
    flow_offloading_hw: to === 'hardware' ? '1' : '',
  });
}
