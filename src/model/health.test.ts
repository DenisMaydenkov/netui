import { describe, expect, it } from 'vitest';
import type { UciConfig, UciGet, UciSection } from '../api/types';
import wrxFirewall from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.firewall.json';
import wrxWireless from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.wireless.json';
import wrxSystem from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.system.json';
import wrxUpnp from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.upnpd.json';
import wrxSqm from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.sqm.json';
import clockChrony from '../../test/fixtures/ubus/bench-v2/netui.services.clock.chrony.json';
import clockBuiltIn from '../../test/fixtures/ubus/bench-v2/netui.services.clock.json';
import { allFindings, runChecks, summary, type HealthInput } from './health';

const values = (f: unknown): UciConfig => structuredClone((f as UciGet).values) as UciConfig;
const section = (name: string, type: string, v: Record<string, string | string[]>): UciSection => ({
  '.anonymous': false,
  '.index': 99,
  '.name': name,
  '.type': type,
  ...v,
});

function input(patch: Partial<HealthInput> = {}): HealthInput {
  const wireless = values(wrxWireless);
  // The fixture's keys are redacted; give them a good one.
  for (const s of Object.values(wireless)) if (s['.type'] === 'wifi-iface') s.key = 'correct horse battery';
  return {
    firewall: values(wrxFirewall),
    wireless,
    system: values(wrxSystem),
    upnpd: values(wrxUpnp),
    sqm: values(wrxSqm),
    rootPassword: true,
    protocol: 'https:',
    ...patch,
  };
}

const ids = (i: HealthInput) => allFindings(runChecks(i)).map((f) => f.id);
const find = (i: HealthInput, id: string) => allFindings(runChecks(i)).find((f) => f.id === id);

