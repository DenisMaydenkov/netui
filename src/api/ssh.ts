// Root's SSH public keys (netui.ssh). An error (an older netui on the
// router, without the plugin) hides the keys list.
//
// Keys are written straight to the router (no apply, no rollback, not in
// Change History). Only plain key lines are listed and replaced; the
// router keeps every other line of the file (comments, keys with options)
// as it is and only says how many there are.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { call, read } from './ubus';

export const sshKeysKey = ['netui.ssh', 'keys'] as const;

export interface SshKeys {
  keys: string[];
  /** Lines netui leaves alone: comments, keys with options, unknown types. */
  other: number;
}

export function useSshKeys() {
  const qc = useQueryClient();
  const keys = useQuery({
    queryKey: sshKeysKey,
    queryFn: async (): Promise<SshKeys> => {
      const r = await read<Partial<SshKeys>>('netui.ssh', 'keys');
      return { keys: r.keys ?? [], other: r.other ?? 0 };
    },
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
