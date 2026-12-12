// Off / Software / Hardware flow offloading (model/offload.ts).

import { useMemo, useState } from 'preact/hooks';
import type { UciConfig } from '../../api/types';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import { offloadOps, readOffload, type Offload } from '../../model/offload';
import { hardwareBypasses } from '../../model/offloadBypasses';
import { Banner, Card, Segmented } from '../../components/ui';
import { SaveRow } from '../../components/SaveRow';
import { PLAN } from './Wan';

// Pauses and bedtimes block new connections with either kind of offloading;
// connections already open last until they close (model/offloadBypasses.ts).
// fw4 turns hardware offloading into software where the chip cannot do it.
const HINT: Record<Offload, string> = {
  off: 'Every packet goes through the CPU.',
  software:
    'Faster routing with less CPU. Speed limits and Smart Queues still work. A pause or bedtime stops new connections, but ones already open last until they close.',
  hardware:
    'Fastest, on routers whose network chip supports it (others use software offloading instead). The chip moves traffic itself, skipping Smart Queues and speed limits. Pauses work as with software.',
};

export function OffloadCard({ fw, sqm }: { fw: UciConfig; sqm?: UciConfig }) {
  const apply = useApply();
  const current = readOffload(fw);
  const [mode, setMode] = useState<Offload>(current);
  const skipped = useMemo(() => hardwareBypasses(fw, sqm), [fw, sqm]);
  const admin = !getSession()?.readOnly;

  return (
    <Card title="Acceleration">
      <div class="space-y-3">
        {admin ? (
          <Segmented
            label="Offloading"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'software', label: 'Software' },
              { value: 'hardware', label: 'Hardware' },
            ]}
          />
        ) : (
          <p class="capitalize">{current}</p>
        )}
        <p class="text-muted">{HINT[mode]}</p>
        {mode === 'hardware' && skipped.length > 0 && (
          <Banner tone="warn" role="status">
            In use now: {skipped.join(', ')}. Hardware offloading will skip them. Pick Software to keep them working.
          </Banner>
        )}
        <SaveRow
          dirty={mode !== current}
          valid
          onReset={() => setMode(current)}
          onApply={() => void apply.start(offloadOps(fw, mode), PLAN)}
        />
      </div>
    </Card>
  );
}
