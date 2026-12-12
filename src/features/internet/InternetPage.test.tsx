import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import type { InterfaceDump, UciConfig, UciGet } from '../../api/types';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { pick, type } from '../../../test/dom';
import { applyReviewed } from '../../../test/applyFlow';
import { asAccessPoint } from '../../../test/accessPoint';
import netJson from '../../../test/fixtures/ubus/dl-wrx36/plain/uci.get.network.json';
import sqmJson from '../../../test/fixtures/ubus/dl-wrx36/plain/uci.get.sqm.json';
import upnpdJson from '../../../test/fixtures/ubus/dl-wrx36/plain/uci.get.upnpd.json';
import ddnsJson from '../../../test/fixtures/ubus/dl-wrx36/plain/uci.get.ddns.json';
import dumpJson from '../../../test/fixtures/ubus/dl-wrx36/plain/network.interface.dump.json';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

const rec: { network: UciGet; sqm: UciGet; upnpd: UciGet; ddns: UciGet; dump: InterfaceDump } = {
  network: netJson,
  sqm: sqmJson,
  upnpd: upnpdJson,
  ddns: ddnsJson,
  dump: dumpJson,
};
const copy = (g: UciGet): UciConfig => structuredClone(g.values);

/** The DL-WRX36 factory config: DHCP WAN on port "wan", cable unplugged. */
function dlwrx36() {
  const r = resetRouter({ network: copy(rec.network), sqm: copy(rec.sqm), upnpd: copy(rec.upnpd), ddns: copy(rec.ddns) });
  r.live.ifaceDump = () => structuredClone(rec.dump);
  return r;
}

const card = async (title: string) => (await screen.findByRole('heading', { name: title })).closest('section')!;

beforeEach(() => {
  dlwrx36();
});

