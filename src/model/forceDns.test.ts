import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { FILTER_PREFIX } from './contentFilter';
import { forceDnsOps, forceDnsZones, forcedElsewhere, localNets, localServers, readForceDns, upstreamServers } from './forceDns';

const zone = (name: string, extra: Record<string, string> = {}, section = name) => ({
  '.name': section,
  '.type': 'zone',
  '.anonymous': false,
  '.index': 0,
  name,
  network: [name],
  ...extra,
});
const fw = (): UciConfig =>
  ({
    lan: zone('lan'),
    guest: zone('guest'),
    wan: zone('wan', { masq: '1' }),
    netui_tailscale_zone: zone('tailscale', {}, 'netui_tailscale_zone'),
    netui_vpnclient_zone: zone('vpnclient', { masq: '1' }, 'netui_vpnclient_zone'),
  }) as unknown as UciConfig;

const apply = (c: UciConfig, ops: ReturnType<typeof forceDnsOps>) => {
  for (const o of ops) {
    if (o.op === 'add') c[o.name!] = { '.name': o.name!, '.type': o.type, '.anonymous': false, '.index': 9, ...o.values } as UciConfig[string];
    if (o.op === 'delete') delete c[o.section];
    if (o.op === 'set') Object.assign(c[o.section]!, o.values);
    if (o.op === 'unset') for (const k of o.options) delete c[o.section]![k];
  }
  return c;
};

