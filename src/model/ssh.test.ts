import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { describeKey, parseKeys, readSsh, sshOps, validateSsh } from './ssh';

const stock = { cfg: { '.name': 'cfg', '.type': 'dropbear', '.anonymous': true, '.index': 0, PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22' } } as unknown as UciConfig;
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGx0Zm9vYmFyYmF6cXV4 me@mac';

describe('SSH (dropbear)', () => {
  it('reads stock OpenWrt as on, password sign-in, every interface, port 22', () => {
    expect(readSsh(stock)).toEqual({ enabled: true, password: true, lanOnly: false, port: '22' });
    expect(readSsh({}).enabled).toBe(false);
  });

  it('writes both password options and the interface', () => {
    const ops = sshOps({ enabled: true, password: false, lanOnly: true, port: '2222' }, stock);
    expect(ops).toEqual([
      { op: 'set', config: 'dropbear', section: 'cfg', values: { enable: '1', PasswordAuth: 'off', RootPasswordAuth: 'off', Port: '2222', Interface: 'lan' } },
    ]);
    const lan = { cfg: { ...stock.cfg, Interface: 'lan' } } as unknown as UciConfig;
    expect(sshOps({ enabled: false, password: true, lanOnly: false, port: '22' }, lan)[1]).toEqual({
      op: 'unset', config: 'dropbear', section: 'cfg', options: ['Interface'],
    });
    expect(sshOps({ enabled: true, password: true, lanOnly: false, port: '22' }, {})[0]).toMatchObject({ op: 'add', type: 'dropbear' });
  });

  it('refuses a lockout and ports the router uses', () => {
    expect(validateSsh({ enabled: true, password: false, lanOnly: false, port: '22' }, 0).password).toBeTruthy();
    expect(validateSsh({ enabled: true, password: false, lanOnly: false, port: '22' }, 1)).toEqual({});
    expect(validateSsh({ enabled: false, password: false, lanOnly: false, port: '22' }, 0)).toEqual({});
    expect(validateSsh({ enabled: true, password: true, lanOnly: false, port: '80' }, 0).port).toMatch(/already uses/);
    expect(validateSsh({ enabled: true, password: true, lanOnly: false, port: '70000' }, 0).port).toBeTruthy();
  });

  it('takes public keys only, once', () => {
    expect(parseKeys(`${KEY}\n`, [])).toEqual({ keys: [KEY] });
    expect(parseKeys(KEY, [KEY]).error).toMatch(/already/);
    expect(parseKeys('-----BEGIN OPENSSH PRIVATE KEY-----', []).error).toMatch(/private key/);
    expect(parseKeys('command="rm -rf /" ' + KEY, []).error).toBeTruthy();
    expect(describeKey(KEY)).toEqual({ type: 'ed25519', comment: 'me@mac', tail: 'YmF6cXV4' });
  });
});
