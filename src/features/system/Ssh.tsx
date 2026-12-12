// SSH (dropbear) on, password sign-in, LAN only, port, and root's
// keys. Settings go through the apply flow, but its rollback only undoes a
// change that cuts netui's own connection, never one that only locks SSH out:
// the lock-out guards below (and the router's for keys) are what keep root
// able to sign in. Keys are written at once: no rollback, no Change History.

import { useMemo, useState } from 'preact/hooks';
import { useUci } from '../../api/queries';
import { useSshKeys } from '../../api/ssh';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import { useDraft } from '../../lib/useDraft';
import {
  describeKey,
  parseKeys,
  readSsh,
  rootPasswordOrOff,
  sshListen,
  sshOps,
  takenPorts,
  validateSsh,
  type SshDraft,
} from '../../model/ssh';
import { Modal } from '../../components/overlay';
import { IconTrash } from '../../components/icons';
import { SaveRow } from '../../components/SaveRow';
import { Banner, Button, Card, Field, ToggleRow } from '../../components/ui';

const PLAN = { returnTo: '/settings/system' };

export function SshCard() {
  const admin = !getSession()?.readOnly;
  const cfg = useUci('dropbear');
  // Already loaded for the HTTPS card (admins only): its ports are taken.
  const uhttpd = useUci('uhttpd', admin);
  const { keys, save } = useSshKeys();
  const apply = useApply();
  const source = useMemo(() => (cfg.data ? readSsh(cfg.data) : undefined), [cfg.data]);
  const { draft, dirty, reset, update } = useDraft<SshDraft | undefined>(source);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();
  if (!cfg.data || !draft) return null;

  const list = keys.data?.keys ?? [];
  // Unknown (loading, or the router could not say) counts as none.
  const count = list.length;
  const errs = validateSsh(draft, count, takenPorts(uhttpd.data));
  const valid = !errs.port && !errs.password;
  // Turning password sign-in off needs a key netui knows is there.
  const noKeys = draft.password && count === 0;
  const passwordHint = !noKeys
    ? 'Off: only the keys below can sign in.'
    : keys.isError
      ? 'netui could not read the SSH keys, so password sign-in stays on.'
      : keys.isPending
        ? 'Checking the SSH keys…'
        : 'Add an SSH key below before turning this off.';
  const listen = sshListen(cfg.data);
  const lastKey = !rootPasswordOrOff(cfg.data) && count === 1;

  const remove = async (k: string) => {
    setError(undefined);
    try {
      await save(list.filter((x) => x !== k));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Card title="SSH">
      <ToggleRow
        label="SSH"
        hint="Command-line access to the router, for root. netui and LuCI do not need it."
        checked={draft.enabled}
        disabled={!admin}
        onChange={(enabled) => update({ enabled })}
      />
      {draft.enabled && (
        <>
          <ToggleRow
            label="Password sign-in"
            hint={passwordHint}
            checked={draft.password}
            disabled={!admin || noKeys}
            onChange={(password) => update({ password })}
          />
          <ToggleRow
            label="Only from the local network"
            hint={
              listen && listen !== 'lan' && !draft.lanOnly
                ? `Now only on the "${listen}" network. On: the local network instead.`
                : 'Off: also from other networks (guest, VPN) the firewall lets through. The internet never reaches it.'
            }
            checked={draft.lanOnly}
            disabled={!admin}
            onChange={(lanOnly) => update({ lanOnly })}
          />
          <div class="max-w-40 py-2">
            <Field label="Port" stacked error={errs.port}>
              {(id) => (
                <input
                  id={id}
                  class="input font-mono"
                  inputMode="numeric"
                  value={draft.port}
                  disabled={!admin}
                  onInput={(e) => update({ port: e.currentTarget.value.trim() })}
                />
              )}
            </Field>
          </div>
          {errs.password && (
            <Banner tone="warn" role="status">
              {errs.password}
            </Banner>
          )}
        </>
      )}
      <SaveRow dirty={dirty} valid={valid} onReset={reset} onApply={() => void apply.start(sshOps(draft, cfg.data!), PLAN)} />

      {keys.data && (
        <div class="mt-3 border-t border-line pt-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <div>
              <div class="font-medium">SSH keys</div>
              <div class="text-xs text-muted">
                Sign in as root without a password. Adding or removing a key takes effect at once; Change History does
                not list it.
              </div>
            </div>
            {admin && <Button onClick={() => setAdding(true)}>Add Key</Button>}
          </div>
          {list.length === 0 ? (
            <p class="text-sm text-muted">No keys yet.</p>
          ) : (
            <ul class="divide-y divide-line" aria-label="SSH keys">
              {list.map((k) => {
                const d = describeKey(k);
                return (
                  <li key={k} class="flex items-center justify-between gap-3 py-2">
                    <div class="min-w-0">
                      <div class="truncate">{d.comment || 'No name'}</div>
                      <div class="font-mono text-xs text-muted">
                        {d.type} …{d.tail}
                      </div>
                    </div>
                    {admin && (
                      <Button
                        aria-label={`Remove ${d.comment || d.tail}`}
                        disabled={lastKey}
                        title={lastKey ? 'Password sign-in is off: this key is the only way in.' : undefined}
                        onClick={() => void remove(k)}
                      >
                        <IconTrash size={14} />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {!!keys.data?.other && (
            <p class="mt-2 text-xs text-muted">
              The keys file has {keys.data.other} more {keys.data.other === 1 ? 'line' : 'lines'} netui does not show
              (comments, keys with options). They are kept as they are.
            </p>
          )}
          {error && (
            <div class="mt-2">
              <Banner tone="bad" role="alert">
                {error}
              </Banner>
            </div>
          )}
        </div>
      )}
      {adding && <AddKey existing={list} save={save} onClose={() => setAdding(false)} />}
    </Card>
  );
}

function AddKey({ existing, save, onClose }: { existing: string[]; save: (l: string[]) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const parsed = parseKeys(text, existing);
  const add = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await save([...existing, ...parsed.keys]);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add SSH Key"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !!parsed.error} onClick={() => void add()}>
            Add
          </Button>
        </>
      }
    >
      <div class="space-y-3">
        <Field label="Public key" stacked hint="The contents of a .pub file, like ~/.ssh/id_ed25519.pub." error={text.trim() ? parsed.error : undefined}>
          {(id) => (
            <textarea
              id={id}
              class="input h-28 font-mono text-xs"
              spellcheck={false}
              value={text}
              onInput={(e) => setText(e.currentTarget.value)}
            />
          )}
        </Field>
        {error && (
          <Banner tone="bad" role="alert">
            {error}
          </Banner>
        )}
      </div>
    </Modal>
  );
}
