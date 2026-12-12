// What hardware offloading would skip (the Acceleration card, loaded lazily).

import type { UciConfig } from '../api/types';
import { bool, sectionsOfType } from '../api/uci';
import { normalizePeople } from './people';
import { normalizeLimits } from './speedLimit';

/** Features in use that hardware offloading would skip. */
export function hardwareBypasses(fw: UciConfig, sqm?: UciConfig): string[] {
  const shaping =
    !!sqm && sectionsOfType(sqm, 'queue').some((q) => bool(q.enabled, false));
  const limits = normalizeLimits(fw).some((l) => l.enabled && (l.download || l.upload));
  const people = normalizePeople(fw).some((p) => p.macs.length && (p.paused || p.bedtimeOn));
  return [shaping && 'Smart Queues', limits && 'speed limits', people && 'pauses and bedtimes'].filter(Boolean) as string[];
}
