// Warning on cards whose feature hardware offloading skips (model/offload.ts).

import type { UciConfig } from '../../api/types';
import { readOffload } from '../../model/offload';
import { IconWarning } from '../../components/icons';

/** Yellow triangle for a setting hardware offloading skips; nothing when it is off. */
export function HwOffloadWarning({ fw }: { fw?: UciConfig }) {
  if (!fw || readOffload(fw) !== 'hardware') return null;
  const tip = 'Hardware acceleration is on, so this may not work. Switch Acceleration to Software.';
  return (
    <span class="text-warn" title={tip} aria-label={tip} role="img">
      <IconWarning size={16} />
    </span>
  );
}
