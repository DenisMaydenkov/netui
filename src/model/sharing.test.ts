import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { wrxFixtures } from '../../test/fixtures';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { Client } from './clients';
import type { Subnet } from './network';
import { canReach, planShare, sharesOf, type Party, type ShareContext } from './sharing';

// DL-WRX36 "vlan" recording: lan (192.168.1.0/24, zone lan, forward ACCEPT,
// lan -> wan) and iot (192.168.10.0/24, its own zone, input/forward REJECT,
// iot -> wan only).
const subnets: Subnet[] = [
  { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
  { network: 'iot', address: '192.168.10.0', prefix: 24, gateway: '192.168.10.1' },
];

const client = (mac: string, name: string, ip: string, network: string, extra: Partial<Client> = {}): Client => ({
  mac,
  name,
  ip,
  network,
  randomMac: false,
  ...extra,
});

const laptop = client('aa:00:00:00:00:01', 'laptop', '192.168.1.50', 'lan');
const tv = client('aa:00:00:00:00:02', 'living-room-tv', '192.168.1.110', 'lan');
const speaker = client('aa:00:00:00:00:03', 'kitchen-speaker', '192.168.10.104', 'iot', {
  reservation: { section: 'cfg_spk', ip: '192.168.10.104' },
});
const plug = client('aa:00:00:00:00:04', 'smart-plug', '192.168.10.103', 'iot');
const phone = client('7a:00:00:00:00:05', 'phone', '192.168.10.120', 'iot', { randomMac: true });
const clients = [laptop, tv, speaker, plug, phone];

function ctx(fw: UciConfig = wrxFixtures('vlan').uci.firewall(), dhcp = wrxFixtures('vlan').uci.dhcp()): ShareContext {
  return { fw, dhcp, subnets, clients };
}

const dev = (c: Client): Party => ({ kind: 'device', mac: c.mac });
const net = (network: string): Party => ({ kind: 'network', network });

/** Apply a plan's ops to a fake router holding the vlan recording. */
function applied(ops: Parameters<typeof stageOn>[1]) {
  const r = new FakeRouter({ firewall: wrxFixtures('vlan').uci.firewall(), dhcp: wrxFixtures('vlan').uci.dhcp() });
  return stageOn(r, ops);
}

describe('canReach', () => {
  it('says devices on one network reach each other without the firewall', () => {
    const a = canReach(dev(laptop), dev(tv), ctx());
    expect(a.reach).toBe('yes');
    expect(a.reason).toMatch(/Both are on LAN/);
  });

  it('follows the zone forwarding the LAN does not have to the isolated network', () => {
    const a = canReach(dev(laptop), dev(speaker), ctx());
    expect(a).toMatchObject({ reach: 'no', fixable: true });
    expect(a.reason).toBe('laptop cannot reach kitchen-speaker: devices on LAN may only use the internet.');
  });

  it('allows the LAN once it forwards to the isolated zone', () => {
    const fw = wrxFixtures('vlan').uci.firewall();
    fw.f1 = { '.name': 'f1', '.type': 'forwarding', '.anonymous': true, '.index': 99, src: 'lan', dest: 'iot' } as never;
    expect(canReach(net('lan'), dev(plug), ctx(fw)).reach).toBe('yes');
  });

  it('says what a share allows and that the rest stays blocked', () => {
    const plan = planShare({ verb: 'print', src: net('iot'), dest: dev(tv) }, ctx());
    if (!plan.ok) throw new Error(plan.error);
    const { firewall } = applied(plan.ops);
    const c = ctx(firewall);

    const a = canReach(dev(plug), dev(tv), c);
    expect(a.reach).toBe('some');
    expect(a.reason).toBe('smart-plug can reach living-room-tv only for printing and scanning.');
    expect(a.rules).toEqual([expect.objectContaining({ section: 'netui_share_print_1', share: 'print' })]);
    // The whole LAN is still out of reach, except that one device.
    expect(canReach(net('iot'), net('lan'), c).reach).toBe('some');
    expect(canReach(dev(plug), dev(laptop), c).reach).toBe('no');
  });

  it('answers yes for a share of everything', () => {
    const plan = planShare({ verb: 'all', src: dev(speaker), dest: dev(tv) }, ctx());
    if (!plan.ok) throw new Error(plan.error);
    const c = ctx(applied(plan.ops).firewall);
    const a = canReach(dev(speaker), dev(tv), c);
    expect(a.reach).toBe('yes');
    expect(a.reason).toBe('kitchen-speaker can reach living-room-tv: shared for everything.');
    // Another device on the same network is not covered by a per-device share.
    expect(canReach(dev(plug), dev(tv), c).reach).toBe('no');
  });

  it('reports a blocked device', () => {
    const blocked = { ...plug, block: { section: 'b', macs: [plug.mac], enabled: true, managed: true, name: 'x' } };
    const a = canReach(dev(blocked), dev(tv), { ...ctx(), clients: [...clients, blocked].filter((c) => c !== plug) });
    expect(a.reach).toBe('no');
  });

  it('cannot tell for a device that is not connected', () => {
    const a = canReach({ kind: 'device', mac: 'aa:bb:cc:dd:ee:ff' }, dev(tv), ctx());
    expect(a.reach).toBe('unknown');
  });
});

describe('planShare', () => {
  it('adds one named rule from a network to a device, with ports for the verb', () => {
    const plan = planShare({ verb: 'print', src: net('iot'), dest: dev(speaker) }, ctx());
    expect(plan).toMatchObject({ ok: false, error: expect.stringMatching(/same network/) });

    const p = planShare({ verb: 'print', src: net('iot'), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.sentence).toBe('IOT can print and scan on living-room-tv');
    expect(p.ops[0]).toEqual({
      op: 'add',
      config: 'firewall',
      type: 'rule',
      name: 'netui_share_print_1',
      values: {
        name: 'IOT can print and scan on living-room-tv',
        src: 'iot',
        dest: 'lan',
        dest_ip: ['192.168.1.110'],
        proto: 'tcp',
        dest_port: ['80', '443', '515', '631', '9100'],
        target: 'ACCEPT',
      },
    });
  });

  it('gives the target a fixed address when it has none', () => {
    const p = planShare({ verb: 'cast', src: net('iot'), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.ops[1]).toEqual({
      op: 'add',
      config: 'dhcp',
      type: 'host',
      values: { mac: ['AA:00:00:00:00:02'], ip: '192.168.1.110' },
    });
    expect(p.notes.join(' ')).toMatch(/keeps the address 192.168.1.110/);
    expect(p.notes.join(' ')).toMatch(/discovery does not cross networks/);
    // Casting has no port list and leaves the protocol at fw4's tcp+udp.
    expect(p.ops[0]).toMatchObject({ values: expect.not.objectContaining({ proto: expect.anything() }) });
  });

  it('matches a source device by MAC and warns about private addresses', () => {
    const p = planShare({ verb: 'cast', src: dev(phone), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.ops[0]).toMatchObject({ values: { src: 'iot', src_mac: ['7A:00:00:00:00:05'] } });
    expect(p.notes[0]).toMatch(/private address that can change/);
  });

  it('numbers shares and reads them back', () => {
    const a = planShare({ verb: 'cast', src: net('iot'), dest: dev(tv) }, ctx());
    if (!a.ok) throw new Error(a.error);
    const once = applied(a.ops);
    const b = planShare({ verb: 'cast', src: dev(speaker), dest: net('lan') }, ctx(once.firewall));
    if (!b.ok) throw new Error(b.error);
    expect(b.ops[0]).toMatchObject({ name: 'netui_share_cast_2' });

    const twice = applied([...a.ops, ...b.ops]);
    expect(sharesOf(twice.firewall!, subnets)).toEqual([
      expect.objectContaining({ section: 'netui_share_cast_1', verb: 'cast', src: net('iot'), dest: { kind: 'device', ip: '192.168.1.110' } }),
      expect.objectContaining({ section: 'netui_share_cast_2', verb: 'cast', src: dev(speaker), dest: net('lan') }),
    ]);
  });

  it('names the subnet when the zone holds more than one network', () => {
    const fw = wrxFixtures('vlan').uci.firewall();
    for (const s of Object.values(fw)) {
      if (s['.type'] === 'zone' && s.name === 'lan') s.network = ['lan', 'guest'];
    }
    const withGuest = [...subnets, { network: 'guest', address: '192.168.20.0', prefix: 24, gateway: '192.168.20.1' }];
    const p = planShare({ verb: 'all', src: net('iot'), dest: net('lan') }, { ...ctx(fw), subnets: withGuest });
    if (!p.ok) throw new Error(p.error);
    expect(p.ops[0]).toMatchObject({ values: { dest: 'lan', dest_ip: ['192.168.1.0/24'], proto: 'all' } });
    expect(sharesOf(applied(p.ops).firewall!, withGuest)).toEqual([
      expect.objectContaining({ verb: 'all', src: net('iot'), dest: net('lan') }),
    ]);
  });

  it('refuses the internet and unknown devices', () => {
    expect(planShare({ verb: 'all', src: net('wan'), dest: dev(tv) }, ctx())).toMatchObject({ ok: false });
    expect(planShare({ verb: 'all', src: { kind: 'device', mac: 'aa:bb:cc:dd:ee:ff' }, dest: dev(tv) }, ctx())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not connected/),
    });
  });
});
