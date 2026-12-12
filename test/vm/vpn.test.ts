// The VPN service on real OpenWrt: netui's model writes the config (as the UI
// does), netifd, the firewall and WireGuard do the rest, and traffic from a
// LAN device and from the router shows where it actually went. echo.py
// answers with the address a request came from: the router's address in the
// tunnel (10.66.0.2) means through the VPN.

import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createClientOps,
  deleteClientOps,
  editClientOps,
  clientDraft,
  normalizeVpnClient,
  parseWgConf,
  SITES_SET4,
  type ClientDraft,
  type WgConf,
} from '../../src/model/vpnClient';
import { apply, config, ensureWireguard, fromLan, installAddon, login, ROUTER_KEY, SERVER_PUB, ssh, until } from './router';

const VIA_VPN = '10.66.0.2';
const ECHO = 'http://198.51.100.10:8000';
const SKIPPED = 'http://198.51.100.20:8000';
/** 198.51.100.30, looked up through the router (test/vm/run.sh). */
const SITE = 'http://site.example.net:8000';

// No DNS line: nothing answers DNS inside this test tunnel.
const CONF = `[Interface]
PrivateKey = ${ROUTER_KEY}
Address = ${VIA_VPN}/32

[Peer]
PublicKey = ${SERVER_PUB}
AllowedIPs = 0.0.0.0/0
Endpoint = 10.0.2.2:51820
PersistentKeepalive = 25
`;

const ctx = async () => ({ network: await config('network'), firewall: await config('firewall'), dhcp: await config('dhcp') });
const current = async () => {
  const c = await ctx();
  return { c, v: normalizeVpnClient(c.network, c.firewall, undefined, undefined, 0, c.dhcp)! };
};
const handshake = () => until(() => /\t[1-9]\d*$/m.test(ssh('wg show vpnclient latest-handshakes', true)), 60_000);
const lanMac = () => /link\/ether (\S+)/.exec(execFileSync('ip', ['-n', 'lan', 'link', 'show', 'lan0'], { encoding: 'utf8' }))![1]!;

