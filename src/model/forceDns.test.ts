import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { FILTER_PREFIX } from './contentFilter';
import { forceDnsOps, forceDnsZones, localServers, readForceDns } from './forceDns';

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

  it('covers a network added since, and leaves out one with Content Filtering', () => {
    const c = apply(fw(), forceDnsOps(fw(), true));
    c.iot = zone('iot') as unknown as UciConfig[string];
    expect(readForceDns(c)).toEqual({ on: true, missing: ['iot'] });
    expect(forceDnsOps(c, true)).toEqual([expect.objectContaining({ op: 'add', name: 'netui_dns_iot' })]);
    c.f = { '.name': 'f', '.type': 'rule', '.anonymous': false, '.index': 9, name: `${FILTER_PREFIX}guest` } as unknown as UciConfig[string];
    expect(forceDnsZones(c)).toEqual(['lan', 'iot']);
    expect(forceDnsOps(c, true)).toEqual([
      { op: 'delete', config: 'firewall', section: 'netui_dns_guest' },
      expect.objectContaining({ op: 'add', name: 'netui_dns_iot' }),
    ]);
  });

  it('leaves out the router’s own upstream servers on a local network', () => {
    expect(localServers(['10.0.0.10', '9.9.9.9', '192.168.1.5#5353', '/lan.example/10.0.0.2', 'fd00::53'])).toEqual({ v4: ['10.0.0.10', '192.168.1.5'], v6: ['fd00::53'] });
    const on = apply(fw(), forceDnsOps(fw(), true, ['10.0.0.10', '1.1.1.1']));
    expect(on.netui_dns_lan).toMatchObject({ family: 'ipv4', src_ip: ['!10.0.0.10'] });
    // IPv6 keeps its own redirect, without the IPv4 exception.
    expect(on.netui_dns_lan_6).toMatchObject({ family: 'ipv6', src_dport: '53', target: 'DNAT' });
    expect(on.netui_dns_lan_6!.src_ip).toBeUndefined();
    expect(readForceDns(on)).toEqual({ on: true, missing: [] });
    // Back to public servers only: one redirect for both again.
    const ops = forceDnsOps(on, true, ['1.1.1.1']);
    expect(ops).toContainEqual({ op: 'delete', config: 'firewall', section: 'netui_dns_lan_6' });
    expect(ops).toContainEqual(expect.objectContaining({ op: 'set', section: 'netui_dns_lan', values: expect.objectContaining({ family: 'any' }) }));
    expect(ops).toContainEqual({ op: 'unset', config: 'firewall', section: 'netui_dns_lan', options: ['src_ip'] });
  });
});
