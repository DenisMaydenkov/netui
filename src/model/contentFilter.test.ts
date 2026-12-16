import { describe, expect, it } from 'vitest';
import { wrxFixtures } from '../../test/fixtures';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { Subnet } from './network';
import { filterOps, normalizeFilters } from './contentFilter';
import { filterForceDnsOps, forceDnsOps, forceDnsZones, readForceDns } from './forceDns';
import { normalizeTrafficRules } from './trafficRules';
import { policyMatrix } from './policy';

const subnets: Subnet[] = [
  { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
  { network: 'iot', address: '192.168.10.0', prefix: 24, gateway: '192.168.10.1' },
];

function router() {
  const f = wrxFixtures('vlan');
  return new FakeRouter({ network: f.uci.network(), dhcp: f.uci.dhcp(), firewall: f.uci.firewall() });
}

const read = (r: FakeRouter) => normalizeFilters(['lan', 'iot'], r.current('dhcp')!, r.current('firewall')!);
const ctx = (r: FakeRouter) => ({ dhcp: r.current('dhcp')!, fw: r.current('firewall')!, subnets });

describe('content filtering', () => {
  it('starts off on the recorded router', () => {
    expect(read(router())).toEqual([
      { network: 'lan', level: 'none', pool: 'lan', zone: 'lan', rule: undefined, rules: [], uncovered: [], foreignDns: [], incomplete: false },
      { network: 'iot', level: 'none', pool: 'iot', zone: 'iot', rule: undefined, rules: [], uncovered: [], foreignDns: [], incomplete: false },
    ]);
  });

  it('turns on family filtering for a network: DHCP DNS plus a bypass block', () => {
    const r = router();
    const [, iot] = read(r);
    const ops = filterOps(iot!, 'family', ctx(r));
    expect(ops).toEqual([
      {
        op: 'set',
        config: 'dhcp',
        section: 'iot',
        values: { dhcp_option: ['6,1.1.1.3,1.0.0.3'], dns: ['2606:4700:4700::1113', '2606:4700:4700::1003'] },
      },
      {
        op: 'add',
        config: 'firewall',
        type: 'rule',
        values: {
          name: 'netui: filter iot',
          src: 'iot',
          dest: 'wan',
          dest_ip: ['!1.1.1.3', '!1.0.0.3', '!2606:4700:4700::1113', '!2606:4700:4700::1003'],
          proto: ['tcp', 'udp'],
          dest_port: ['53', '853'],
          target: 'REJECT',
        },
      },
    ]);
    stageOn(r, ops);
    expect(read(r)[1]).toMatchObject({ level: 'family', incomplete: false });
    // Shows up in the matrix, not in the traffic rule list.
    expect(normalizeTrafficRules({ fw: r.current('firewall')!, subnets })).toHaveLength(3);
    expect(policyMatrix(r.current('firewall')!).cell('iot', 'wan').rules.map((x) => x.name)).toEqual(['netui: filter iot']);
  });

  it('switches level and turns off, keeping foreign dhcp options', () => {
    const r = router();
    r.configs.dhcp!.lan!.dhcp_option = ['3,192.168.1.1', '42,192.168.1.1'];
    stageOn(r, filterOps(read(r)[0]!, 'family', ctx(r)));
    expect(r.current('dhcp')!.lan!.dhcp_option).toEqual(['3,192.168.1.1', '42,192.168.1.1', '6,1.1.1.3,1.0.0.3']);

    const malware = filterOps(read(r)[0]!, 'malware', ctx(r));
    stageOn(r, malware);
    expect(read(r)[0]).toMatchObject({ level: 'malware', incomplete: false });
    expect(r.current('dhcp')!.lan!.dhcp_option).toEqual(['3,192.168.1.1', '42,192.168.1.1', '6,1.1.1.2,1.0.0.2']);
    expect(r.current('firewall')![read(r)[0]!.rule!]!.dest_ip).toEqual([
      '!1.1.1.2',
      '!1.0.0.2',
      '!2606:4700:4700::1112',
      '!2606:4700:4700::1002',
    ]);

    stageOn(r, filterOps(read(r)[0]!, 'none', ctx(r)));
    expect(read(r)[0]).toMatchObject({ level: 'none', rule: undefined });
    expect(r.current('dhcp')!.lan!.dhcp_option).toEqual(['3,192.168.1.1', '42,192.168.1.1']);
    expect(r.current('dhcp')!.lan!.dns).toBeUndefined();
  });

  it('overrides custom DNS in place and only removes its own servers', () => {
    const r = router();
    r.configs.dhcp!.lan!.dhcp_option = ['3,192.168.1.1', '6,9.9.9.9', '42,192.168.1.1'];
    r.configs.dhcp!.lan!.dns = ['2620:fe::fe'];
    const [lan] = read(r);
    expect(lan).toMatchObject({ level: 'none', foreignDns: ['9.9.9.9', '2620:fe::fe'] });
    expect(lan!.blocker).toBeUndefined();

    stageOn(r, filterOps(lan!, 'malware', ctx(r)));
    expect(r.current('dhcp')!.lan!.dhcp_option).toEqual(['3,192.168.1.1', '6,1.1.1.2,1.0.0.2', '42,192.168.1.1']);
    expect(r.current('dhcp')!.lan!.dns).toEqual(['2606:4700:4700::1112', '2606:4700:4700::1002']);
    expect(read(r)[0]).toMatchObject({ level: 'malware', foreignDns: [] });

    // Someone sets custom DNS again on the Networks page; switching the filter off keeps it.
    r.current('dhcp')!.lan!.dhcp_option = ['3,192.168.1.1', '6,8.8.8.8', '42,192.168.1.1'];
    const now = read(r)[0]!;
    expect(now).toMatchObject({ level: 'malware', incomplete: true });
    stageOn(r, filterOps(now, 'none', ctx(r)));
    expect(r.current('dhcp')!.lan!.dhcp_option).toEqual(['3,192.168.1.1', '6,8.8.8.8', '42,192.168.1.1']);
    expect(r.current('dhcp')!.lan!.dns).toBeUndefined();
    expect(read(r)[0]).toMatchObject({ level: 'none', rule: undefined });
  });

  it('blocks other DNS on every way out, and repairs a filter set before a way out was added', () => {
    const r = router();
    stageOn(r, filterOps(read(r)[0]!, 'family', ctx(r)));
    expect(read(r)[0]).toMatchObject({ level: 'family', incomplete: false, uncovered: [] });

    // A VPN service set up afterwards: DNS leaving through it is not blocked.
    r.handle('uci', 'add', { config: 'firewall', type: 'zone', name: 'vpn_zone', values: { name: 'vpnclient', network: ['vpnclient'], input: 'REJECT', forward: 'REJECT', masq: '1' } });
    r.handle('uci', 'add', { config: 'firewall', type: 'forwarding', name: 'lan_vpn', values: { src: 'lan', dest: 'vpnclient' } });
    const gap = read(r)[0]!;
    expect(gap).toMatchObject({ level: 'family', incomplete: true, uncovered: ['vpnclient'] });

    // Repair: the same level again adds the missing rule and leaves the first alone.
    const repair = filterOps(gap, 'family', ctx(r));
    expect(repair).toEqual([
      {
        op: 'add',
        config: 'firewall',
        type: 'rule',
        values: {
          name: 'netui: filter lan',
          src: 'lan',
          dest: 'vpnclient',
          dest_ip: ['!1.1.1.3', '!1.0.0.3', '!2606:4700:4700::1113', '!2606:4700:4700::1003'],
          proto: ['tcp', 'udp'],
          dest_port: ['53', '853'],
          target: 'REJECT',
        },
      },
    ]);
    stageOn(r, repair);
    const whole = read(r)[0]!;
    expect(whole).toMatchObject({ level: 'family', incomplete: false, uncovered: [] });
    expect(whole.rules).toHaveLength(2);

    // A rule switched off by hand is a hole too; repairing switches it back on.
    r.handle('uci', 'set', { config: 'firewall', section: whole.rules[1]!, values: { enabled: '0' } });
    expect(read(r)[0]).toMatchObject({ incomplete: true, uncovered: ['vpnclient'] });
    stageOn(r, filterOps(read(r)[0]!, 'family', ctx(r)));
    expect(read(r)[0]).toMatchObject({ incomplete: false, uncovered: [] });

    // Both levels switch together, and off removes both rules.
    stageOn(r, filterOps(read(r)[0]!, 'malware', ctx(r)));
    expect(read(r)[0]).toMatchObject({ level: 'malware', incomplete: false });
    stageOn(r, filterOps(read(r)[0]!, 'none', ctx(r)));
    expect(read(r)[0]).toMatchObject({ level: 'none', rules: [], incomplete: false });

    // The way out gone again: its rule goes with the next change.
    stageOn(r, filterOps(read(r)[0]!, 'family', ctx(r)));
    r.handle('uci', 'delete', { config: 'firewall', section: 'vpn_zone' });
    expect(read(r)[0]).toMatchObject({ level: 'family', incomplete: false });
    stageOn(r, filterOps(read(r)[0]!, 'malware', ctx(r)));
    expect(read(r)[0]!.rules).toHaveLength(1);
  });

  it('counts only the ways out the filtered network can use', () => {
    const r = router();
    r.handle('uci', 'add', { config: 'firewall', type: 'zone', name: 'vpn_zone', values: { name: 'vpnclient', network: ['vpnclient'], input: 'REJECT', forward: 'REJECT', masq: '1' } });
    r.handle('uci', 'add', { config: 'firewall', type: 'forwarding', name: 'lan_vpn', values: { src: 'lan', dest: 'vpnclient' } });
    const [, iot] = read(r);
    const ops = filterOps(iot!, 'family', ctx(r));
    expect(ops.flatMap((o) => (o.op === 'add' ? [o.values.dest] : []))).toEqual(['wan']);
    stageOn(r, ops);
    expect(read(r)[1]).toMatchObject({ level: 'family', incomplete: false, uncovered: [] });
    // The LAN does use it: both.
    expect(filterOps(read(r)[0]!, 'family', ctx(r)).filter((o) => o.op === 'add')).toHaveLength(2);
  });

  it('flags a half-applied filter', () => {
    const r = router();
    r.configs.dhcp!.iot!.dhcp_option = ['6,1.1.1.2,1.0.0.2'];
    expect(read(r)[1]).toMatchObject({ level: 'malware', incomplete: true });
  });

  it('narrows a shared zone by subnet and stays IPv4-only there', () => {
    const r = router();
    r.configs.firewall!.cfg02dc81!.network = ['lan', 'iot'];
    r.configs.firewall!.cfg0fdc81!.network = [];
    const [, iot] = read(r);
    const add = filterOps(iot!, 'malware', ctx(r))[1]!;
    expect(add).toMatchObject({
      op: 'add',
      values: { src: 'lan', src_ip: '192.168.10.0/24', dest_ip: ['!1.1.1.2', '!1.0.0.2'] },
    });
  });

  it('switches the router-DNS redirect off for a filter and on again without it', () => {
    const r = router();
    stageOn(r, forceDnsOps(r.current('firewall')!, true));
    expect(r.current('firewall')!.netui_dns_iot).toBeDefined();
    const on = [...filterOps(read(r)[1]!, 'family', ctx(r)), ...filterForceDnsOps(ctx(r).fw, 'iot', true)];
    expect(on).toContainEqual({ op: 'set', config: 'firewall', section: 'netui_dns_iot', values: { enabled: '0' } });
    expect(on.some((o) => o.op !== 'add' && o.section === 'netui_dns_lan')).toBe(false);
    // Without force DNS: nothing.
    expect(filterForceDnsOps(router().current('firewall')!, 'iot', true)).toEqual([]);
    stageOn(r, on);
    // Still on, and in line with what DNS Settings would write.
    expect(readForceDns(r.current('firewall')!)).toEqual({ on: true, missing: [] });
    expect(forceDnsOps(r.current('firewall')!, true)).toEqual([]);
    // Another level: nothing to switch.
    expect(filterForceDnsOps(ctx(r).fw, 'iot', true)).toEqual([]);
    const off = [...filterOps(read(r)[1]!, 'none', ctx(r)), ...filterForceDnsOps(ctx(r).fw, 'iot', false)];
    expect(off).toContainEqual({ op: 'unset', config: 'firewall', section: 'netui_dns_iot', options: ['enabled'] });
    stageOn(r, off);
    expect(r.current('firewall')!.netui_dns_iot!.enabled).toBeUndefined();
    expect(forceDnsOps(r.current('firewall')!, true)).toEqual([]);
  });

  it('keeps the zone’s redirect off while another network in it is filtered', () => {
    const r = router();
    r.configs.firewall!.cfg02dc81!.network = ['lan', 'iot'];
    r.configs.firewall!.cfg0fdc81!.network = [];
    stageOn(r, forceDnsOps(r.current('firewall')!, true));
    const [lan, iot] = read(r);
    stageOn(r, [...filterOps(lan!, 'family', ctx(r)), ...filterForceDnsOps(ctx(r).fw, 'lan', true)]);
    stageOn(r, [...filterOps(iot!, 'family', ctx(r)), ...filterForceDnsOps(ctx(r).fw, 'iot', true)]);
    expect(r.current('firewall')!.netui_dns_lan!.enabled).toBe('0');
    expect(filterForceDnsOps(ctx(r).fw, 'iot', false)).toEqual([]);
    // The last one in the zone: on again.
    stageOn(r, filterOps(read(r)[1]!, 'none', ctx(r)));
    expect(filterForceDnsOps(ctx(r).fw, 'lan', false)).toEqual([{ op: 'unset', config: 'firewall', section: 'netui_dns_lan', options: ['enabled'] }]);
  });

  it('never sends DNS from a VPN service zone to the router, whatever that zone forwards to', () => {
    const r = router();
    r.handle('uci', 'add', { config: 'firewall', type: 'zone', name: 'vpn_zone', values: { name: 'vpn', network: ['wgvpn'], input: 'REJECT', forward: 'REJECT', masq: '1' } });
    r.handle('uci', 'add', { config: 'firewall', type: 'forwarding', name: 'vpn_wan', values: { src: 'vpn', dest: 'wan' } });
    const network = { ...r.current('network')!, wgvpn: { '.name': 'wgvpn', '.type': 'interface', '.anonymous': false, '.index': 900, proto: 'wireguard' }, p: { '.name': 'p', '.type': 'wireguard_wgvpn', '.anonymous': true, '.index': 901, allowed_ips: ['0.0.0.0/0'] } } as never;
    const fw = r.current('firewall')!;
    expect(forceDnsZones(fw, network)).not.toContain('vpn');
    const ops = forceDnsOps(fw, true, undefined, network);
    expect(ops.some((o) => o.op === 'add' && o.values.src === 'vpn')).toBe(false);
  });

  it('cannot filter a network without DHCP', () => {
    const r = router();
    r.configs.dhcp!.iot!.ignore = '1';
    expect(read(r)[1]!.blocker).toMatch(/DHCP is off/);
  });
});
