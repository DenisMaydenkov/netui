import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import { resetRouter } from '../../test/fakeRouter';
import { renderApp } from '../../test/renderApp';
import synthetic from '../../test/fixtures/ubus/dl-wrx36/log.read.synthetic.json';
import type { LogRead } from '../api/types';
import { PAGES, searchItems, type SearchItem } from './Search';
import { SETTINGS } from './searchIndex';

vi.mock('../api/ubus', async (orig) => (await import('../../test/fakeRouter')).fakeUbusModule(await orig()));

const extra: LogRead = synthetic;

beforeEach(() => {
  localStorage.clear();
  resetRouter();
});

describe('searchItems', () => {
  const items: SearchItem[] = [
    { group: 'Clients', label: 'laptop', href: '/clients/02:4e:55:00:01:10', keywords: ['02:4e:55:00:01:10', '024e55000110', '10.231.1.10'] },
    { group: 'Clients', label: 'my-laptop', href: '/clients/aa', keywords: [] },
    { group: 'WiFi', label: 'Home', href: '/settings/wifi', keywords: ['wifi'] },
    ...PAGES,
  ];

  it('lists pages for an empty query', () => {
    expect(searchItems(items, '  ')).toEqual(PAGES);
  });

  it('ranks label prefixes first and matches MACs in any form and IPs', () => {
    expect(searchItems(items, 'lap').map((i) => i.label)).toEqual(['laptop', 'my-laptop']);
    expect(searchItems(items, '024E55').map((i) => i.label)).toEqual(['laptop']);
    expect(searchItems(items, '10.231.1.10').map((i) => i.label)).toEqual(['laptop']);
    // The page named WiFi first: its label matches, the network only by keyword.
    expect(searchItems(items, 'wifi').map((i) => `${i.group}:${i.label}`)).toEqual(['Pages:WiFi', 'WiFi:Home']);
    expect(searchItems(items, 'firewall rules').map((i) => i.href)).toEqual(['/settings/security']);
    expect(searchItems(items, 'acceleration').map((i) => i.href)).toEqual(['/settings/internet']);
    expect(searchItems(items, 'bufferbloat').map((i) => i.href)).toEqual(['/settings/internet']);
  });

  it('finds settings inside pages by name and by the words people use for them', () => {
    const find = (q: string) => searchItems([...PAGES, ...SETTINGS], q).filter((i) => i.group === 'Settings');
    expect(find('tailscale').map((i) => [i.label, i.href, i.detail])).toEqual([['Tailscale', '/settings/vpn', 'VPN']]);
    expect(find('port forward')[0]).toMatchObject({ label: 'Port Forwarding', tab: 'Port Forwarding' });
    expect(find('reservation').map((i) => i.label)).toEqual(['Fixed IP Addresses']);
    expect(find('bufferbloat').map((i) => i.label)).toEqual(['Smart Queues']);
    expect(find('kill switch').map((i) => i.label)).toEqual(['VPN Service']);
    // A setting named so comes before a page that only lists the words.
    expect(searchItems([...PAGES, ...SETTINGS], 'port forward')[0]).toMatchObject({ group: 'Settings', label: 'Port Forwarding' });
    expect(searchItems([...PAGES, ...SETTINGS], 'vpn')[0]).toMatchObject({ group: 'Pages', label: 'VPN' });
  });
});

// Pages without the dashboard's throughput chart: uPlot needs Path2D,
// which jsdom lacks, once two samples have been taken.
describe('global search', () => {
  it('opens with Ctrl+K, finds a client by name and navigates on Enter', async () => {
    renderApp('#/logs');
    await screen.findByRole('heading', { name: 'System Log' });

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const box = await screen.findByRole('combobox', { name: 'Search netui' });
    fireEvent.input(box, { target: { value: 'laptop' } });
    await screen.findByRole('option', { name: /laptop/ });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() => expect(location.hash).toBe('#/clients/02:4e:55:00:01:10'));
    expect(screen.queryByRole('combobox', { name: 'Search netui' })).toBeNull();
  });

  it('moves through results with the arrow keys and closes on Escape', async () => {
    renderApp('#/clients');
    fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
    const box = await screen.findByRole('combobox', { name: 'Search netui' });
    fireEvent.input(box, { target: { value: 'settings' } });
    const options = await screen.findAllByRole('option');
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box, { key: 'Enter' });
    // Settings pages, alphabetical: Change History, then Diagnostics.
    await waitFor(() => expect(location.hash).toBe('#/settings/diagnostics'));

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Search netui' }), { key: 'Escape' });
    expect(screen.queryByRole('combobox', { name: 'Search netui' })).toBeNull();
  });
});

