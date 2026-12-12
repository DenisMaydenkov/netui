// netui.ssh for component tests; unseeded routers do not have it.

import type { FakeReadHandler, FakeRouter } from '../fakeRouter';

const keys = new WeakMap<FakeRouter, string[]>();

export function seedSshKeys(r: FakeRouter, list: string[] = []): void {
  keys.set(r, [...list]);
}

export const handle: FakeReadHandler = (object, method, args, router) => {
  if (object !== 'netui.ssh') return undefined;
  const k = keys.get(router);
  if (!k) return undefined;
  if (method === 'keys') return { keys: [...k] };
  if (method === 'set_keys') {
    keys.set(router, [...((args as { keys: string[] }).keys ?? [])]);
    return { result: true };
  }
  return undefined;
};
