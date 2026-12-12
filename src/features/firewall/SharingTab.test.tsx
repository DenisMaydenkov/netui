import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import type { DhcpLeases, UciConfig } from '../../api/types';
import { fixtures } from '../../../test/fixtures';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { pick } from '../../../test/dom';
import { applyReviewed } from '../../../test/applyFlow';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

// The dev-container recording (lan 10.231.1.0/24, laptop at .128) plus an
// isolated iot network the way netui creates one, with a speaker on it.
const LAPTOP = '02:4e:55:00:01:10';
const SPEAKER = 'aa:00:00:00:10:04';

function withIot(): Record<string, UciConfig> {
  const network = fixtures.uci.network();
  network.iot = { '.name': 'iot', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'static', device: 'br-lan.10', ipaddr: ['192.168.10.1/24'] } as never;
  const firewall = fixtures.uci.firewall();
  const add = (name: string, type: string, values: Record<string, unknown>, i: number) =>
    (firewall[name] = { '.name': name, '.type': type, '.anonymous': true, '.index': 90 + i, ...values } as never);
  add('z_iot', 'zone', { name: 'iot', network: ['iot'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }, 0);
  add('f_iot', 'forwarding', { src: 'iot', dest: 'wan' }, 1);
  return { network, firewall };
}

beforeEach(() => {
  resetRouter(withIot());
  router.overrides.push((c) => {
    if (c.object !== 'luci-rpc' || c.method !== 'getDHCPLeases') return undefined;
    const l: DhcpLeases = fixtures.leases();
    l.dhcp_leases.push({ hostname: 'kitchen-speaker', ipaddr: '192.168.10.104', macaddr: SPEAKER.toUpperCase(), expires: 4000 } as never);
    return l;
  });
});

const rules = () => Object.values(router.configs.firewall!).filter((s) => s['.type'] === 'rule');

async function openSharing() {
  renderApp('#/settings/security');
  fireEvent.click(await screen.findByRole('tab', { name: 'Sharing' }));
  return screen.findByRole('heading', { name: 'Can this reach that?' });
}

describe('Sharing', () => {
  it('explains why a device cannot reach another network, then shares it from the answer', async () => {
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', `dev:${LAPTOP}`);
    pick(check, 'To', `dev:${SPEAKER}`);
    const answer = within(check).getByRole('status');
    expect(answer.textContent).toContain('No');
    expect(answer.textContent).toContain('laptop cannot reach kitchen-speaker: devices on LAN may only use the internet.');

    fireEvent.click(within(answer).getByRole('button', { name: 'Let laptop cast and stream' }));
    const builder = screen.getByRole('heading', { name: 'Share something' }).parentElement!;
    expect(builder.textContent).toContain('laptop can cast and stream to kitchen-speaker.');
    expect(builder.textContent).toMatch(/keeps the address 192\.168\.10\.104/);
    fireEvent.click(within(builder).getByRole('button', { name: 'Share' }));
    await applyReviewed();

    expect(rules()).toContainEqual(
      expect.objectContaining({
        '.name': 'netui_share_cast_1',
        name: 'laptop can cast and stream to kitchen-speaker',
        src: 'lan',
        src_mac: [LAPTOP.toUpperCase()],
        dest: 'iot',
        dest_ip: ['192.168.10.104'],
        target: 'ACCEPT',
      }),
    );
    const hosts = Object.values(router.configs.dhcp!).filter((s) => s['.type'] === 'host');
    expect(hosts).toContainEqual(expect.objectContaining({ mac: [SPEAKER.toUpperCase()], ip: '192.168.10.104' }));
  });

  it('lists a share as a sentence and stops it', async () => {
    router.configs.firewall!.netui_share_print_1 = {
      '.name': 'netui_share_print_1',
      '.type': 'rule',
      '.anonymous': false,
      '.index': 99,
      name: 'IoT can print and scan on laptop',
      src: 'iot',
      dest: 'lan',
      dest_ip: ['10.231.1.128'],
      proto: 'tcp',
      dest_port: ['80', '443', '515', '631', '9100'],
      target: 'ACCEPT',
    } as never;
    await openSharing();
    const item = (await screen.findByText('IoT can print and scan on laptop')).closest('li')!;
    fireEvent.click(within(item).getByRole('button', { name: /Stop sharing/ }));
    await applyReviewed();
    expect(router.configs.firewall!.netui_share_print_1).toBeUndefined();
  });

  it('says when something is already possible', async () => {
    await openSharing();
    const builder = screen.getByRole('heading', { name: 'Share something' }).parentElement!;
    await waitFor(() => expect(within(builder).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(builder, 'Who', `dev:${LAPTOP}`);
    pick(builder, 'What', 'net:lan');
    expect(within(builder).getByRole('status').textContent).toMatch(/same network/);
    expect(within(builder).getByRole('button', { name: 'Share' })).toHaveProperty('disabled', true);
  });
});