describe('runChecks', () => {
  it('finds nothing on the bench gateway as configured', () => {
    expect(ids(input())).toEqual([]);
    const s = summary(runChecks(input()));
    expect(s).toMatchObject({ risk: 0, warn: 0, info: 0 });
    expect(s.passed).toBe(runChecks(input()).length);
  });

  it('flags a missing root password and plain HTTP', () => {
    expect(ids(input({ rootPassword: false, protocol: 'http:' }))).toEqual(['root-password', 'http']);
    // Unknown (viewer login): no finding.
    expect(ids(input({ rootPassword: undefined }))).toEqual([]);
  });

  it('flags an open internet zone and fixes it with REJECT', () => {
    const fw = values(wrxFirewall);
    fw.cfg03dc81!.input = 'ACCEPT';
    fw.cfg03dc81!.forward = 'ACCEPT';
    const i = input({ firewall: fw });
    expect(ids(i)).toEqual(['wan-input:wan', 'wan-forward:wan']);
    expect(find(i, 'wan-input:wan')!.fix!.ops).toEqual([{ op: 'set', config: 'firewall', section: 'cfg03dc81', values: { input: 'REJECT' } }]);
  });

  it('does not treat a masquerading VPN server zone as the internet (its devices go out through the WAN)', () => {
    const fw = values(wrxFirewall);
    fw.wg_zone = section('wg_zone', 'zone', { name: 'wireguard', network: ['wg0'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', masq: '1' });
    fw.wg_lan = section('wg_lan', 'forwarding', { src: 'wireguard', dest: 'lan' });
    fw.wg_wan = section('wg_wan', 'forwarding', { src: 'wireguard', dest: 'wan' });
    expect(ids(input({ firewall: fw }))).toEqual([]);
    // Without a forwarding to the WAN the firewall config cannot tell; the tunnel's peers can.
    delete fw.wg_wan;
    expect(ids(input({ firewall: fw }))).toEqual(['wan-input:wireguard', 'wan-forward:wireguard']);
    const wg0 = section('wg0', 'interface', { proto: 'wireguard', listen_port: '51820' });
    const server = { wg0, peer: section('peer', 'wireguard_wg0', { allowed_ips: ['10.14.0.2/32'] }) };
    expect(ids(input({ firewall: fw, network: server }))).toEqual([]);
  });

  it('keeps flagging a VPN service zone that is open, even with a forwarding to the WAN', () => {
    const fw = values(wrxFirewall);
    fw.vpn_zone = section('vpn_zone', 'zone', { name: 'vpn', network: ['wgvpn'], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT', masq: '1' });
    fw.lan_vpn = section('lan_vpn', 'forwarding', { src: 'lan', dest: 'vpn' });
    fw.vpn_wan = section('vpn_wan', 'forwarding', { src: 'vpn', dest: 'wan' });
    const network = {
      wgvpn: section('wgvpn', 'interface', { proto: 'wireguard' }),
      peer: section('peer', 'wireguard_wgvpn', { allowed_ips: ['0.0.0.0/0'], endpoint_host: 'vpn.example.net' }),
    };
    expect(ids(input({ firewall: fw, network }))).toEqual(['wan-input:vpn']);
  });

  it('skips a zone that is switched off', () => {
    const fw = values(wrxFirewall);
    fw.old_zone = section('old_zone', 'zone', { name: 'old', network: ['old'], input: 'ACCEPT', forward: 'ACCEPT', masq: '1', enabled: '0' });
    expect(ids(input({ firewall: fw }))).toEqual([]);
  });

  it('does not treat the Tailscale zone as the internet (it masquerades, input Accept)', () => {
    const fw = values(wrxFirewall);
    fw.netui_tailscale_zone = section('netui_tailscale_zone', 'zone', {
      name: 'tailscale',
      network: ['tailscale'],
      input: 'ACCEPT',
      output: 'ACCEPT',
      forward: 'REJECT',
      masq: '1',
      mtu_fix: '1',
    });
    expect(ids(input({ firewall: fw }))).toEqual([]);
  });

  it('flags input rules that open ssh or the web interface to the internet, not WireGuard', () => {
    const fw = values(wrxFirewall);
    fw.ssh = section('ssh', 'rule', { name: 'Allow-SSH', src: 'wan', proto: 'tcp', dest_port: '22', target: 'ACCEPT' });
    fw.web = section('web', 'rule', { name: 'Web', src: 'wan', proto: 'tcp', dest_port: '8000-8100', target: 'ACCEPT', enabled: '0' });
    fw.all = section('all', 'rule', { name: 'Everything', src: 'wan', proto: 'tcp', target: 'ACCEPT' });
    fw.wg = section('wg', 'rule', { name: 'WireGuard', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' });
    const i = input({ firewall: fw });
    expect(ids(i)).toEqual(['wan-rule:ssh', 'wan-rule:all']);
    expect(find(i, 'wan-rule:ssh')!.title).toBe('The internet can reach ssh on the router');
    expect(find(i, 'wan-rule:ssh')!.fix!.ops).toEqual([{ op: 'set', config: 'firewall', section: 'ssh', values: { enabled: '0' } }]);
  });

  it('checks WiFi: open, weak encryption, short or common keys, WPS', () => {
    const w = input().wireless!;
    w.default_radio0!.encryption = 'psk-mixed+tkip+ccmp';
    w.default_radio1!.encryption = 'psk-mixed+tkip+ccmp';
    w.default_radio1!.wps_pushbutton = '1';
    w.guest = section('guest', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'Cafe', encryption: 'none', network: 'lan' });
    w.iot = section('iot', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'Things', encryption: 'psk2', key: '12345678' });
    w.short = section('short', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'Short', encryption: 'sae', key: 'abc12345x' });
    w.off = section('off', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'Off', encryption: 'none', disabled: '1' });
    w.mesh = section('mesh', 'wifi-iface', { device: 'radio0', mode: 'mesh', mesh_id: 'm', encryption: 'none' });
    const i = input({ wireless: w });
    expect(ids(i).sort()).toEqual(['wifi-key:Short', 'wifi-key:Things', 'wifi-open:Cafe', 'wifi-weak:netui-test', 'wps:netui-test'].sort());
    expect(find(i, 'wifi-key:Things')!.severity).toBe('risk');
    expect(find(i, 'wifi-weak:netui-test')!.fix!.ops).toEqual([
      { op: 'set', config: 'wireless', section: 'default_radio0', values: { encryption: 'psk2+ccmp' } },
      { op: 'set', config: 'wireless', section: 'default_radio1', values: { encryption: 'psk2+ccmp' } },
    ]);
    expect(find(i, 'wps:netui-test')!.fix!.ops).toEqual([{ op: 'unset', config: 'wireless', section: 'default_radio1', options: ['wps_pushbutton'] }]);
  });

  it('skips networks on a radio that is off', () => {
    const w = input().wireless!;
    w.radio1!.disabled = '1';
    w.open = section('open', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'OpenWrt', encryption: 'none' });
    expect(ids(input({ wireless: w }))).toEqual([]);
  });

  it('checks WiFi broadcast by access points only too', () => {
    const w = input().wireless!;
    w.aps = section('aps', 'wifi-iface', { device: 'netui_aps_5g', mode: 'ap', ssid: 'Cafe', encryption: 'none', network: 'lan' });
    // An unknown radio is not on the air anywhere.
    w.stray = section('stray', 'wifi-iface', { device: 'radio9', mode: 'ap', ssid: 'Stray', encryption: 'none' });
    expect(ids(input({ wireless: w }))).toEqual(['wifi-open:Cafe']);
  });

  it('checks that a guest zone cannot reach the LAN or the router', () => {
    const fw = values(wrxFirewall);
    fw.gz = section('gz', 'zone', { name: 'guest', network: ['guest'], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT' });
    fw.gf = section('gf', 'forwarding', { src: 'guest', dest: 'lan' });
    fw.gw = section('gw', 'forwarding', { src: 'guest', dest: 'wan' });
    const i = input({ firewall: fw });
    expect(ids(i)).toEqual(['guest-zone:guest>lan', 'guest-router:guest']);
    expect(find(i, 'guest-zone:guest>lan')!.fix!.ops).toEqual([{ op: 'delete', config: 'firewall', section: 'gf' }]);
    // Blocking router access keeps DHCP and DNS.
    expect(find(i, 'guest-router:guest')!.fix!.ops.map((o) => o.op)).toEqual(['set', 'add', 'add']);
  });

  it('flags UPnP without secure mode', () => {
    const u = values(wrxUpnp);
    const s = Object.values(u).find((x) => x['.type'] === 'upnpd')!;
    s.enabled = '1';
    s.secure_mode = '0';
    const i = input({ upnpd: u });
    expect(ids(i)).toEqual(['upnp-secure']);
    expect(find(i, 'upnp-secure')!.fix!.ops).toEqual([{ op: 'set', config: 'upnpd', section: s['.name'], values: { secure_mode: '1' } }]);
  });

  it('flags hardware offloading only when something it would bypass is on', () => {
    const fw = values(wrxFirewall);
    Object.assign(fw.cfg01e63d!, { flow_offloading: '1', flow_offloading_hw: '1' });
    expect(ids(input({ firewall: fw, sqm: undefined }))).toEqual([]);
    fw.l = section('l', 'netui_limit', { mac: '00:11:22:33:44:55', download: '5' });
    const i = input({ firewall: fw, sqm: undefined });
    expect(ids(i)).toEqual(['hw-offload']);
    expect(find(i, 'hw-offload')!.title).toBe('Hardware offloading bypasses speed limits');
  });

  it('flags a clock without time servers', () => {
    const sys = values(wrxSystem);
    const ntp = Object.values(sys).find((x) => x['.type'] === 'timeserver')!;
    ntp.enabled = '0';
    const i = input({ system: sys });
    expect(ids(i)).toEqual(['ntp']);
    expect(find(i, 'ntp')!.fix!.ops).toEqual([{ op: 'unset', config: 'system', section: ntp['.name'], options: ['enabled'] }]);
  });

  it('trusts another time service in place of the built-in client', () => {
    const sys = values(wrxSystem);
    Object.values(sys).find((x) => x['.type'] === 'timeserver')!.enabled = '0';
    const checks = runChecks(input({ system: sys, timeServices: clockChrony.running }));
    expect(checks.flatMap((c) => c.findings)).toEqual([]);
    expect(checks.find((c) => c.id === 'ntp')!.label).toBe('The clock is kept right from time servers (chrony)');
    // Only the built-in client running (it would be, with its config on) keeps the check.
    expect(ids(input({ system: sys, timeServices: clockBuiltIn.running }))).toEqual(['ntp']);
  });

  it('notes a DMZ', () => {
    const fw = values(wrxFirewall);
    fw.d = section('d', 'redirect', { name: 'netui: DMZ', target: 'DNAT', src: 'wan', dest: 'lan', src_dport: '1-65535', dest_ip: '192.168.1.50' });
    expect(find(input({ firewall: fw }), 'dmz')).toMatchObject({ severity: 'info', title: '192.168.1.50 is exposed to the internet (DMZ)' });
  });
});
