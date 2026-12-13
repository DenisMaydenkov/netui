// Turns the scenarios into the packet test's plan: the firewall config for
// fw4, the networks to build, and for every pair of places and every probe
// port what the Access Map's model says will happen. test/fw/probe.py then
// finds out what really happens.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { UciConfig, UciSection } from '../../src/api/types';
import { dev, INTERNET, net, pathBetween, THE_ROUTER, type AccessContext, type Opening, type Path, type Place } from '../../src/model/access';
import type { Client } from '../../src/model/clients';
import type { Subnet } from '../../src/model/network';
import { ip, mac, SCENARIOS, type Row, type Scenario } from './scenarios';

const WAN = { router: '203.0.113.1', host: '203.0.113.2' };
const BASE_PORTS = [22, 53, 80, 443, 445, 8080, 9000];

interface Host {
  name: string;
  ns: string;
  ip: string;
  mac: string;
  network: string;
}

interface Probe {
  from: string;
  to: string;
  ip: string;
  proto: 'tcp' | 'udp';
  port: number;
  /** "blocked", "<who>:<port>" that must answer, or "not:<who>:<port>". */
  expect: string;
  model: string;
}

function config(rows: Row[]): UciConfig {
  const out: UciConfig = {};
  rows.forEach(([name, type, values], i) => {
    const anon = name.startsWith('@');
    const id = anon ? `cfg${String(i).padStart(4, '0')}` : name;
    out[id] = { '.name': id, '.type': type, '.anonymous': anon, '.index': i, ...values } as UciSection;
  });
  return out;
}

function ranges(spec: string): [number, number][] {
  return spec
    .split(/[\s,]+/)
    .filter((p) => /^\d+([-:]\d+)?$/.test(p))
    .map((p) => p.split(/[-:]/).map(Number))
    .map(([a, b]) => [a!, b ?? a!] as [number, number]);
}

const covers = (o: Opening, proto: string, port: number) =>
  o.proto.split(' ').includes(proto) && (!o.ports || ranges(o.ports).some(([a, b]) => a <= port && port <= b));

/** What the model says about one port on a path: open, blocked, or nothing it commits to. */
function verdict(p: Path, proto: string, port: number): 'open' | 'blocked' | 'skip' {
  switch (p.level) {
    case 'all':
      return 'open';
    case 'none':
      return 'blocked';
    case 'same':
    case 'unknown':
      return 'skip';
    case 'some': {
      // The probes are IPv4: an IPv6-only rule is not about them.
      const hit = (list: Opening[]) => list.filter((o) => o.family !== 'ipv6' && covers(o, proto, port));
      if (p.base === 'allow') {
        const closed = hit(p.closed ?? []);
        if (!closed.length) return 'open';
        return closed.some((o) => !o.conditional) ? 'blocked' : 'skip';
      }
      const open = hit(p.openings);
      if (!open.length) return 'blocked';
      return open.some((o) => !o.conditional) ? 'open' : 'skip';
    }
  }
}

