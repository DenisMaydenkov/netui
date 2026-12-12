// A VPN service whose provider file carries IPv6 (AllowedIPs ::/0 and an
// IPv6 address): IPv6 from the router and from LAN devices goes through the
// tunnel too. The provider gives the router one IPv6 address in the tunnel,
// so LAN devices' IPv6 has to leave with it (the server only accepts that
// address from this peer). echo.py answers with the address a request came
// from: fd66::2 means through the tunnel.

import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClientOps, deleteClientOps, normalizeVpnClient, parseWgConf, type WgConf } from '../../src/model/vpnClient';
import { apply, config, ensureWireguard, fromLan, login, ROUTER_KEY, SERVER_PUB, ssh, until } from './router';

const ECHO6 = 'http://[2001:db8:66::10]:8000';
const CONF = `[Interface]
PrivateKey = ${ROUTER_KEY}
Address = 10.66.0.2/32, fd66::2/128

[Peer]
PublicKey = ${SERVER_PUB}
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = 10.0.2.2:51820
PersistentKeepalive = 25
`;

const ctx = async () => ({ network: await config('network'), firewall: await config('firewall'), dhcp: await config('dhcp') });
const ip = (...args: string[]) => execFileSync('ip', args, { encoding: 'utf8' });

describe('VPN service with IPv6', () => {
  beforeAll(async () => {
    await login();
    await ensureWireguard();
  });

  it('sends IPv6 from the router and from LAN devices through the tunnel', async () => {
    const conf = parseWgConf(CONF) as WgConf;
    expect(conf.ipv6).toBe(true);
    await apply(createClientOps(conf, { enabled: true, mode: 'all', devices: [], killSwitch: false, skip: [], sites: [] }, await ctx()));
    try {
      expect(await until(() => /\t[1-9]\d*$/m.test(ssh('wg show vpnclient latest-handshakes', true)), 60_000)).toBe(true);

      // The router's own IPv6 leaves with its tunnel address.
      expect(await until(() => ssh(`wget -qO- -T 8 '${ECHO6}'`, true).trim() === 'fd66::2', 30_000)).toBe(true);

      // A LAN device: its address from the router's prefix, and a default route through the router
      // (which a router with IPv6 on its WAN announces; this VM's WAN has none).
      const routerLL = /inet6 (fe80::[0-9a-f:]+)/.exec(ssh('ip -6 addr show dev br-lan scope link'))![1]!;
      expect(await until(() => / scope global /.test(ip('-n', 'lan', '-6', 'addr', 'show', 'dev', 'lan0')), 30_000)).toBe(true);
      ip('-n', 'lan', '-6', 'route', 'replace', 'default', 'via', routerLL, 'dev', 'lan0');
      const seen = await until(() => fromLan(ECHO6, ['-6', '-g']), 30_000);
      expect(seen).toBe('fd66::2');

      // IPv4 still through it, and the card says IPv6 is too.
      expect(fromLan('http://198.51.100.10:8000')).toBe('10.66.0.2');
      const c = await ctx();
      expect(normalizeVpnClient(c.network, c.firewall, undefined, undefined, 0, c.dhcp)!.ipv6Route).toBe('tunnel');
    } finally {
      await apply(deleteClientOps(await ctx()));
    }
  });
});
