import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/preact';
import { resetRouter, router } from '../../test/fakeRouter';
import { recorded, seedDevices } from '../../test/fakeReads/devices';
import { seedJob, seedPackages } from '../../test/fakeReads/packages';
import { renderApp } from '../../test/renderApp';
import { applyReviewed } from '../../test/applyFlow';
import { UbusError, UbusStatus } from '../api/ubus';

vi.mock('../api/ubus', async (orig) => (await import('../../test/fakeRouter')).fakeUbusModule(await orig()));

const relayed = () =>
  router.calls
    .filter((c) => c.object === 'netui.devices' && c.method === 'call' && c.args.object === 'netui.packages')
    .map((c) => [c.args.method, (c.args.args as { addon?: string } | undefined)?.addon]);

beforeEach(() => resetRouter());

async function systemList(readOnly = false) {
  renderApp('#/settings/system', undefined, { readOnly });
  return screen.findByRole('list', { name: 'Add-ons' });
}

describe('Add-ons on the System page', () => {
  it('lists every add-on with its state', async () => {
    const list = await systemList();
    const wireguard = within(list).getByText('WireGuard VPN').closest('li')!;
    expect(wireguard.textContent).toMatch(/Installed/);
    expect(within(list).getByRole('button', { name: 'Install Ad Blocking' })).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(16);
  });

  it('removes one, after saying its settings stay', async () => {
    seedPackages(router, '', { wol: true });
    const list = await systemList();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Wake-on-LAN' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Wake-on-LAN?' });
    expect(dialog.textContent).toMatch(/settings stay on the router/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await within(dialog).findByText('Wake-on-LAN is removed.', {}, { timeout: 8000 })).toBeTruthy();
    expect(await within(list).findByRole('button', { name: 'Install Wake-on-LAN' })).toBeTruthy();
  }, 12_000);

  it('removes Tailscale after an apply that deletes the zone netui added for it', async () => {
    seedPackages(router, '', { tailscale: true });
    const sec = (name: string, type: string, v: Record<string, string | string[]>) =>
      ({ '.anonymous': false, '.index': 99, '.name': name, '.type': type, ...v });
    router.configs.network!.tailscale = sec('tailscale', 'interface', { proto: 'none', device: 'tailscale0' });
    router.configs.firewall!.netui_tailscale_zone = sec('netui_tailscale_zone', 'zone', { name: 'tailscale', network: ['tailscale'], input: 'ACCEPT', masq: '1' });
    const list = await systemList();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Tailscale' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Tailscale?' });
    expect(await within(dialog).findByText(/firewall zone netui added for Tailscale/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    // Nothing is removed until the config change is confirmed.
    expect(router.calls.some((c) => c.object === 'netui.packages' && c.method === 'remove')).toBe(false);
    await applyReviewed();
    expect(router.configs.network!.tailscale).toBeUndefined();
    expect(router.configs.firewall!.netui_tailscale_zone).toBeUndefined();
    expect(await within(dialog).findByText('Tailscale is removed.', {}, { timeout: 8000 })).toBeTruthy();
  }, 15_000);

  it('trying again after a failed install follows the new job, not the failed one', async () => {
    seedJob(router, '', { addon: 'wol', action: 'install', exit: 1, started: 1794750000, log: 'Not enough space: needs about 9 MB' });
    const list = await systemList();
    fireEvent.click(within(list).getByRole('button', { name: 'Install Wake-on-LAN' }));
    const dialog = await screen.findByRole('dialog', { name: 'Install Wake-on-LAN?' });
    // The old failure must never show, not even until the next status read.
    let stale = false;
    const seen = new MutationObserver(() => (stale ||= /Not enough space/.test(dialog.textContent ?? '')));
    seen.observe(dialog, { subtree: true, childList: true, characterData: true });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
    expect(await within(dialog).findByText('Wake-on-LAN is installed.', {}, { timeout: 8000 })).toBeTruthy();
    seen.disconnect();
    expect(stale).toBe(false);
  });

  it('never offers to remove the full WiFi package', async () => {
    seedPackages(router, '', { mesh: true });
    const list = await systemList();
    expect(within(list).getByText('Full WiFi Package (Mesh)').closest('li')!.textContent).toMatch(/Installed/);
    expect(within(list).queryByRole('button', { name: /Remove Full WiFi/ })).toBeNull();
  });

  it('shows a viewer the states without buttons', async () => {
    const list = await systemList(true);
    expect(within(list).getAllByRole('listitem')).toHaveLength(16);
    expect(within(list).queryAllByRole('button')).toHaveLength(0);
  });
});

describe('Add-ons on an access point', () => {
  it('installs on the access point through the gateway', async () => {
    seedDevices(router, { managed: [recorded.device] });
    renderApp('#/devices');
    fireEvent.click(await screen.findByText('Office AP'));
    const drawer = await screen.findByRole('complementary', { name: 'Office AP' });
    const list = await within(drawer).findByRole('list', { name: 'Add-ons' });
    expect(within(list).getAllByRole('listitem').map((li) => li.firstElementChild!.firstElementChild!.textContent)).toEqual([
      'Full WiFi Package (Mesh)',
      'Client Steering',
      'Firmware Updates',
    ]);
    fireEvent.click(within(list).getByRole('button', { name: 'Install Client Steering' }));
    const dialog = await screen.findByRole('dialog', { name: 'Install Client Steering on Office AP?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }));
    expect(await within(dialog).findByText('Client Steering is installed.', {}, { timeout: 8000 })).toBeTruthy();
    expect(relayed()).toContainEqual(['install', 'steering']);
    // The gateway's own packages are untouched.
    expect(router.calls.some((c) => c.object === 'netui.packages' && c.method === 'install')).toBe(false);
  }, 12_000);
});

describe('Add-ons when the status call fails', () => {
  afterEach(() => vi.useRealTimers());
  const card = async () => within((await screen.findByRole('heading', { name: 'Add-ons' })).closest('section')!);

  it('asks again after a failed call instead of staying broken', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failing = true;
    router.overrides.push((c) =>
      c.object === 'netui.packages' && c.method === 'status' && failing ? new UbusError(UbusStatus.TIMEOUT, 'netui.packages', 'status') : undefined,
    );
    renderApp('#/settings/system');
    const section = await card();
    await section.findByText(/Could not ask the router which add-ons it has .*Trying again/);
    expect(section.queryByText(/older than this page/)).toBeNull();
    failing = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await section.findByRole('list', { name: 'Add-ons' })).toBeTruthy();
    expect(section.queryByText(/Could not ask/)).toBeNull();
  });

  it('says the netui is older when the router has no add-on support, and stops asking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    router.overrides.push((c) =>
      c.object === 'netui.packages' && c.method === 'status' && ++calls ? new UbusError(UbusStatus.NOT_FOUND, 'netui.packages', 'status') : undefined,
    );
    renderApp('#/settings/system');
    await (await card()).findByText(/older than this page/);
    const seen = calls;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toBe(seen);
  });
});