function plan(sc: Scenario) {
  const nets = Object.keys(sc.networks);
  const hosts: Host[] = nets.flatMap((n, i) => sc.networks[n]!.map((name, h) => ({ name, ns: name, ip: ip(i, h), mac: mac(i, h), network: n })));
  const subnets: Subnet[] = nets.map((n, i) => ({ network: n, address: `10.9.${i + 1}.0`, prefix: 24, gateway: `10.9.${i + 1}.1` }));
  const clients: Client[] = hosts.map((h) => ({ mac: h.mac, name: h.name, ip: h.ip, network: h.network, randomMac: false }));
  const fw = config(sc.firewall);
  const ctx: AccessContext = { fw, subnets, clients };

  const ports = new Set(BASE_PORTS);
  for (const [, , v] of sc.firewall) {
    for (const k of ['dest_port', 'src_dport']) {
      for (const [a, b] of ranges([v[k] ?? []].flat().join(' '))) {
        ports.add(a);
        ports.add(b);
        // Inside a range too: its ends alone say little about the middle.
        if (b - a > 1 && b - a < 60000) ports.add(a + Math.floor((b - a) / 2));
      }
    }
  }
  const portList = [...ports].sort((a, b) => a - b);
  const gateway = (network: string) => subnets.find((s) => s.network === network)!.gateway;
  const probes: Probe[] = [];
  // A port forward takes its port from everything arriving from its zone,
  // whatever address it was sent to: no other probe can use that port.
  const zoneOf = (network: string) => sc.firewall.find(([, t, v]) => t === 'zone' && [v.network ?? []].flat().includes(network))?.[2].name as string | undefined;
  const taken = (zone: string | undefined, proto: string, port: number) =>
    sc.firewall.some(([, t, v]) => {
      if (t !== 'redirect' || v.src !== zone || !([v.proto ?? ['tcp', 'udp']].flat().includes(proto))) return false;
      const ext = [v.src_dport ?? []].flat().join(' ');
      return !ext || ranges(ext).some(([a, b]) => a <= port && port <= b);
    });
  const add = (from: string, to: string, addr: string, path: Path, who: string, zone = zoneOf(hosts.find((h) => h.ns === from)?.network ?? '')) => {
    for (const proto of ['tcp', 'udp'] as const) {
      for (const port of portList) {
        if (taken(zone, proto, port)) continue;
        // The router's own DHCP replies from the internet: the model leaves them out on purpose.
        if (from === 'inet' && to === 'router' && proto === 'udp' && port === 68) continue;
        const v = verdict(path, proto, port);
        if (v === 'skip') continue;
        probes.push({ from, to, ip: addr, proto, port, expect: v === 'open' ? `${who}:${port}` : 'blocked', model: `${path.level} "${path.label}"` });
      }
    }
  };

  // Through a port forward: the answer has to come from the device it names,
  // on the port it names (or from someone else, where an earlier forward wins).
  const through = (from: string, addr: string, h: Host, forwards: Path['forwards']) => {
    for (const f of forwards) {
      // NAT loopback needs the router's internet address, which fw4 gets from netifd: not in this test.
      if (f.loopback || f.upnp) continue;
      for (const proto of f.proto.split(' ') as ('tcp' | 'udp')[]) {
        for (const port of portList) {
          if (f.external && !ranges(f.external).some(([x, y]) => x <= port && port <= y)) continue;
          const inner = f.internal && !/[-: ]/.test(f.internal) ? Number(f.internal) : port;
          const who = `${h.name}:${inner}`;
          const shadowed = f.shadowed?.some((s) => !s.ports || ranges(s.ports).some(([x, y]) => x <= port && port <= y));
          const blocked = f.blocked === 'all' || (f.blocked && ranges(f.blocked).some(([x, y]) => x <= inner && inner <= y));
          // Meant for other senders: this one must not get the device through it (a later forward may take the port).
          const notOurs = from === 'inet' && !!f.srcIp && f.srcIp !== WAN.host;
          probes.push({
            from,
            to: `${h.name} (forward ${f.name})`,
            ip: addr,
            proto,
            port,
            expect: shadowed || notOurs ? `not:${who}` : blocked ? 'blocked' : who,
            model: `forward "${f.name}"${shadowed ? ', shadowed' : ''}${blocked ? ', blocked' : ''}`,
          });
        }
      }
    }
  };

  for (const a of hosts) {
    for (const b of hosts) {
      if (a.network === b.network) continue;
      const p = pathBetween(dev(a.mac), dev(b.mac), ctx);
      // Straight to its address: what the rules and policy allow, forwards aside.
      add(a.ns, b.name, b.ip, p.forwards.length ? { ...p, level: p.openings.length ? 'some' : p.base === 'allow' ? p.level : 'none' } : p, b.name);
      through(a.ns, gateway(a.network), b, p.forwards);
    }
    add(a.ns, 'router', gateway(a.network), pathBetween(dev(a.mac), THE_ROUTER, ctx), 'router');
    add(a.ns, 'internet', WAN.host, pathBetween(dev(a.mac), INTERNET, ctx), 'inet');
  }

  // From the internet: the router itself and each device, straight to its
  // address (what rules let through) and through each port forward.
  const toRouter = pathBetween(INTERNET, THE_ROUTER, ctx);
  for (const h of hosts) {
    const p = pathBetween(INTERNET, dev(h.mac), ctx);
    add('inet', h.name, h.ip, p.routed ?? p, h.name, 'wan');
    through('inet', WAN.router, h, p.forwards);
  }
  add('inet', 'router', WAN.router, toRouter, 'router', 'wan');
  // A whole network as the source or target has to agree with its devices:
  // never "blocked" for the network when one of its devices gets through.
  for (const a of nets) {
    for (const b of nets) {
      if (a === b) continue;
      const whole = pathBetween(net(a), net(b), ctx);
      const parts = hosts.filter((h) => h.network === a).flatMap((x) => hosts.filter((h) => h.network === b).map((y) => pathBetween(dev(x.mac), dev(y.mac), ctx)));
      if (whole.level === 'none') expect(parts.every((p) => p.level === 'none'), `${sc.name}: ${a} -> ${b} is "Blocked" but a device gets through`).toBe(true);
      if (whole.level === 'all') expect(parts.every((p) => p.level === 'all'), `${sc.name}: ${a} -> ${b} is "Everything" but a device is limited`).toBe(true);
    }
  }

  return {
    name: sc.name,
    ports: portList,
    wan: WAN,
    networks: nets.map((n, i) => ({ id: n, device: `br-${n}`, gateway: `10.9.${i + 1}.1`, hosts: hosts.filter((h) => h.network === n) })),
    namespaces: [...hosts.map((h) => h.ns), 'inet'],
    // fw4 without netifd: each zone names its networks' bridges as devices.
    firewall: sc.firewall.map(([name, type, values]) => ({
      name: name.startsWith('@') ? undefined : name,
      type,
      values:
        type === 'zone'
          ? { ...values, network: [], device: [values.network ?? []].flat().map((n) => (n === 'wan' ? 'wan' : `br-${n}`)) }
          : values,
    })),
    probes,
  };
}

it('writes the plan', () => {
  const places: Place[] = [INTERNET];
  expect(places).toHaveLength(1);
  const all = SCENARIOS.map(plan);
  mkdirSync('out/fw', { recursive: true });
  writeFileSync('out/fw/plan.json', JSON.stringify(all, null, 1));
  for (const p of all) expect(p.probes.length, p.name).toBeGreaterThan(20);
  console.log(all.map((p) => `${p.name}: ${p.probes.length} probes`).join('\n'));
});
