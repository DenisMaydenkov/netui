import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { describeKey, parseKeys, readSsh, rootPasswordOrOff, sshListen, sshOps, takenPorts, validateSsh } from './ssh';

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

  it('leaves the password options and the interface alone unless they were changed', () => {
    // Password sign-in for others, not for root: shown as off, kept as it is.
    const mixed = { cfg: { ...stock.cfg, RootPasswordAuth: 'off', Interface: 'guest' } } as unknown as UciConfig;
    expect(readSsh(mixed)).toMatchObject({ password: false, lanOnly: false });
    expect(sshOps({ ...readSsh(mixed), port: '2222' }, mixed)).toEqual([
      { op: 'set', config: 'dropbear', section: 'cfg', values: { enable: '1', Port: '2222' } },
    ]);
    // Turned on: both.
    expect(sshOps({ ...readSsh(mixed), password: true }, mixed)[0]).toMatchObject({ values: { PasswordAuth: 'on', RootPasswordAuth: 'on' } });
  });

  it('honors DirectInterface, which takes precedence over Interface', () => {
    const direct = { cfg: { ...stock.cfg, DirectInterface: 'lan', Interface: 'wan' } } as unknown as UciConfig;
    expect(readSsh(direct).lanOnly).toBe(true);
    expect(sshListen(direct)).toBe('lan');
    expect(sshOps({ ...readSsh(direct), lanOnly: false }, direct)[1]).toEqual({
      op: 'unset', config: 'dropbear', section: 'cfg', options: ['DirectInterface', 'Interface'],
    });
    const other = { cfg: { ...stock.cfg, DirectInterface: 'guest' } } as unknown as UciConfig;
    expect(readSsh(other).lanOnly).toBe(false);
    expect(sshOps({ ...readSsh(other), lanOnly: true }, other)[0]).toMatchObject({ values: { DirectInterface: 'lan' } });
  });

  it('knows when root can still sign in with a password', () => {
    const off = (o: Record<string, string>) => ({ cfg: { ...stock.cfg, ...o } }) as unknown as UciConfig;
    expect(rootPasswordOrOff(stock)).toBe(true);
    expect(rootPasswordOrOff(off({ PasswordAuth: 'off' }))).toBe(false);
    expect(rootPasswordOrOff(off({ RootPasswordAuth: '0' }))).toBe(false);
    expect(rootPasswordOrOff(off({ PasswordAuth: 'off', enable: '0' }))).toBe(true);
    // A second instance that still takes passwords.
    const two = { ...off({ PasswordAuth: 'off' }), b: { '.name': 'b', '.type': 'dropbear', '.anonymous': false, '.index': 1, Port: '2222' } } as unknown as UciConfig;
    expect(rootPasswordOrOff(two)).toBe(true);
  });

  it('counts the web server ports as taken', () => {
    const uhttpd = {
      main: { '.name': 'main', '.type': 'uhttpd', '.anonymous': false, '.index': 0, listen_http: ['0.0.0.0:8080', '[::]:8080'], listen_https: ['0.0.0.0:8443'] },
    } as unknown as UciConfig;
    const taken = takenPorts(uhttpd);
    expect(validateSsh({ enabled: true, password: true, lanOnly: false, port: '8443' }, 0, taken).port).toMatch(/already uses port 8443/);
    expect(taken.has(8080) && taken.has(53)).toBe(true);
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
    expect(parseKeys(KEY + '\u0007', []).error).toBeTruthy();
    expect(describeKey(KEY)).toEqual({ type: 'ed25519', comment: 'me@mac', tail: 'YmF6cXV4' });
  });
});
