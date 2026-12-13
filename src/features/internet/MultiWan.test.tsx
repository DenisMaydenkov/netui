import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';
import { pick } from '../../../test/dom';
import { seedPackages } from '../../../test/fakeReads/packages';
import type { UciGet } from '../../api/types';
import mwan3Recorded from '../../../test/fixtures/ubus/bench-v2/gateway.uci.get.mwan3.json';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

const mwan3 = () => structuredClone((mwan3Recorded as UciGet).values);

const findCard = async () => (await screen.findByRole('heading', { name: /^Multi-WAN/ })).closest('section') as HTMLElement;

async function card() {
  renderApp('#/settings/internet');
  return findCard();
}

describe('multi-WAN', () => {
  beforeEach(() => {
    // The VM recording: eth0, eth2-eth4 on br-lan, WAN on eth1.
    resetRouter({ mwan3: mwan3() }, 'plain');
  });

  it('adds WAN2 on a spare port with failover, then shows both connections', async () => {
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'Add WAN2' }));
    const drawer = await screen.findByRole('complementary', { name: /WAN2/ });
    pick(drawer, 'Port', 'eth4');
    fireEvent.click(within(drawer).getByRole('radio', { name: /Failover/ }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Apply Changes' }));
    // The review names mwan3's sections as multi-WAN ones, not firewall rules.
    const review = await screen.findByRole('dialog', { name: /Review/i });
    expect(review.textContent).toMatch(/New Multi-WAN rule/);
    expect(review.textContent).not.toMatch(/New firewall rule/);
    await applyReviewed();
    expect(router.configs.network!.wanb).toMatchObject({ proto: 'dhcp', device: 'eth4', metric: '20' });
    expect(router.configs.network!.cfg030f15!.ports).not.toContain('eth4');
    expect(router.configs.mwan3!.wanb!.enabled).toBe('1');
    expect(router.configs.mwan3!.default_rule_v4!.use_policy).toBe('wan_wanb');
    // The WAN2 follow-up (a phone already plugged in, a standby change): once per apply.
    await waitFor(() => expect(router.calls.filter((x) => x.object === 'netui.services' && x.method === 'wan2')).toHaveLength(1));
    const after = await findCard();
    expect(await within(after).findByText('WAN2 (eth4)')).toBeTruthy();
    expect(within(after).getByText('Failover')).toBeTruthy();
    expect(await within(after).findByText('No connection')).toBeTruthy();
  });

  it('shows a repeater on standby as Standby while WAN1 works', async () => {
    const r = router;
    r.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'dhcp' } as never;
    r.configs.mwan3!.wanb!.enabled = '1';
    r.configs.wireless = {
      ...(r.configs.wireless ?? {}),
      wanb_sta: { '.name': 'wanb_sta', '.type': 'wifi-iface', '.anonymous': false, '.index': 9, device: 'radio0', mode: 'sta', network: 'wanb', ssid: 'Cafe', encryption: 'none', netui_standby: '1', disabled: '1' },
    } as never;
    const c = await card();
    expect(await within(c).findByText('Standby')).toBeTruthy();
    // WAN2's own card stays, and says it is waiting.
    const w2 = (await screen.findByRole('heading', { name: 'Secondary (WAN2)' })).closest('section') as HTMLElement;
    expect(within(w2).getByText('Standby')).toBeTruthy();
    expect(within(w2).getByText('Waiting for WAN1 to go down')).toBeTruthy();
    expect(within(w2).getByText(/joins “Cafe” as soon as WAN1 goes down/)).toBeTruthy();
  });

  it('shows standby, not a lost connection, while the repeater waits to go idle', async () => {
    const r = router;
    r.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'dhcp' } as never;
    r.configs.mwan3!.wanb!.enabled = '1';
    r.configs.wireless = {
      ...(r.configs.wireless ?? {}),
      wanb_sta: { '.name': 'wanb_sta', '.type': 'wifi-iface', '.anonymous': false, '.index': 9, device: 'radio0', mode: 'sta', network: 'wanb', ssid: 'Cafe', encryption: 'none', netui_standby: '1' },
    } as never;
    const c = await card();
    expect(await within(c).findByText('Standby')).toBeTruthy();
    expect(within(c).queryByText('No connection')).toBeNull();
  });

  it('shows WAN2 in a status card like WAN1, with Edit opening the multi-WAN editor', async () => {
    const r = router;
    r.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'dhcp', device: 'eth4' } as never;
    r.configs.mwan3!.wanb!.enabled = '1';
    const dump = r.live.ifaceDump;
    r.live.ifaceDump = () => {
      const d = dump() as { interface: unknown[] };
      d.interface.push({
        interface: 'wanb', up: true, pending: false, available: true, uptime: 125, l3_device: 'eth4', device: 'eth4', proto: 'dhcp',
        'ipv4-address': [{ address: '198.51.100.7', mask: 24 }], 'ipv6-address': [],
        route: [{ target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1' }], 'dns-server': ['198.51.100.53'],
      });
      return d;
    };
    renderApp('#/settings/internet');
    const c = (await screen.findByRole('heading', { name: 'Secondary (WAN2)' })).closest('section') as HTMLElement;
    expect(await within(c).findByText('198.51.100.7')).toBeTruthy();
    expect(within(c).getByText('198.51.100.1')).toBeTruthy();
    expect(within(c).getByText('198.51.100.53')).toBeTruthy();
    expect(within(c).getByText('eth4')).toBeTruthy();
    expect(within(c).getByText('Online')).toBeTruthy();
    fireEvent.click(within(c).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('complementary', { name: /WAN2/ })).toBeTruthy();
  });

  it('gives WAN2 its own Smart Queues limits, on WAN2\'s device', async () => {
    const r = router;
    r.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'dhcp', device: 'eth4' } as never;
    r.configs.mwan3!.wanb!.enabled = '1';
    r.configs.sqm = { eth1: { '.name': 'eth1', '.type': 'queue', '.anonymous': false, '.index': 0, enabled: '1', interface: 'eth1', download: '85000', upload: '10000' } } as never;
    renderApp('#/settings/internet');
    const c = (await screen.findByRole('heading', { name: 'Smart Queues' })).closest('section') as HTMLElement;
    fireEvent.input(await within(c).findByLabelText('WAN2 download (eth4)'), { target: { value: '50' } });
    fireEvent.input(within(c).getByLabelText('WAN2 upload'), { target: { value: '10' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    expect(router.configs.sqm!.netui_wan2).toMatchObject({ enabled: '1', interface: 'eth4', download: '50000', upload: '10000' });
  });

  it('gives a WiFi repeater WAN2 Smart Queues limits before it connects', async () => {
    const r = router;
    r.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'dhcp' } as never;
    r.configs.wireless = { ...r.configs.wireless, wanb_sta: { '.name': 'wanb_sta', '.type': 'wifi-iface', '.anonymous': false, '.index': 9, device: 'radio0', mode: 'sta', network: 'wanb', ifname: 'wanb-sta', ssid: 'Cafe WiFi' } } as never;
    r.configs.mwan3!.wanb!.enabled = '1';
    r.configs.sqm = { eth1: { '.name': 'eth1', '.type': 'queue', '.anonymous': false, '.index': 0, enabled: '1', interface: 'eth1', download: '85000', upload: '10000' } } as never;
    renderApp('#/settings/internet');
    const c = (await screen.findByRole('heading', { name: 'Smart Queues' })).closest('section') as HTMLElement;
    fireEvent.input(await within(c).findByLabelText('WAN2 download (WiFi repeater)'), { target: { value: '30' } });
    fireEvent.input(within(c).getByLabelText('WAN2 upload'), { target: { value: '5' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    expect(router.configs.sqm!.netui_wan2).toMatchObject({ enabled: '1', interface: 'wanb-sta' });
  });

  it('shows an active repeater\'s WiFi link: network, band, signal and rates', async () => {
    const r = router;
    r.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'dhcp' } as never;
    r.configs.mwan3!.wanb!.enabled = '1';
    r.configs.wireless = {
      ...(r.configs.wireless ?? {}),
      wanb_sta: { '.name': 'wanb_sta', '.type': 'wifi-iface', '.anonymous': false, '.index': 9, device: 'radio1', mode: 'sta', network: 'wanb', ssid: 'Cafe', encryption: 'psk2' },
    } as never;
    const dump = r.live.ifaceDump;
    r.live.ifaceDump = () => {
      const d = dump() as { interface: unknown[] };
      d.interface.push({
        interface: 'wanb', up: true, pending: false, available: true, uptime: 60, l3_device: 'phy1-sta0', device: 'phy1-sta0', proto: 'dhcp',
        'ipv4-address': [{ address: '192.168.50.20', mask: 24 }], 'ipv6-address': [],
        route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.50.1' }], 'dns-server': ['192.168.50.1'],
      });
      return d;
    };
    r.overrides.push((c) => {
      if (c.object !== 'iwinfo' || (c.args as { device?: string }).device !== 'phy1-sta0') return undefined;
      if (c.method === 'info') {
        return { phy: 'phy1', ssid: 'Cafe', bssid: '00:11:22:33:44:55', mode: 'Client', channel: 36, band: '5 GHz', htmode: 'HE80', signal: -61, encryption: { enabled: true, description: 'WPA2 PSK (CCMP)' } };
      }
      if (c.method === 'assoclist') {
        return { results: [{ mac: '00:11:22:33:44:55', signal: -60, noise: -95, inactive: 10, connected_time: 3725, rx: { rate: 864800, packets: 1 }, tx: { rate: 720600, packets: 1 } }] };
      }
      return undefined;
    });
    renderApp('#/settings/internet');
    const c = (await screen.findByRole('heading', { name: 'Secondary (WAN2)' })).closest('section') as HTMLElement;
    expect(await within(c).findByText('WiFi connection')).toBeTruthy();
    // Collapsed, with band and signal in its summary.
    expect(within(c).getByText('WiFi connection').closest('details')!.open).toBe(false);
    expect(await within(c).findByText('5 GHz · -60 dBm · Good')).toBeTruthy();
    expect(within(c).getByText('5 GHz · channel 36 · WiFi 6 · 80 MHz')).toBeTruthy();
    expect(within(c).getByText('-60 dBm · Good')).toBeTruthy();
    expect(within(c).getByText('↓ 864.8 Mbps · ↑ 720.6 Mbps')).toBeTruthy();
    expect(within(c).getByText('1h 2m')).toBeTruthy();
    expect(within(c).getByText('WPA2 PSK (CCMP)')).toBeTruthy();
  });

  it('warns when the repeater would take the radio that carries the mesh', async () => {
    const radio = 'radio0';
    router.configs.wireless = {
      ...(router.configs.wireless ?? {}),
      radio0: { '.name': 'radio0', '.type': 'wifi-device', '.anonymous': false, '.index': 0, band: '5g', channel: '36', htmode: 'HE80' },
      radio1: { '.name': 'radio1', '.type': 'wifi-device', '.anonymous': false, '.index': 1, band: '2g', channel: '1', htmode: 'HE20' },
      netui_mesh: { '.name': 'netui_mesh', '.type': 'wifi-iface', '.anonymous': false, '.index': 20, device: radio, mode: 'mesh', mesh_id: 'netui' },
    } as never;
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'Add WAN2' }));
    const drawer = await screen.findByRole('complementary', { name: /WAN2/ });
    fireEvent.click(within(drawer).getByRole('radio', { name: /WiFi \(repeater\)/ }));
    pick(drawer, 'Radio', radio);
    expect(await within(drawer).findByText(/This radio carries the wireless mesh/)).toBeTruthy();
    pick(drawer, 'Radio', 'radio1');
    await waitFor(() => expect(within(drawer).queryByText(/This radio carries the wireless mesh/)).toBeNull());
  });

  it('says that Tailscale in its standard firewall mode keeps multi-WAN from switching', async () => {
    seedPackages(router, '', { tailscale: true });
    const c = await card();
    expect(await within(c).findByText(/With its standard firewall mode, multi-WAN cannot switch connections/)).toBeTruthy();
  });

  it('says nothing about Tailscale without it', async () => {
    seedPackages(router, '', { tailscale: false });
    const c = await card();
    await within(c).findByRole('button', { name: 'Add WAN2' });
    expect(within(c).queryByText(/standard firewall mode/)).toBeNull();
  });

  it('removes WAN2 and gives the port back to the LAN', async () => {
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'Add WAN2' }));
    const drawer = await screen.findByRole('complementary', { name: /WAN2/ });
    pick(drawer, 'Port', 'eth4');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Done' })).getByRole('button', { name: 'OK' }));
    const after = await findCard();
    fireEvent.click(await within(after).findByRole('button', { name: 'Remove WAN2' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove WAN2?' })).getByRole('button', { name: 'Remove' }));
    await applyReviewed();
    expect(router.configs.network!.wanb).toBeUndefined();
    expect(router.configs.network!.cfg030f15!.ports).toContain('eth4');
    expect(router.configs.mwan3!.wanb!.enabled).toBe('0');
  });
});

describe('without mwan3', () => {
  it('offers the add-on', async () => {
    resetRouter({}, 'plain');
    const c = await card();
    expect(c.textContent).toMatch(/second internet connection/);
    expect(within(c).getByRole('heading').textContent).toMatch(/Not installed/);
    expect(within(c).getByRole('button', { name: 'Install' })).toBeTruthy();
  });
  // Removing a package keeps its config: Add WAN2 would change nothing that runs.
  it('offers the add-on, not Add WAN2, when only mwan3\'s config is left', async () => {
    const r = resetRouter({ mwan3: mwan3() }, 'plain');
    seedPackages(r, '', { multiwan: false });
    const c = await card();
    expect(within(c).getByRole('heading').textContent).toMatch(/Not installed/);
    expect(within(c).queryByRole('button', { name: 'Add WAN2' })).toBeNull();
  });
});