describe('search lands on a setting', () => {
  it('opens the page and the tab a setting is on', async () => {
    renderApp('#/clients');
    fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
    const box = await screen.findByRole('combobox', { name: 'Search netui' });
    fireEvent.input(box, { target: { value: 'dmz' } });
    await screen.findByRole('option', { name: /DMZ/ });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(location.hash).toBe('#/settings/security'));
    // The Port Forwarding tab is opened and the DMZ card outlined.
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Port Forwarding' }).getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(document.querySelector('.search-hit')?.textContent).toMatch(/^DMZ/));
  });
});

describe('notifications', () => {
  it('starts with nothing unread on first use', async () => {
    renderApp('#/clients');
    await waitFor(() => expect(localStorage.getItem('netui.notifications.seen')).not.toBeNull());
    expect(screen.queryByTestId('notification-count')).toBeNull();
  });

  it('counts important events since last opened, and clears the count on open', async () => {
    const seen = extra.log.find((e) => e.id === 1050)!;
    localStorage.setItem('netui.notifications.seen', JSON.stringify({ id: seen.id, time: seen.time }));
    renderApp('#/clients');

    const badge = await screen.findByTestId('notification-count');
    // After 1050: IPv6 up, ssh bad password, LuCI failed + accepted, internet
    // and IPv6 down, password and pubkey ssh logins.
    expect(badge.textContent).toBe('8');

    fireEvent.click(screen.getByRole('button', { name: 'Notifications (8 new)' }));
    const pop = await screen.findByRole('dialog', { name: 'Notifications' });
    await within(pop).findByText('Internet connection lost');
    expect(within(pop).getAllByLabelText('Unread')).toHaveLength(8);
    expect(screen.queryByTestId('notification-count')).toBeNull();
    expect(JSON.parse(localStorage.getItem('netui.notifications.seen')!).id).toBe(1064);

    fireEvent.click(within(pop).getByRole('link', { name: 'View all events' }));
    await waitFor(() => expect(location.hash).toBe('#/logs'));
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull();
  });

  it('flags a device never seen before', async () => {
    // Known before: only the wired PC. The phone joins in the synthetic log.
    localStorage.setItem('netui.notifications.seen', JSON.stringify({ id: 1038, time: 1760313265756 }));
    localStorage.setItem('netui.notifications.knownMacs', JSON.stringify({ '00:00:5e:00:53:01': 0 }));
    renderApp('#/clients');
    fireEvent.click(await screen.findByRole('button', { name: /Notifications \(\d+ new\)/ }));
    const pop = await screen.findByRole('dialog', { name: 'Notifications' });
    expect(await within(pop).findByText('New device')).toBeTruthy();
    expect(within(pop).getByText(/connected to/).textContent).toContain('3a:7c:12:9e:44:01');
  });
});

describe('theme', () => {
  it('switches between the standard, DMWorks and DMWorks Pro themes from the account menu', async () => {
    resetRouter();
    renderApp('#/');
    fireEvent.click(await screen.findByLabelText('Account'));
    const theme = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(theme).getByRole('radio', { name: 'Standard' }).getAttribute('aria-checked')).toBe('true');
    const mode = screen.getByRole('tablist', { name: 'Mode' });
    expect(within(mode).getByRole('tab', { name: 'System' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(mode).getByRole('tab', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('netui.theme')).toBe('dark');
    fireEvent.click(within(mode).getByRole('tab', { name: 'System' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem('netui.theme')).toBeNull();
    // DMWorks themes replace the System/Light/Dark tabs.
    fireEvent.click(within(theme).getByRole('radio', { name: 'DMWorks' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks');
    expect(localStorage.getItem('netui.theme')).toBe('dmworks');
    expect(screen.queryByRole('tablist', { name: 'Mode' })).toBeNull();
    fireEvent.click(within(theme).getByRole('radio', { name: 'DMWorks Pro' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro');
    expect(localStorage.getItem('netui.theme')).toBe('dmworks-pro');
    // Back to standard: the remembered System/Light/Dark choice returns.
    fireEvent.click(within(theme).getByRole('radio', { name: 'Standard' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(screen.getByRole('tablist', { name: 'Mode' })).toBeTruthy();
  });

  it('closes the account menu after a choice, on a click elsewhere and on Escape', async () => {
    resetRouter();
    renderApp('#/');
    const menu = (await screen.findByLabelText('Account')).closest('details')!;
    menu.open = true;
    fireEvent.click(within(menu).getByRole('tab', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(menu.open).toBe(false);
    menu.open = true;
    fireEvent.mouseDown(menu.querySelector('div')!);
    expect(menu.open).toBe(true);
    fireEvent.mouseDown(document.body);
    expect(menu.open).toBe(false);
    menu.open = true;
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(menu.open).toBe(false);
    fireEvent.click(within(menu).getByRole('tab', { name: 'System' }));
  });
});
