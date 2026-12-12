// Which internet connection this device uses (model/wanChoice.ts).
// Shown only while multi-WAN (WAN2) is set up.

import { useMemo } from 'preact/hooks';
import { useUci } from '../../api/queries';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import type { Client } from '../../model/clients';
import { readMultiWan } from '../../model/multiwan';
import { blocksIpv6, readWanChoice, v6RuleName, validateWanChoice, WAN_CHOICES, wanChoiceOps, wanRuleStale, type WanChoice } from '../../model/wanChoice';
import { useDraft } from '../../lib/useDraft';
import { Banner, Button, FormSection } from '../../components/ui';

export function DeviceWan({ c, returnTo }: { c: Client; returnTo: string }) {
  const apply = useApply();
  const network = useUci('network');
  const mwan3 = useUci('mwan3');
  const dhcp = useUci('dhcp');
  const firewall = useUci('firewall');
  const current = useMemo(() => (mwan3.data ? readWanChoice(mwan3.data, c.mac) : undefined), [mwan3.data, c.mac]);
  const source = useMemo(() => (current ? { choice: current.choice } : undefined), [current]);
  const { draft, dirty, reset, update } = useDraft<{ choice: WanChoice } | undefined>(source);
  if (!network.data || !mwan3.data || !dhcp.data || !draft || !current) return null;
  const m = readMultiWan(network.data, mwan3.data);
  if (!m.supported || !m.enabled) return null;
  const admin = !getSession()?.readOnly;
  const error = validateWanChoice(draft.choice, c);
  // A device sent to WAN2 before its IPv6 block existed: applying again adds it.
  const noV6Block = !!firewall.data && blocksIpv6(current.choice) && !firewall.data[v6RuleName(c.mac)];
  const stale = wanRuleStale(current, c) || noV6Block;

  return (
    <FormSection title="Internet connection">
      <p class="pt-1 text-xs text-muted">Which internet connection this device uses. It keeps a fixed address for this.</p>
      <div role="radiogroup" aria-label="Internet connection" class="space-y-1.5 py-2">
        {(Object.keys(WAN_CHOICES) as WanChoice[]).map((k) => (
          <label key={k} class="flex cursor-pointer items-start gap-3 rounded-md border border-line p-2.5 has-[:checked]:border-accent">
            <input
              type="radio"
              name={`wan-${c.mac}`}
              class="mt-1"
              checked={draft.choice === k}
              disabled={!admin}
              onChange={() => update({ choice: k })}
            />
            <span>
              <span class="block text-sm">{WAN_CHOICES[k].label}</span>
              <span class="block text-xs text-muted">{WAN_CHOICES[k].hint}</span>
            </span>
          </label>
        ))}
      </div>
      {blocksIpv6(draft.choice) && (
        <p class="pb-2 text-xs text-muted">
          IPv6 to the internet is off for this device (IPv6 only runs over WAN1), so all of its traffic uses WAN2.
        </p>
      )}
      {stale && (
        <div class="pb-2">
          <Banner tone="warn" role="status">
            {noV6Block && !wanRuleStale(current, c)
              ? 'This device can still reach the internet over IPv6 through WAN1. Apply again to keep it on WAN2.'
              : 'This device’s address changed since its connection was chosen. Apply again to follow it.'}
          </Banner>
        </div>
      )}
      {dirty && error && (
        <p class="py-1 text-xs text-bad" role="alert">
          {error}
        </p>
      )}
      {admin && (
        <div class="flex justify-end gap-2 py-3">
          <Button onClick={reset} disabled={!dirty || apply.busy}>
            Reset
          </Button>
          <Button
            variant="primary"
            disabled={(!dirty && !stale) || !!error || apply.busy}
            onClick={() => apply.start(wanChoiceOps(draft.choice, c, mwan3.data!, dhcp.data!, firewall.data), { returnTo })}
          >
            Apply
          </Button>
        </div>
      )}
    </FormSection>
  );
}