describe('Internet', () => {
  it('switches the WAN from DHCP to a static address, as a disruptive apply', async () => {
    renderApp('#/settings/internet');
    fireEvent.click(within(await card('Primary (WAN1)')).getByRole('button', { name: 'Edit' }));
    const drawer = await screen.findByRole('complementary', { name: 'Primary (WAN1)' });
    pick(drawer, 'Connection type', 'static');
    type(drawer, 'IP address', '203.0.113.5');
    type(drawer, 'Prefix', '29');
    type(drawer, 'Gateway', '203.0.113.1');
    type(drawer, 'DNS servers', '1.1.1.1, 9.9.9.9');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Apply Changes' }));

    await applyReviewed();
    expect(router.configs.network!.wan).toMatchObject({
      proto: 'static',
      device: 'wan',
      ipaddr: ['203.0.113.5/29'],
      gateway: '203.0.113.1',
      dns: ['1.1.1.1', '9.9.9.9'],
    });
  });

  it('shows an access point\'s connection through the LAN, and its WAN as not used', async () => {
    // The tester's setup: WAN set up but unplugged, the LAN gets an address and gateway from the main router.
    router.live.ifaceDump = () => {
      const d = structuredClone(rec.dump);
      Object.assign(d.interface.find((i) => i.interface === 'lan')!, {
        proto: 'dhcp',
        'ipv4-address': [{ address: '192.168.1.174', mask: 24 }],
        route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1', source: '192.168.1.174/32' }],
        'dns-server': ['192.168.1.1'],
      });
      return d;
    };
    renderApp('#/settings/internet');
    const lan = await card('Internet through the LAN');
    expect(within(lan).getByText('Online')).toBeTruthy();
    expect(within(lan).getByText('192.168.1.174')).toBeTruthy();
    const wan = await card('Primary (WAN1)');
    expect(within(wan).getByText('Not used')).toBeTruthy();
    expect(within(wan).queryByText('Offline')).toBeNull();
    expect(within(wan).queryByText(/connection check/)).toBeNull();
  });

  it('shows an unplugged WAN as offline on a router that routes through it', async () => {
    renderApp('#/settings/internet');
    expect(within(await card('Primary (WAN1)')).getByText('Offline')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Internet through the LAN' })).toBeNull();
  });

  it('tags the WAN with a VLAN and keeps wan6 on the same device', async () => {
    renderApp('#/settings/internet');
    fireEvent.click(within(await card('Primary (WAN1)')).getByRole('button', { name: 'Edit' }));
    const drawer = await screen.findByRole('complementary', { name: 'Primary (WAN1)' });
    type(drawer, 'VLAN ID', '7');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    expect(router.configs.network!.wan!.device).toBe('wan.7');
    expect(router.configs.network!.wan6!.device).toBe('wan.7');
  });

  it('enables Smart Queues on the real WAN device', async () => {
    renderApp('#/settings/internet');
    const sqm = await card('Smart Queues');
    fireEvent.click(within(sqm).getByRole('switch', { name: 'Enabled' }));
    type(sqm, 'Download limit', '450');
    type(sqm, 'Upload limit', '40');
    fireEvent.click(within(sqm).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    expect(router.configs.sqm!.eth1).toMatchObject({
      enabled: '1',
      interface: 'wan',
      download: '450000',
      upload: '40000',
      qdisc: 'cake',
      script: 'piece_of_cake.qos',
    });
    // The stock sqm init script is disabled, so no reload trigger exists: netui enables and restarts it.
    await waitFor(() =>
      expect(router.calls.filter((c) => c.object === 'file').map((c) => c.args)).toEqual([
        { command: '/etc/init.d/sqm', params: ['enable'] },
        { command: '/etc/init.d/sqm', params: ['restart'] },
      ]),
    );
  });

  it('turns UPnP on', async () => {
    renderApp('#/settings/internet');
    const upnp = await card('UPnP');
    fireEvent.click(within(upnp).getByRole('switch', { name: 'Enabled' }));
    fireEvent.click(within(upnp).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    expect(router.configs.upnpd!.config!.enabled).toBe('1');
    expect(await within(upnp).findByText('No active port mappings.')).toBeTruthy();
  });

  it('removes an active UPnP mapping directly after confirmation', async () => {
    router.configs.upnpd!.config!.enabled = '1';
    const rule = { num: '1', proto: 'UDP', extport: 3074, intaddr: '10.231.1.50', intport: 3074, descr: 'Xbox', host_hint: 'xbox' };
    router.overrides.push((c) => (c.object === 'luci.upnp' && c.method === 'get_status' ? { rules: [rule] } : undefined));
    renderApp('#/settings/internet');
    const upnp = await card('UPnP');
    fireEvent.click(await within(upnp).findByRole('button', { name: 'Remove mapping UDP 3074' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: /Remove port mapping/ })).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(router.calls).toContainEqual({ object: 'luci.upnp', method: 'delete_rule', args: { token: '1' } }),
    );
    expect(router.writes()).toHaveLength(0);
  });

  it('shows the factory DDNS examples honestly and adds a service', async () => {
    renderApp('#/settings/internet');
    const ddns = await card('Dynamic DNS');
    expect(within(ddns).getByText('myddns_ipv4 (example)')).toBeTruthy();
    expect(within(ddns).getAllByText('Not configured')).toHaveLength(2);

    fireEvent.click(within(ddns).getByRole('button', { name: 'Add Dynamic DNS' }));
    const drawer = await screen.findByRole('complementary', { name: 'Add Dynamic DNS' });
    pick(drawer, 'Provider', 'duckdns.org');
    type(drawer, 'Hostname', 'home.duckdns.org');
    type(drawer, 'Password or token', 'tok3n');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add' }));
    await applyReviewed();
    expect(router.configs.ddns!.home_duckdns_org).toMatchObject({
      '.type': 'service',
      enabled: '1',
      service_name: 'duckdns.org',
      lookup_host: 'home.duckdns.org',
      domain: 'home.duckdns.org',
      password: 'tok3n',
      interface: 'wan',
      ip_source: 'network',
      ip_network: 'wan',
    });
  });

  it('offers SQM, UPnP and DDNS as add-ons when those packages are missing', async () => {
    resetRouter();
    renderApp('#/settings/internet');
    await card('Primary (WAN1)');
    // Each its own card, marked as not installed, with Install.
    for (const title of ['Smart Queues', 'UPnP', 'Dynamic DNS']) {
      const c = (await screen.findByRole('heading', { name: new RegExp(`^${title}\\s*Not installed`) })).closest('section') as HTMLElement;
      expect(within(c).getByRole('button', { name: 'Install' })).toBeTruthy();
    }
    const adv = (await screen.findByRole('heading', { name: 'Advanced' })).closest('section') as HTMLElement;
    expect(within(adv).queryByRole('button', { name: 'Install' })).toBeNull();
  });
});

describe('Acceleration', () => {
  const defaults = () => Object.values(router.configs.firewall!).find((s) => s['.type'] === 'defaults')!;

  it('turns on software offloading through the apply flow', async () => {
    renderApp('#/settings/internet');
    const c = await card('Acceleration');
    expect(within(c).getByRole('tab', { name: 'Off', selected: true })).toBeTruthy();
    fireEvent.click(within(c).getByRole('tab', { name: 'Software' }));
    expect(within(c).getByText(/ones already open last until they close/)).toBeTruthy();
    fireEvent.click(within(c).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    expect(defaults()).toMatchObject({ flow_offloading: '1' });
    expect(defaults().flow_offloading_hw).toBeUndefined();
  });

  it('says hardware offloading needs the chip, and what it would skip', async () => {
    router.configs.sqm!.eth1!.enabled = '1';
    router.configs.firewall!.l = { '.anonymous': false, '.index': 90, '.name': 'l', '.type': 'netui_limit', mac: '00:11:22:33:44:55', download: '5' };
    router.configs.firewall!.p = { '.anonymous': false, '.index': 91, '.name': 'p', '.type': 'netui_person', name: 'Kid', mac: ['00:11:22:33:44:66'], paused: '1' };
    renderApp('#/settings/internet');
    const c = await card('Acceleration');
    expect(within(c).queryByRole('status')).toBeNull();
    fireEvent.click(within(c).getByRole('tab', { name: 'Hardware' }));
    expect(within(c).getByText(/on routers whose network chip supports it \(others use software offloading instead\)/)).toBeTruthy();
    expect(within(c).getByRole('status').textContent).toBe(
      'In use now: Smart Queues, speed limits. Hardware offloading will skip them. Pick Software to keep them working.',
    );
  });

  it('is not shown on an access point', async () => {
    // The card is a lazy chunk: loaded first, so its absence is not just a slow import.
    await import('./Offload');
    asAccessPoint(router);
    renderApp('#/settings/internet');
    await card('Internet through the LAN');
    await card('Smart Queues');
    expect(screen.queryByRole('heading', { name: 'Acceleration' })).toBeNull();
  });
});
