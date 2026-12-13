import { describe, expect, it } from 'vitest';
import type { UciConfig, UciSection } from '../api/types';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { Client } from './clients';
import type { Subnet } from './network';
import {
  accessGrid,
  dev,
  focusView,
  forwardGroups,
  guessPurpose,
  INTERNET,
  isolationChecks,
  localNetworks,
  net,
  openingsLabel,
  parsePlace,
  pathBetween,
  placeKey,
  THE_ROUTER,
  type AccessContext,
} from './access';

type Row = [name: string, type: string, values: Record<string, string | string[]>];

function cfg(rows: Row[]): UciConfig {
  const out: UciConfig = {};
  rows.forEach(([name, type, values], i) => {
    const anon = name.startsWith('@');
    const id = anon ? `cfg${String(i).padStart(4, '0')}` : name;
    out[id] = { '.name': id, '.type': type, '.anonymous': anon, '.index': i, ...values } as UciSection;
  });
  return out;
}

// A home with a server network set up the way people often do it: its zone
// copied from the LAN's (input ACCEPT: the router's settings are open to it).
function serverHome(extra: Row[] = []): UciConfig {
  return cfg([
    ['@defaults', 'defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
    ['lan_zone', 'zone', { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }],
    ['wan_zone', 'zone', { name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' }],
    ['srv_zone', 'zone', { name: 'servers', network: ['servers'], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT' }],
    ['guest_zone', 'zone', { name: 'guest', network: ['guest'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
    ['@forwarding', 'forwarding', { src: 'lan', dest: 'wan' }],
    ['lan_srv', 'forwarding', { src: 'lan', dest: 'servers' }],
    ['srv_wan', 'forwarding', { src: 'servers', dest: 'wan' }],
    ['guest_wan', 'forwarding', { src: 'guest', dest: 'wan' }],
    ['@rule', 'rule', { name: 'Allow-DHCP-Renew', src: 'wan', proto: 'udp', dest_port: '68', target: 'ACCEPT', family: 'ipv4' }],
    ['@rule', 'rule', { name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT' }],
    ['@rule', 'rule', { name: 'Allow-guest-DHCP', src: 'guest', proto: 'udp', dest_port: '67-68', target: 'ACCEPT', family: 'ipv4' }],
    ['@rule', 'rule', { name: 'Allow-guest-DNS', src: 'guest', proto: ['tcp', 'udp'], dest_port: '53', target: 'ACCEPT' }],
    ['nas_backup', 'rule', { name: 'NAS backup', src: 'servers', dest: 'lan', src_mac: ['AA:00:00:00:00:02'], dest_ip: ['192.168.1.20'], proto: 'tcp', dest_port: '22', target: 'ACCEPT' }],
    ['boxes', 'rule', { name: 'Allow streaming boxes', src: 'guest', dest: 'servers', ipset: 'media_boxes', target: 'ACCEPT' }],
    ['fwd_web', 'redirect', { name: 'Media web', target: 'DNAT', src: 'wan', dest: 'servers', proto: 'tcp', src_dport: '443', dest_ip: '10.0.20.10' }],
    ['fwd_alt', 'redirect', { name: 'Media alt', target: 'DNAT', src: 'wan', dest: 'servers', proto: 'tcp', src_dport: '8080', dest_ip: '10.0.20.10', dest_port: '80' }],
    ['fwd_old', 'redirect', { name: 'Old NAS web', target: 'DNAT', src: 'wan', dest: 'servers', proto: 'tcp', src_dport: '8081', dest_ip: '10.0.20.11' }],
    ['fwd_dev', 'redirect', { name: 'Dev sites', target: 'DNAT', src: 'wan', dest: 'servers', proto: 'tcp', src_dport: '8080-8089', dest_ip: '10.0.20.10' }],
    ['fwd_rdp', 'redirect', { name: 'Desktop', target: 'DNAT', src: 'wan', dest: 'servers', proto: 'tcp', src_dport: '3389', dest_ip: '10.0.20.10' }],
    ...extra,
  ]);
}

const subnets: Subnet[] = [
  { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
  { network: 'servers', address: '10.0.20.0', prefix: 24, gateway: '10.0.20.1' },
  { network: 'guest', address: '10.0.30.0', prefix: 24, gateway: '10.0.30.1' },
];

const client = (mac: string, name: string, ip: string | undefined, network: string | undefined): Client => ({ mac, name, ip, network, randomMac: false });
const media = client('aa:00:00:00:00:01', 'Media server', '10.0.20.10', 'servers');
const nas = client('aa:00:00:00:00:02', 'NAS', '10.0.20.11', 'servers');
const laptop = client('aa:00:00:00:00:03', 'Laptop', '192.168.1.50', 'lan');
const backup = client('aa:00:00:00:00:04', 'Backup PC', '192.168.1.20', 'lan');
const phone = client('aa:00:00:00:00:05', 'Guest phone', '10.0.30.120', 'guest');
const away = client('aa:00:00:00:00:06', 'Tablet', undefined, undefined);
const clients = [media, nas, laptop, backup, phone, away];

const ctx = (fw: UciConfig = serverHome()): AccessContext => ({ fw, subnets, clients });

function applied(fw: UciConfig, ops: Parameters<typeof stageOn>[1]): UciConfig {
  return stageOn(new FakeRouter({ firewall: fw }), ops).firewall!;
}

describe('places', () => {
  it('round-trips through a key', () => {
    for (const p of [INTERNET, THE_ROUTER, net('lan'), dev('aa:00:00:00:00:01')]) expect(parsePlace(placeKey(p))).toEqual(p);
    expect(parsePlace('device:AA:00:00:00:00:01')).toEqual(dev('aa:00:00:00:00:01'));
    expect(parsePlace('nonsense')).toBeUndefined();
  });

  it('lists the local networks, not the uplinks', () => {
    expect(localNetworks(ctx())).toEqual(['lan', 'servers', 'guest']);
  });
});

describe('pathBetween', () => {
  it('opens the forwarded ports to the internet and nothing else', () => {
    const p = pathBetween(INTERNET, dev(media.mac), ctx());
    expect(p.level).toBe('some');
    expect(p.forwards.map((f) => f.name)).toEqual(['Media web', 'Media alt', 'Dev sites', 'Desktop']);
    // 443, 3389 and 8080-8089.
    expect(p.portCount).toBe(12);
    expect(p.label).toBe('12 ports');
    expect(p.risky).toEqual(['Remote desktop']);
    expect(p.why.map((w) => w.text)).toContain('Ports 8080 of "Dev sites" never applies: "Media alt" takes it first.'.replace('Ports 8080', 'Port 8080'));
    expect(p.why.map((w) => w.text)).toContain('Port 8081 of "Dev sites" never applies: "Old NAS web" takes it first.');
    expect(p.why.at(-1)?.text).toBe('Everything else from the internet is dropped.');
  });

  it('names a few forwarded ports by their service', () => {
    const p = pathBetween(INTERNET, dev(nas.mac), ctx());
    expect(p).toMatchObject({ level: 'some', label: 'Port 8081', risky: [] });
  });

  it('keeps the internet out of a network nothing is forwarded to', () => {
    const p = pathBetween(INTERNET, net('guest'), ctx());
    expect(p.level).toBe('none');
    expect(p.label).toBe('Blocked');
  });

  it('ignores the WAN’s own DHCP replies and ping when asking whether the internet reaches the router', () => {
    expect(pathBetween(INTERNET, THE_ROUTER, ctx()).level).toBe('none');
    const wg = serverHome([['wg', 'rule', { name: 'WireGuard', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' }]]);
    expect(pathBetween(INTERNET, THE_ROUTER, ctx(wg))).toMatchObject({ level: 'some', label: 'WireGuard' });
  });

  it('follows forwardings between networks', () => {
    expect(pathBetween(net('lan'), dev(media.mac), ctx()).level).toBe('all');
    expect(pathBetween(dev(media.mac), net('lan'), ctx())).toMatchObject({ level: 'none', label: 'Blocked', decided: 'policy' });
  });

  it('counts a rule for one device as an exception on the network', () => {
    expect(pathBetween(net('servers'), net('lan'), ctx())).toMatchObject({ level: 'some', label: '1 exception' });
    const p = pathBetween(dev(nas.mac), dev(backup.mac), ctx());
    expect(p).toMatchObject({ level: 'some', label: 'SSH' });
    expect(pathBetween(dev(nas.mac), dev(laptop.mac), ctx()).level).toBe('none');
  });

  it('reads the router’s incoming policy and the DNS/DHCP rules', () => {
    expect(pathBetween(net('servers'), THE_ROUTER, ctx())).toMatchObject({ level: 'all', label: 'Everything' });
    expect(pathBetween(net('guest'), THE_ROUTER, ctx())).toMatchObject({ level: 'some', label: 'DHCP, DNS' });
  });

  it('never calls a path blocked that a rule netui cannot read might open', () => {
    const p = pathBetween(net('guest'), net('servers'), ctx());
    expect(p.level).toBe('unknown');
    expect(p.label).toBe('Can’t tell');
    expect(p.unsure[0]?.text).toMatch(/address list media_boxes/);
  });

  it('puts devices on one network past the firewall', () => {
    expect(pathBetween(dev(media.mac), dev(nas.mac), ctx())).toMatchObject({ level: 'same', decided: 'same' });
  });

  it('cannot tell for a device without an address', () => {
    expect(pathBetween(net('lan'), dev(away.mac), ctx()).level).toBe('unknown');
    expect(pathBetween(dev(away.mac), INTERNET, ctx()).level).toBe('unknown');
  });

  it('notes include files netui does not read', () => {
    const inc = serverHome([['custom', 'include', { type: 'nftables', path: '/etc/nftables.d/10-cameras.nft' }]]);
    expect(pathBetween(net('lan'), INTERNET, ctx(inc)).unsure.map((u) => u.text)).toEqual([
      'The firewall loads /etc/nftables.d/10-cameras.nft, which netui does not read.',
    ]);
    const ours = serverHome([['netui_limits', 'include', { type: 'script', path: '/usr/share/netui/limits.sh' }]]);
    expect(pathBetween(net('lan'), INTERNET, ctx(ours)).unsure).toEqual([]);
  });

  it('takes the internet through a VPN service when the kill switch blocks the WAN', () => {
    const fw = cfg([
      ['@defaults', 'defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
      ['lan_zone', 'zone', { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }],
      ['wan_zone', 'zone', { name: 'wan', network: ['wan'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' }],
      ['vpn_zone', 'zone', { name: 'vpnclient', network: ['vpnclient'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1' }],
      ['@forwarding', 'forwarding', { src: 'lan', dest: 'wan' }],
      ['@forwarding', 'forwarding', { src: 'lan', dest: 'vpnclient' }],
      ['mark', 'rule', { name: 'netui: skip the VPN: mark sites (IPv4)', src: 'lan', dest: '*', ipset: 'netui_vpnskip4', proto: 'all', target: 'MARK', set_mark: '0x1000000/0x1000000' }],
      ['pass', 'rule', { name: 'netui: skip the VPN: addresses', src: 'lan', dest: 'wan', proto: 'all', target: 'ACCEPT', dest_ip: ['203.0.113.0/24'] }],
      ['pass4', 'rule', { name: 'netui: skip the VPN: sites (IPv4)', src: 'lan', dest: 'wan', proto: 'all', target: 'ACCEPT', ipset: 'netui_vpnskip4' }],
      ['kill', 'rule', { name: 'netui: VPN kill switch', src: 'lan', dest: 'wan', proto: 'all', target: 'REJECT' }],
    ]);
    const p = pathBetween(net('lan'), INTERNET, { fw, subnets: subnets.slice(0, 1), clients: [] });
    expect(p.level).toBe('all');
    expect(p.unsure).toEqual([]);
    expect(p.why[0]?.text).toBe('Through VPN Service.');
  });
});

describe('labels', () => {
  it('names known services and lists a few ports', () => {
    expect(openingsLabel([{ proto: 'udp', ports: '67-68' }, { proto: 'tcp udp', ports: '53' }])).toBe('DHCP, DNS');
    expect(openingsLabel([{ proto: 'tcp', ports: '22 443' }])).toBe('SSH, Web');
    expect(openingsLabel([{ proto: 'tcp', ports: '9000' }])).toBe('Port 9000');
    expect(openingsLabel([{ proto: 'tcp', ports: '9000 9001 22' }])).toBe('SSH, Ports 9000, 9001');
    expect(openingsLabel([{ proto: 'tcp', ports: '27015-27030 9000 9001 9002 9003' }])).toBe('20 ports');
    expect(openingsLabel([{ proto: 'tcp', ports: '' }])).toBe('Every TCP port');
  });

  it('groups forwards by service', () => {
    const p = pathBetween(INTERNET, dev(media.mac), ctx());
    expect(forwardGroups(p.forwards).map((g) => [g.service, g.count, g.risky])).toEqual([
      ['Web', 11, false],
      ['Remote desktop', 1, true],
    ]);
  });
});

describe('focusView', () => {
  it('sums up a server', () => {
    const v = focusView(dev(media.mac), ctx());
    expect(v.summary.title).toBe('Open to the internet on 12 ports, can’t reach your other networks');
    expect(v.summary.facts.map((f) => f.text)).toEqual([
      'Open to the internet · 12 ports',
      'Remote desktop open to anyone',
      'Can’t reach 2 networks',
      'Router: everything, settings included',
      '1 path not checked',
    ]);
    expect(v.incoming.map((r) => [r.title, r.sub, r.path.label])).toEqual([
      ['Internet', 'Anyone', '12 ports'],
      ['Other Servers devices', 'NAS', 'Not filtered'],
      ['LAN', '2 devices', 'Everything'],
      ['Guest', '1 device', 'Can’t tell'],
    ]);
    expect(v.outgoing.map((r) => [r.title, r.path.label])).toEqual([
      ['Internet', 'Everything'],
      ['This router', 'Everything'],
      ['Other Servers devices', 'Not filtered'],
      ['LAN', 'Blocked'],
      ['Guest', 'Blocked'],
    ]);
  });

  it('shows a network’s own devices reaching each other', () => {
    const v = focusView(net('servers'), ctx());
    expect(v.incoming.some((r) => r.path.level === 'same')).toBe(false);
    expect(v.outgoing.find((r) => r.path.level === 'same')).toMatchObject({ title: 'Each other', sub: '2 devices on Servers' });
    // The NAS's backup rule is an exception toward the LAN.
    expect(v.summary.title).toBe('Open to the internet on 12 ports, reaches 1 of 2 other networks');
  });
});

describe('accessGrid', () => {
  it('lays out every network both ways', () => {
    const g = accessGrid(ctx());
    expect(g.rows.map((r) => r.label)).toEqual(['LAN', 'Servers', 'Guest', 'Internet']);
    expect(g.cols.map((c) => c.label)).toEqual(['Internet', 'This router', 'LAN', 'Servers', 'Guest']);
    const cell = (r: number, c: number) => g.cell(g.rows[r]!, g.cols[c]!).label;
    expect(cell(0, 0)).toBe('Everything');
    expect(cell(1, 2)).toBe('1 exception');
    expect(cell(3, 3)).toBe('12 ports');
    expect(cell(0, 2)).toBe('Same network');
  });

  it('folds networks that read the same everywhere', () => {
    const rows: Row[] = [
      ['@defaults', 'defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
      ['lan_zone', 'zone', { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }],
      ['wan_zone', 'zone', { name: 'wan', network: ['wan'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' }],
      ['@forwarding', 'forwarding', { src: 'lan', dest: 'wan' }],
    ];
    const nets: Subnet[] = [subnets[0]!];
    for (let i = 1; i <= 8; i++) {
      rows.push([`z${i}`, 'zone', { name: `iot${i}`, network: [`iot${i}`], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }]);
      rows.push([`f${i}`, 'forwarding', { src: `iot${i}`, dest: 'wan' }]);
      nets.push({ network: `iot${i}`, address: `10.1.${i}.0`, prefix: 24, gateway: `10.1.${i}.1` });
    }
    const c = { fw: cfg(rows), subnets: nets, clients: [] };
    const g = accessGrid(c);
    expect(g.rows.map((r) => r.label)).toEqual(['LAN', 'IoT1', 'Internet']);
    expect(g.rows[1]!.members).toHaveLength(8);
    expect(g.folded).toBe(7);
    expect(g.cell(g.rows[1]!, g.cols[3]!).label).toBe('Kept apart');
    // Unfolding one keeps the rest together.
    expect(accessGrid(c, { unfold: ['iot3'] }).rows.map((r) => r.label)).toEqual(['LAN', 'IoT1', 'IoT3', 'Internet']);
    // Few networks: nothing folds.
    expect(accessGrid(c, { foldAbove: 20 }).folded).toBe(0);
  });
});

describe('isolationChecks', () => {
  it('finds the open router and offers DNS and DHCP only', () => {
    const c = ctx();
    expect(guessPurpose('servers', c)).toBe('servers');
    expect(guessPurpose('lan', c)).toBe('trusted');
    const checks = isolationChecks('servers', 'servers', c);
    expect(checks.map((k) => [k.id, k.status])).toEqual([
      ['trusted', 'ok'],
      ['others', 'ok'],
      ['router', 'warn'],
      ['inbound', 'warn'],
      ['manage-lan', 'ok'],
      ['peers', 'info'],
    ]);
    expect(checks[0]!.detail).toBe('Blocked except what you allowed: LAN: 1 exception.');
    expect(checks[3]!.detail).toMatch(/Remote desktop is open to anyone/);

    const fix = checks.find((k) => k.id === 'router')!.fix!;
    expect(fix.label).toBe('Allow Only DNS and DHCP');
    const after = ctx(applied(c.fw, fix.ops));
    expect(pathBetween(net('servers'), THE_ROUTER, after)).toMatchObject({ level: 'some', label: 'DHCP, DNS' });
    expect(isolationChecks('servers', 'servers', after).find((k) => k.id === 'router')!.status).toBe('ok');
  });

  it('never offers to close the router to the network this browser is on', () => {
    const k = isolationChecks('servers', 'servers', { ...ctx(), uiZone: 'servers' }).find((x) => x.id === 'router')!;
    expect(k.status).toBe('warn');
    expect(k.fix).toBeUndefined();
    expect(k.detail).toMatch(/You are connected through this zone/);
  });

  it('wants cameras off the internet and can take them off', () => {
    const c = ctx();
    const checks = isolationChecks('guest', 'cameras', c);
    const inet = checks.find((k) => k.id === 'internet')!;
    expect(inet).toMatchObject({ status: 'warn', expected: { should: 'Blocked', is: 'Everything' } });
    const after = ctx(applied(c.fw, inet.fix!.ops));
    expect(pathBetween(net('guest'), INTERNET, after).level).toBe('none');
  });

  it('flags a network that reaches a trusted one, and blocks it in one click', () => {
    const open = serverHome([['srv_lan', 'forwarding', { src: 'servers', dest: 'lan' }]]);
    const k = isolationChecks('servers', 'servers', ctx(open)).find((x) => x.id === 'trusted')!;
    expect(k).toMatchObject({ status: 'warn', title: 'Servers can start connections to LAN' });
    expect(k.fix!.label).toBe('Block Servers → LAN');
    const after = ctx(applied(open, k.fix!.ops));
    expect(pathBetween(net('servers'), net('lan'), after).level).toBe('some');
  });

  it('cannot split two networks that share a zone in one click', () => {
    const shared = serverHome();
    (shared.lan_zone as UciSection).network = ['lan', 'servers'];
    delete shared.srv_zone;
    const k = isolationChecks('servers', 'servers', ctx(shared)).find((x) => x.id === 'trusted')!;
    expect(k.status).toBe('warn');
    expect(k.fix).toBeUndefined();
    expect(k.detail).toMatch(/share a firewall zone/);
  });
});

describe('WiFi client isolation', () => {
  const wireless = cfg([
    ['radio0', 'wifi-device', { band: '5g' }],
    ['radio1', 'wifi-device', { band: '2g' }],
    ['g5', 'wifi-iface', { device: 'radio0', mode: 'ap', ssid: 'Guests', network: 'guest', isolate: '1' }],
    ['g2', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'Guests', network: 'guest', isolate: '1' }],
    ['h5', 'wifi-iface', { device: 'radio0', mode: 'ap', ssid: 'Home', network: 'lan' }],
  ]);
  const wifi = (ssid: string, band: string, ap?: string): Client['wireless'] => ({
    ifname: 'phy0-ap0',
    ssid,
    band,
    signal: -50,
    rxRate: 100,
    txRate: 100,
    ...(ap ? { ap: { mac: ap, name: 'Office AP' } } : {}),
  });
  const guest = (n: number, extra: Partial<Client>): Client => ({ ...client(`bb:00:00:00:00:0${n}`, `guest-${n}`, `10.0.30.${10 + n}`, 'guest'), ...extra });
  const a = guest(1, { wireless: wifi('Guests', '5 GHz') });
  const b = guest(2, { wireless: wifi('Guests', '5 GHz') });
  const c = guest(3, { wireless: wifi('Guests', '2.4 GHz') });
  const d = guest(4, {});
  const e = guest(5, { wireless: wifi('Guests', '5 GHz', 'cc:00:00:00:00:01') });
  const wctx = (w: UciConfig = wireless): AccessContext => ({ fw: serverHome(), subnets, clients: [a, b, c, d, e, laptop], wireless: w });

  it('keeps devices on the same isolated WiFi interface apart, nobody else', () => {
    expect(pathBetween(dev(a.mac), dev(b.mac), wctx())).toMatchObject({ level: 'none', label: 'Kept apart' });
    expect(pathBetween(dev(a.mac), dev(b.mac), wctx()).why[0]!.text).toBe('Both are on Guest. WiFi isolation on Guests (5 GHz) keeps devices on it apart.');
    // The other band, a wired device and another access point's WiFi still reach it.
    for (const x of [c, d, e]) expect(pathBetween(dev(a.mac), dev(x.mac), wctx()).level).toBe('same');
  });

  it('counts the neighbors a device can still reach', () => {
    const v = focusView(dev(a.mac), wctx());
    const row = v.outgoing.find((r) => r.peers)!;
    expect(row).toMatchObject({ title: 'Other Guest devices', path: { level: 'some', label: '3 of 4 devices' } });
    expect(row.path.why[1]!.text).toBe("WiFi isolation on Guests (5 GHz) keeps devices on it apart. guest-1 and guest-2 can't reach each other; the other 3 can.");
    // Without isolation they all reach it.
    const off = cfg([['g5', 'wifi-iface', { device: 'radio0', mode: 'ap', ssid: 'Guests', network: 'guest' }]]);
    expect(focusView(dev(a.mac), wctx(off)).outgoing.find((r) => r.peers)!.path.label).toBe('Not filtered');
  });

  it('says so for the network and in the grid and the checks', () => {
    const v = focusView(net('guest'), wctx());
    expect(v.outgoing.find((r) => r.peers)!.path).toMatchObject({ level: 'some', label: 'Partly' });
    const g = accessGrid(wctx());
    const row = g.rows.find((r) => r.label === 'Guest')!;
    expect(g.cell(row, g.cols.find((c) => c.label === 'Guest')!).label).toBe('WiFi kept apart');
    expect(g.cell(g.rows[0]!, g.cols.find((c) => c.label === 'LAN')!).label).toBe('Same network');
    const peers = isolationChecks('guest', 'guests', wctx()).find((k) => k.id === 'peers')!;
    expect(peers.title).toBe('Devices on Guest can partly reach each other');
    expect(peers.detail).toMatch(/WiFi isolation is on for Guests/);
  });

  it('keeps two bridge-isolated WiFi networks apart on one router', () => {
    const w = cfg([
      ['radio0', 'wifi-device', { band: '5g' }],
      ['radio1', 'wifi-device', { band: '2g' }],
      ['g5', 'wifi-iface', { device: 'radio0', mode: 'ap', ssid: 'Guests', network: 'guest', bridge_isolate: '1' }],
      ['g2', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'Guests', network: 'guest', bridge_isolate: '1' }],
    ]);
    expect(pathBetween(dev(a.mac), dev(c.mac), wctx(w)).level).toBe('none');
    expect(pathBetween(dev(a.mac), dev(d.mac), wctx(w)).level).toBe('same');
  });
});
