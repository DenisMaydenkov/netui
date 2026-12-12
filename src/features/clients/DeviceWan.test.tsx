import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/preact';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';
import type { UciConfig, UciGet } from '../../api/types';
import mwan3Recorded from '../../../test/fixtures/ubus/bench-v2/gateway.uci.get.mwan3.json';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

const UNNAMED = 'DA:A1:19:00:01:11';

async function openSettings() {
  renderApp('#/clients');
  fireEvent.click(await screen.findByText(UNNAMED.toLowerCase()));
  const drawer = await screen.findByRole('complementary');
  fireEvent.click(within(drawer).getByRole('tab', { name: 'Settings' }));
  return drawer;
}

/** The fake router with WAN2 set up (a DHCP WAN2 on a port, enabled in mwan3). */
function withWan2() {
  const mwan3 = structuredClone((mwan3Recorded as UciGet).values) as UciConfig;
  mwan3.wanb!.enabled = '1';
  router.configs.mwan3 = mwan3;
  router.configs.network!.wanb = { '.name': 'wanb', '.type': 'interface', '.anonymous': false, '.index': 99, proto: 'dhcp', device: 'lan4' } as never;
}

beforeEach(() => resetRouter());

describe('a device’s internet connection (multi-WAN)', () => {
  it('is not offered without WAN2', async () => {
    const drawer = await openSettings();
    await within(drawer).findByText('Speed limit');
    expect(within(drawer).queryByText('Internet connection')).toBeNull();
  });

  it('pins the device to WAN2 only, with a reservation, through the apply flow', async () => {
    withWan2();
    const drawer = await openSettings();
    const section = (await within(drawer).findByText('Internet connection')).closest('section, div')!.parentElement! as HTMLElement;
    fireEvent.click(within(section).getByRole('radio', { name: /WAN2 only/ }));
    expect(within(section).getByText(/IPv6 to the internet is off for this device/)).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Apply' }));
    await applyReviewed();
    const rule = router.configs.mwan3!.devdaa119000111;
    expect(rule).toMatchObject({ '.type': 'rule', src_ip: '10.231.1.192', use_policy: 'wanb_only' });
    const hosts = Object.values(router.configs.dhcp!).filter((s) => s['.type'] === 'host');
    expect(hosts).toContainEqual(expect.objectContaining({ mac: [UNNAMED], ip: '10.231.1.192' }));
    expect(router.configs.firewall!.netui_dev6_daa119000111).toMatchObject({ family: 'ipv6', src_mac: UNNAMED, target: 'REJECT' });
  });
});