describe('force the router’s DNS', () => {
  it('redirects DNS from the local networks only, IPv4 and IPv6', () => {
    const c = fw();
    expect(forceDnsZones(c)).toEqual(['lan', 'guest']);
    const on = apply(c, forceDnsOps(c, true));
    expect(on.netui_dns_lan).toMatchObject({
      '.type': 'redirect',
      src: 'lan',
      src_dport: '53',
      dest_port: '53',
      proto: ['tcp', 'udp'],
      family: 'any',
      target: 'DNAT',
    });
    expect(readForceDns(on)).toEqual({ on: true, missing: [] });
    // In line: nothing to apply.
    expect(forceDnsOps(on, true)).toEqual([]);
    // Off: every redirect goes.
    expect(Object.keys(apply(on, forceDnsOps(on, false))).filter((n) => n.startsWith('netui_dns_'))).toEqual([]);
  });

  it('covers a network added since, and switches it off on a network with Content Filtering', () => {
    const c = apply(fw(), forceDnsOps(fw(), true));
    c.iot = zone('iot') as unknown as UciConfig[string];
    expect(readForceDns(c)).toEqual({ on: true, missing: ['iot'] });
    expect(forceDnsOps(c, true)).toEqual([expect.objectContaining({ op: 'add', name: 'netui_dns_iot' })]);
    c.f = { '.name': 'f', '.type': 'rule', '.anonymous': false, '.index': 9, name: `${FILTER_PREFIX}guest` } as unknown as UciConfig[string];
    expect(forceDnsZones(c)).toEqual(['lan', 'iot']);
    // Kept, switched off: Content Filtering switches it on again when the filter goes.
    expect(forceDnsOps(c, true)).toEqual([
      { op: 'set', config: 'firewall', section: 'netui_dns_guest', values: { enabled: '0' } },
      expect.objectContaining({ op: 'add', name: 'netui_dns_iot' }),
    ]);
    // Only switched-off redirects left: still on, nothing missing.
    const only = apply(fw(), forceDnsOps(fw(), true));
    for (const z of ['lan', 'guest']) only[`f${z}`] = { '.name': `f${z}`, '.type': 'rule', '.anonymous': false, '.index': 9, name: `${FILTER_PREFIX}${z}` } as unknown as UciConfig[string];
    const off = apply(only, forceDnsOps(only, true));
    expect(off.netui_dns_lan!.enabled).toBe('0');
    expect(readForceDns(off)).toEqual({ on: true, missing: [] });
  });

  const dump = {
    interface: [
      {
        interface: 'lan',
        up: true,
        proto: 'static',
        'ipv4-address': [{ address: '10.0.0.1', mask: 24 }],
        'ipv6-prefix-assignment': [{ address: '2001:db8:1::', mask: 64 }, { address: 'fd00:1::', mask: 64 }],
        'dns-server': [],
      },
      { interface: 'guest', up: true, proto: 'static', 'ipv4-address': [{ address: '10.0.5.1', mask: 24 }] },
      // The upstream router's LAN: private, but not one of ours.
      { interface: 'wan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '192.168.0.20', mask: 24 }], 'dns-server': ['192.168.0.1', '10.0.0.53'] },
      { interface: 'wan6', up: true, proto: 'dhcpv6', 'ipv6-address': [{ address: '2001:db8:ff::2', mask: 64 }], 'dns-server': ['2001:db8:1::53', 'fe80::1%wan'] },
    ],
  };

  it('finds the router’s own DNS servers on a local network, wherever they are set', () => {
    const network = {
      wan: { '.name': 'wan', '.type': 'interface', '.anonymous': false, '.index': 1, proto: 'dhcp', peerdns: '0', dns: ['10.0.5.9'] },
      lan: { '.name': 'lan', '.type': 'interface', '.anonymous': false, '.index': 0, proto: 'static', dns: '10.0.0.10 9.9.9.9' },
    } as unknown as UciConfig;
    const servers = upstreamServers(['10.0.0.10', '192.168.0.53#5353', '10.0.0.7@br-lan', '/lan.example/10.0.0.2', 'fd00:1::53'], network, dump);
    expect(servers).toEqual([
      '10.0.0.10',
      '192.168.0.53',
      '10.0.0.7',
      'fd00:1::53',
      '9.9.9.9',
      '10.0.5.9',
      '192.168.0.1',
      '10.0.0.53',
      '2001:db8:1::53',
      'fe80::1%wan',
    ]);
    const nets = localNets(fw(), dump);
    expect(nets).toEqual([
      { address: '10.0.0.1', mask: 24 },
      { address: '2001:db8:1::', mask: 64 },
      { address: 'fd00:1::', mask: 64 },
      { address: '10.0.5.1', mask: 24 },
    ]);
    // Inside a local subnet only: not the upstream router's own network, and
    // a global IPv6 address in the LAN's prefix counts as much as a ULA.
    expect(localServers(servers, nets)).toEqual({ v4: ['10.0.0.10', '10.0.0.7', '10.0.5.9', '10.0.0.53'], v6: ['fd00:1::53', '2001:db8:1::53'] });
    expect(localServers(['192.168.1.5', 'fd99::1', '1.1.1.1'], nets)).toEqual({ v4: [], v6: [] });
  });

  it('leaves the router’s own upstream servers out through a set fw4 accepts', () => {
    const c = fw();
    // An earlier version wrote a list of negations here, which fw4 skips.
    c.netui_dns_lan = { '.name': 'netui_dns_lan', '.type': 'redirect', '.anonymous': false, '.index': 9, src: 'lan', src_ip: ['!10.0.0.10'], family: 'ipv4' } as unknown as UciConfig[string];
    const ops = forceDnsOps(c, true, { v4: ['10.0.0.10', '10.0.0.53'], v6: [] });
    expect(ops).toContainEqual({ op: 'unset', config: 'firewall', section: 'netui_dns_lan', options: ['src_ip'] });
    const on = apply(c, ops);
    expect(on.netui_dnsskip4).toMatchObject({ '.type': 'ipset', name: 'netui_dnsskip4', family: 'ipv4', match: ['src_ip'], entry: ['10.0.0.10', '10.0.0.53'] });
    expect(on.netui_dnsskip6).toBeUndefined();
    expect(on.netui_dns_guest).toMatchObject({ family: 'ipv4', ipset: '!netui_dnsskip4' });
    expect(on.netui_dns_guest!.src_ip).toBeUndefined();
    // IPv6 keeps its own redirect, without the IPv4 set.
    expect(on.netui_dns_guest_6).toMatchObject({ family: 'ipv6', src_dport: '53', target: 'DNAT' });
    expect(on.netui_dns_guest_6!.ipset).toBeUndefined();
    expect(readForceDns(on)).toEqual({ on: true, missing: [] });

    // An IPv6 server too: its own set on the IPv6 redirects.
    const both = apply(on, forceDnsOps(on, true, { v4: ['10.0.0.10'], v6: ['2001:db8:1::53'] }));
    expect(both.netui_dnsskip4!.entry).toEqual(['10.0.0.10']);
    expect(both.netui_dnsskip6).toMatchObject({ family: 'ipv6', match: ['src_ip'], entry: ['2001:db8:1::53'] });
    expect(both.netui_dns_lan_6).toMatchObject({ ipset: '!netui_dnsskip6' });

    // Back to public servers only: one redirect for both again, sets gone.
    const back = forceDnsOps(both, true);
    expect(back).toContainEqual({ op: 'delete', config: 'firewall', section: 'netui_dns_lan_6' });
    expect(back).toContainEqual({ op: 'delete', config: 'firewall', section: 'netui_dnsskip4' });
    expect(back).toContainEqual({ op: 'delete', config: 'firewall', section: 'netui_dnsskip6' });
    expect(back).toContainEqual(expect.objectContaining({ op: 'set', section: 'netui_dns_lan', values: expect.objectContaining({ family: 'any' }) }));
    expect(back).toContainEqual({ op: 'unset', config: 'firewall', section: 'netui_dns_lan', options: ['ipset'] });

    // Off: the sets go with the redirects.
    expect(Object.keys(apply(both, forceDnsOps(both, false))).filter((n) => n.startsWith('netui_dns'))).toEqual([]);
  });

  it('notices DNS already forced by ad blocking or DNS over HTTPS', () => {
    const section = (type: string, v: Record<string, string>) => ({ config: { '.name': 'config', '.type': type, '.anonymous': false, '.index': 0, ...v } }) as unknown as UciConfig;
    expect(forcedElsewhere(undefined, undefined, false)).toEqual([]);
    // Ad blocking forces DNS while it is on, unless its own setting is off.
    expect(forcedElsewhere(section('adblock-fast', { enabled: '0', force_dns: '1' }), undefined, false)).toEqual([]);
    expect(forcedElsewhere(section('adblock-fast', { enabled: '1' }), undefined, false)).toEqual(['ad blocking']);
    expect(forcedElsewhere(section('adblock-fast', { enabled: '1', force_dns: '0' }), undefined, false)).toEqual([]);
    // DNS over HTTPS while it runs.
    const doh = section('main', { force_dns: '1' });
    expect(forcedElsewhere(undefined, doh, false)).toEqual([]);
    expect(forcedElsewhere(section('adblock-fast', { enabled: '1' }), doh, true)).toEqual(['ad blocking', 'DNS over HTTPS']);
    expect(forcedElsewhere(undefined, section('main', { force_dns: '0' }), true)).toEqual([]);
  });
});
