// Root's SSH public keys (netui.ssh). An error (an older netui on the
// router, without the plugin) hides the keys list.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { call, read } from './ubus';

export const sshKeysKey = ['netui.ssh', 'keys'] as const;

export function useSshKeys() {
  const qc = useQueryClient();
  const keys = useQuery({
    queryKey: sshKeysKey,
    queryFn: async () => (await read<{ keys: string[] }>('netui.ssh', 'keys')).keys,
    retry: false,
  });
  return {
    keys,
    save: async (list: string[]) => {
      const r = await call<{ error?: string }>('netui.ssh', 'set_keys', { keys: list });
      if (r?.error) throw new Error(r.error);
      await qc.invalidateQueries({ queryKey: sshKeysKey });
    },
  };
}
