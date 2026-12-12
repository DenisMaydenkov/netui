// What hardware offloading would skip (the Acceleration card and Health Check,
// both loaded lazily).
//
// Pauses and bedtimes are not on the list: their reject rule sits in forward,
// where a connection's first packets still pass with either kind of offloading,
// so new connections are blocked and only ones already open last until they
// close (the same with software offloading).

import type { UciConfig } from '../api/types';
import { bool, sectionsOfType } from '../api/uci';
import { normalizeLimits } from './speedLimit';

/** Smart Queues shapes some connection (WAN or WAN2). */
export const shapingOn = (sqm?: UciConfig): boolean =>
  !!sqm && sectionsOfType(sqm, 'queue').some((q) => bool(q.enabled, false));

/** Features in use that hardware offloading would skip. */
export function hardwareBypasses(fw: UciConfig, sqm?: UciConfig): string[] {
  const shaping = shapingOn(sqm);
  const limits = normalizeLimits(fw).some((l) => l.enabled && (l.download || l.upload));
  return [shaping && 'Smart Queues', limits && 'speed limits'].filter(Boolean) as string[];
}
