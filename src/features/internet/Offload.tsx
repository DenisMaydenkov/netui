// Off / Software / Hardware flow offloading (model/offload.ts).

import { useMemo, useState } from 'preact/hooks';
import type { UciConfig } from '../../api/types';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import { offloadOps, readOffload, type Offload } from '../../model/offload';
import { hardwareBypasses } from '../../model/offloadBypasses';
import { Banner, Card, Segmented } from '../../components/ui';
import { SaveRow } from './Services';
import { PLAN } from './Wan';

const HINT: Record<Offload, string> = {
  off: 'Every packet goes through the CPU.',
  software: 'Faster routing with less CPU. Speed limits and Smart Queues still work.',
  hardware: 'Fastest. The network chip moves traffic itself, skipping Smart Queues, speed limits and pauses.',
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
