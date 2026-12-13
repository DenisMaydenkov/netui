import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/preact';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';
import { pick } from '../../../test/dom';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));


beforeEach(() => {
  resetRouter();
  localStorage.removeItem('netui.networkPurposes');
});

describe('Access Map', () => {
  it('sums up the LAN in plain words, on the last tab', async () => {
    renderApp('#/settings/security');
    const policies = await screen.findByRole('tab', { name: 'Policies', selected: true });
    const tabs = within(policies.closest('[role="tablist"]') as HTMLElement)
      .getAllByRole('tab')
      .map((t) => t.textContent);
    expect(tabs[0]).toBe('Policies');
    expect(tabs.at(-1)).toBe('Access Map');
    expect(tabs).not.toContain('Sharing');
    fireEvent.click(screen.getByRole('tab', { name: 'Access Map' }));
    // The recording forwards two ports into the LAN.
    expect(await screen.findByText('Open to the internet on 2 ports')).toBeTruthy();
    expect(screen.getByText('Who Can Start Connections')).toBeTruthy();
    // The arrow labels are buttons that open the rules behind them.
    fireEvent.click(screen.getAllByRole('button', { name: 'To Internet: Everything' })[0]!);
    expect(await screen.findByText('LAN → Internet')).toBeTruthy();
    const card = screen.getByText('LAN → Internet').closest('section')!;
    expect(within(card).getByText('LAN is allowed to start connections to the internet.')).toBeTruthy();
  });

  it('checks a network against what it is for and fixes it through the review', async () => {
    renderApp('#/settings/security/access/network:lan');
    // Nothing is checked, and nothing passes, until a purpose is chosen.
    const select = (await screen.findByLabelText('What is LAN for?')) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(screen.getByText(/^Not checked yet\./)).toBeTruthy();
    expect(screen.queryByText(/of \d+ pass/)).toBeNull();
    pick(document.body, 'What is LAN for?', 'guests');
    const check = (await screen.findByText('LAN can open this router\'s settings page and SSH')).closest('li')!;
    expect(check.textContent).toContain('Should be');
    // jsdom's address is no router address: netui cannot tell which network this
    // browser is on, so it offers no one-click way to close the router here.
    expect(within(check).queryByRole('button', { name: 'Allow Only DNS and DHCP' })).toBeNull();
    expect(within(check).getByRole('button', { name: 'Policies' })).toBeTruthy();
    expect(localStorage.getItem('netui.networkPurposes')).toBe('{"lan":"guests"}');

    // A fix that cannot cut the browser off goes through the usual review.
    pick(document.body, 'What is LAN for?', 'local');
    const out = (await screen.findByText('LAN can reach the internet')).closest('li')!;
    fireEvent.click(within(out).getByRole('button', { name: 'Block Internet' }));
    await applyReviewed();
    expect(Object.values(router.configs.firewall!).filter((s) => s['.type'] === 'forwarding' && s.src === 'lan')).toEqual([]);
  });

  it('shows nothing for a name from a link that is not one of this router\'s networks or devices', async () => {
    for (const hash of ['network:LAN', 'router', 'network:__proto__', 'network:constructor', '%25']) {
      const view = renderApp(`#/settings/security/access/${hash}`);
      const picker = (await screen.findByLabelText('Show access for')) as HTMLSelectElement;
      // The first real network instead.
      expect(picker.value).toBe('network:lan');
      view.unmount();
    }
  });

  it('opens on a device from a link', async () => {
    renderApp('#/settings/security/access/device:02:4e:55:00:01:10');
    const picker = (await screen.findByLabelText('Show access for')) as HTMLSelectElement;
    expect(picker.value).toBe('device:02:4e:55:00:01:10');
    expect(screen.getByText('Can reach it', { selector: 'div' })).toBeTruthy();
  });
});

describe('Client panel Access tab', () => {
  it('lists both directions and links to the map', async () => {
    renderApp('#/clients/02-4E-55-00-01-10');
    fireEvent.click(await screen.findByRole('tab', { name: 'Access' }));
    expect(await screen.findByText('It can reach')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open the Access Map' });
    expect(link.getAttribute('href')).toContain('/settings/security/access/device%3A02%3A4e%3A55%3A00%3A01%3A10');
  });
});