describe('VPN service', () => {
  beforeAll(async () => {
    await login();
    await ensureWireguard();
  });

  it('sends the LAN and the router through the tunnel, and a skipped address around it', async () => {
    const draft: ClientDraft = { enabled: true, mode: 'all', devices: [], killSwitch: false, skip: ['198.51.100.20'], sites: [] };
    await apply(createClientOps(parseWgConf(CONF) as WgConf, draft, await ctx()));
    expect(await handshake()).toBe(true);

    expect(await until(() => fromLan(ECHO) === VIA_VPN)).toBe(true);
    const direct = fromLan(SKIPPED);
    expect(direct).not.toBe('');
    expect(direct).not.toBe(VIA_VPN);
    expect(ssh(`wget -qO- ${ECHO}`).trim()).toBe(VIA_VPN);

    const rules = ssh('ip rule');
    // A bare address once became a rule without `dest`: everything around the VPN.
    expect(rules).toMatch(/^5300:\s+from all to 198\.51\.100\.20 lookup main$/m);
    expect(rules).not.toMatch(/^5300:\s+from all lookup main$/m);
    // After Tailscale's rules (5210-5270), ahead of main.
    for (const p of [...rules.matchAll(/^(\d+):.*lookup 1051/gm)].map((m) => Number(m[1]))) expect(p).toBeGreaterThan(5270);
  });

  it('kill switch: nothing but skipped addresses while the tunnel is down', async () => {
    const { c, v } = await current();
    await apply(editClientOps(v, { ...clientDraft(v, () => undefined), killSwitch: true }, c));
    ssh('ifdown vpnclient');
    try {
      expect(await until(() => fromLan(ECHO) === '', 20_000)).toBe(true);
      expect(fromLan(SKIPPED)).not.toBe('');
    } finally {
      ssh('ifup vpnclient');
    }
    expect(await handshake()).toBe(true);
    expect(await until(() => fromLan(ECHO) === VIA_VPN)).toBe(true);
  });

  it('refuses IPv6 around a tunnel without it, keeping link-local IPv6', async () => {
    const rules = ssh('ip -6 rule');
    expect(rules).toMatch(/^5320:\s+from all iif br-lan unreachable$/m);
    expect(rules).toMatch(/^5320:\s+from all iif lo unreachable$/m);
    // (No route lookup to show it: this VM's WAN has no IPv6, so any lookup is unreachable anyway.)
    expect(ssh('ip -6 route get fe80::1 oif br-lan 2>&1', true)).not.toMatch(/unreachable/i);
    const { v } = await current();
    expect(v.ipv6Route).toBe('blocked');
  });

  it('chosen devices: only they go through it, and their IPv6 is refused by MAC', async () => {
    const { c, v } = await current();
    const mac = lanMac();
    await apply(
      editClientOps(v, { ...clientDraft(v, () => undefined), mode: 'some', devices: [{ ip: '192.168.1.100', mac }], killSwitch: false }, c),
    );
    expect(await until(() => fromLan(ECHO) === VIA_VPN)).toBe(true);
    // The router itself is not a chosen device.
    expect(ssh(`wget -qO- ${ECHO}`).trim()).not.toBe(VIA_VPN);
    expect(ssh('nft list chain inet fw4 forward_lan')).toMatch(new RegExp(`ether saddr ${mac}.*netui: VPN blocks IPv6`, 'i'));
  });

  it('chosen sites: only the listed address and site go through it', async () => {
    // Sites by name need the full dnsmasq (addons.test.ts installs it; this may run alone).
    if (!/ nftset/.test(ssh('dnsmasq --version', true))) {
      const job = await installAddon('dnsfull');
      expect(job.exit, job.log).toBe(0);
      await login();
    }
    // site.example.net from the upstream test server, as in addons.test.ts (rebind protection
    // takes its documentation address for a private one).
    ssh("uci add_list dhcp.@dnsmasq[0].server='/site.example.net/10.0.2.2'; uci set dhcp.@dnsmasq[0].rebind_protection='0'; uci commit dhcp; /etc/init.d/dnsmasq reload");
    try {
      const { c, v } = await current();
      const sites = ['198.51.100.10', 'site.example.net'];
      await apply(editClientOps(v, { ...clientDraft(v, () => undefined), mode: 'sites', devices: [], sites, killSwitch: false }, c));
      expect((await current()).v).toMatchObject({ mode: 'sites', sites });
      // Start from an empty cache: an earlier lookup would not fill the set.
      ssh('/etc/init.d/dnsmasq restart');

      expect(await until(() => fromLan(ECHO) === VIA_VPN)).toBe(true);
      expect(await until(() => fromLan(SITE) === VIA_VPN, 30_000)).toBe(true);
      expect(ssh(`nft list set inet fw4 ${SITES_SET4}`)).toMatch(/198\.51\.100\.30/);
      // Everything else goes out directly, the router's own traffic too.
      const direct = fromLan(SKIPPED);
      expect(direct).not.toBe('');
      expect(direct).not.toBe(VIA_VPN);
      expect(ssh(`wget -qO- ${ECHO}`).trim()).not.toBe(VIA_VPN);

      // The kill switch blocks only them while the tunnel is down.
      const now = await current();
      await apply(editClientOps(now.v, { ...clientDraft(now.v, () => undefined), killSwitch: true }, now.c));
      ssh('ifdown vpnclient');
      try {
        expect(await until(() => fromLan(ECHO) === '', 20_000)).toBe(true);
        expect(fromLan(SITE)).toBe('');
        expect(fromLan(SKIPPED)).not.toBe('');
      } finally {
        ssh('ifup vpnclient');
      }
      expect(await handshake()).toBe(true);
      expect(await until(() => fromLan(ECHO) === VIA_VPN)).toBe(true);
    } finally {
      ssh("uci del_list dhcp.@dnsmasq[0].server='/site.example.net/10.0.2.2'; uci set dhcp.@dnsmasq[0].rebind_protection='1'; uci commit dhcp; /etc/init.d/dnsmasq reload");
    }
  });

  it('removing it puts everything back', async () => {
    const c = await ctx();
    await apply(deleteClientOps(c));
    expect(ssh('ip rule')).not.toMatch(/^53\d\d:/m);
    expect(ssh('ip -6 rule')).not.toMatch(/^53\d\d:/m);
    expect(ssh('ip link show vpnclient 2>&1', true)).toMatch(/does not exist/);
    const direct = fromLan(ECHO);
    expect(direct).not.toBe('');
    expect(direct).not.toBe(VIA_VPN);
  });
});
