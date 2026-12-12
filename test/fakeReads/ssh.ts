// netui.ssh for component tests; unseeded routers do not have it. Like the
// router's plugin: plain keys are listed, other lines only counted (and kept),
// and the last key stays while root cannot sign in with a password.

import type { UciConfig } from '../../src/api/types';
import type { FakeReadHandler, FakeRouter } from '../fakeRouter';

// model/ssh's rootPasswordOrOff, written out: importing the model here would
// import api/ubus, which the tests mock with this very router (a cycle).
const on = (v: unknown) => v === undefined || ['1', 'on', 'true', 'yes', 'enabled'].includes(String(v));
function rootPasswordOrOff(cfg: UciConfig): boolean {
  const running = Object.values(cfg).filter((s) => s['.type'] === 'dropbear' && on(s.enable));
  return running.length === 0 || running.some((s) => on(s.PasswordAuth) && on(s.RootPasswordAuth) && on(s.RootLogin));
}

const keys = new WeakMap<FakeRouter, { keys: string[]; other: number }>();

export function seedSshKeys(r: FakeRouter, list: string[] = [], other = 0): void {
  keys.set(r, { keys: [...list], other });
}

export const handle: FakeReadHandler = (object, method, args, router) => {
  if (object !== 'netui.ssh') return undefined;
  const k = keys.get(router);
  if (!k) return undefined;
  if (method === 'keys') return { keys: [...k.keys], other: k.other };
  if (method === 'set_keys') {
    const next = [...((args as { keys: string[] }).keys ?? [])];
    if (k.keys.length && !next.length && !rootPasswordOrOff(router.configs.dropbear ?? {}))
      return { error: 'Password sign-in is off: keep at least one key, or turn password sign-in on first.' };
    keys.set(router, { keys: next, other: k.other });
    return { result: true };
  }
  return undefined;
};
