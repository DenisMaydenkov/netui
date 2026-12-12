// Add-ons on real OpenWrt: the Full DNS package swapped in by netui's job
// with the router's own DNS really going away mid-swap (it resolves through
// dnsmasq), sites skipping the VPN through it, and what happens when the
// flash is nearly full: the add-on refused before anything installs, and the
// change history keeping to its share.

import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClientOps, deleteClientOps, parseWgConf, type WgConf } from '../../src/model/vpnClient';
import { apply, call, config, ensureWireguard, freeKib, fromLan, installAddon, login, ROUTER_KEY, SERVER_PUB, ssh, until } from './router';

const VIA_VPN = '10.66.0.2';
const packages = () =>
  Number(ssh('if command -v apk >/dev/null; then apk info 2>/dev/null; else opkg list-installed; fi | wc -l').trim());
const FILL = '/root/netui-test-fill';
/** Leave about `kib` free on the flash. */
const fillTo = (kib: number) => ssh(`dd if=/dev/zero of=${FILL} bs=1024 count=$(( $(df -k /overlay | awk 'NR==2{print $4}') - ${kib} )) 2>/dev/null; sync`);

describe('Full DNS package', () => {
  beforeAll(login);

  it('swaps in although the router loses its DNS while dnsmasq is out', async () => {
    const dhcp = ssh('md5sum /etc/config/dhcp');
    const job = await installAddon('dnsfull');
    expect(job.exit, job.log).toBe(0);
    expect(ssh('dnsmasq --version')).toMatch(/ nftset/);
    expect(await until(() => ssh('pidof dnsmasq', true).trim() !== '', 20_000)).toBe(true);
    expect(ssh('md5sum /etc/config/dhcp')).toBe(dhcp);
    expect(ssh('ls /etc/config', true)).not.toMatch(/dhcp-opkg|dhcp\.apk-new/);
    expect(await until(() => /Address/.test(ssh('nslookup downloads.openwrt.org 127.0.0.1 2>&1', true)), 30_000)).toBe(true);
    // Never offered for removal: no DHCP or DNS without it.
    expect((await call<{ error?: string }>('netui.packages', 'remove', { addon: 'dnsfull' })).error).toMatch(/cannot be removed/);
  });

  it('lets a site by name go around the VPN', async () => {
    await ensureWireguard();
    // Asked upstream, as a real site is: dnsmasq fills the set from upstream answers. Its rebind
    // protection takes the documentation address for a private one: off meanwhile (a
    // rebind_domain exception instead makes dnsmasq answer the name itself, NXDOMAIN).
    ssh("uci add_list dhcp.@dnsmasq[0].server='/site.example.net/10.0.2.2'; uci set dhcp.@dnsmasq[0].rebind_protection='0'; uci commit dhcp; /etc/init.d/dnsmasq reload");
    const conf = parseWgConf(
      `[Interface]\nPrivateKey = ${ROUTER_KEY}\nAddress = ${VIA_VPN}/32\n\n[Peer]\nPublicKey = ${SERVER_PUB}\nAllowedIPs = 0.0.0.0/0\nEndpoint = 10.0.2.2:51820\nPersistentKeepalive = 25\n`,
    ) as WgConf;
    const ctx = { network: await config('network'), firewall: await config('firewall'), dhcp: await config('dhcp') };
    await apply(createClientOps(conf, { enabled: true, mode: 'all', devices: [], killSwitch: true, skip: ['site.example.net'], sites: [] }, ctx));
    // A lookup made while the network was still settling (WireGuard was just installed) can sit
    // in the router's cache as a failure: start from an empty one, as a later lookup would.
    ssh('/etc/init.d/dnsmasq restart');
    try {
      expect(await until(() => fromLan('http://198.51.100.10:8000') === VIA_VPN)).toBe(true);
      // Looked up through the router: dnsmasq puts the address in the set, the firewall marks the traffic.
      const site = await until(() => {
        const a = fromLan('http://site.example.net:8000');
        return a && a !== VIA_VPN ? a : '';
      }, 30_000);
      if (!site) {
        let resolved = '(nothing)';
        try {
          resolved = execFileSync('ip', ['netns', 'exec', 'lan', 'getent', 'hosts', 'site.example.net'], { encoding: 'utf8' }).trim();
        } catch {
          // Not resolved: said below.
        }
        console.log('lan resolves:', resolved);
        console.log('lan gets:', fromLan('http://site.example.net:8000') || '(nothing)');
        console.log(ssh('nft list set inet fw4 netui_vpnskip4; ip rule; grep -h -E "nftset|server=|rebind" /var/etc/dnsmasq.conf.*; nslookup -type=a site.example.net 127.0.0.1 2>&1 | tail -3; ip route get 10.0.2.2; logread | grep -i dnsmasq | grep -viE "read /|dhcp" | tail -8', true));
        console.log('upstream log:', execFileSync('tail', ['-8', '/tmp/vm/dns.log'], { encoding: 'utf8' }));
      }
      expect(site).not.toBe('');
      expect(ssh('nft list set inet fw4 netui_vpnskip4')).toMatch(/198\.51\.100\.30/);
    } finally {
      await apply(deleteClientOps({ network: await config('network'), firewall: await config('firewall'), dhcp: await config('dhcp') }));
      ssh("uci del_list dhcp.@dnsmasq[0].server='/site.example.net/10.0.2.2'; uci set dhcp.@dnsmasq[0].rebind_protection='1'; uci commit dhcp; /etc/init.d/dnsmasq reload");
    }
  });
});

describe('a nearly full flash', () => {
  beforeAll(login);
  afterAll(() => {
    ssh(`rm -f ${FILL}; uci -q delete firewall.netui_vm_test; uci commit firewall`, true);
  });

  it('refuses an add-on that does not fit before installing anything', async () => {
    fillTo(200);
    const before = packages();
    const job = await installAddon('upnp');
    expect(job.exit, job.log).toBe(3);
    expect(job.log).toMatch(/Not enough space: needs about \d+\.\d MB, 0\.\d MB free\./);
    expect(packages()).toBe(before);
  });

  it('keeps the change history to a quarter of what is free', async () => {
    ssh(`rm -f ${FILL}`);
    fillTo(800);
    const used = () => Number(ssh('du -sk /etc/netui/history 2>/dev/null | cut -f1 || echo 0').trim() || 0);
    const start = used();
    for (let i = 0; i < 40; i++) {
      await call('netui.history', 'begin', { packages: ['firewall'] });
      // Each change stores the whole firewall config again (about 8 KB).
      ssh(`uci set firewall.netui_vm_test=rule; uci set firewall.netui_vm_test.name="test ${i} $(head -c 600 /dev/urandom | md5sum)"; uci set firewall.netui_vm_test.enabled=0; uci commit firewall`);
      await call('netui.history', 'record', { user: 'test', page: 'vm test' });
    }
    // 40 changes would take about 320 KB; a quarter of ~800 KB is about 200.
    expect(used()).toBeLessThan(260);
    expect(used()).toBeGreaterThan(start);
    expect(freeKib()).toBeGreaterThan(450);
  });
});
