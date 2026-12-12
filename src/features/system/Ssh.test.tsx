import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';
import { seedSshKeys } from '../../../test/fakeReads/ssh';
import type { UciConfig } from '../../api/types';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

const dropbear = (extra: Record<string, string> = {}) =>
  ({ cfg: { '.name': 'cfg', '.type': 'dropbear', '.anonymous': true, '.index': 0, PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22', ...extra } }) as unknown as UciConfig;
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGx0Zm9vYmFyYmF6cXV4 me@mac';

const card = async () => (await screen.findByRole('heading', { name: 'SSH' })).closest('section, div.rounded-xl')! as HTMLElement;

describe('SSH', () => {
  beforeEach(() => {
    seedSshKeys(resetRouter({ dropbear: dropbear() }));
  });

  it('adds a key, then turns password sign-in off through the apply flow', async () => {
    renderApp('#/settings/system');
    const c = await card();
    await within(c).findByText('No keys yet.');
    const password = within(c).getByRole('switch', { name: 'Password sign-in' }) as HTMLInputElement;
    expect(password.disabled).toBe(true);
    expect(within(c).getByText('Add an SSH key below before turning this off.')).toBeTruthy();

    fireEvent.click(within(c).getByRole('button', { name: 'Add Key' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add SSH Key' });
    fireEvent.input(within(dialog).getByLabelText('Public key'), { target: { value: KEY } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await within(c).findByText('me@mac');
    await waitFor(() => expect(password.disabled).toBe(false));
    fireEvent.click(password);

    fireEvent.click(within(c).getByRole('button', { name: 'Apply Changes' }));
    await applyReviewed();
    await waitFor(() => expect(router.configs.dropbear!.cfg).toMatchObject({ PasswordAuth: 'off', RootPasswordAuth: 'off', enable: '1' }));
    // Recorded as a change made on the System page.
    expect(router.calls.find((x) => x.object === 'netui.history' && x.method === 'record')?.args).toMatchObject({ page: '/settings/system' });
  });

  it('keeps password sign-in on while the keys cannot be read', async () => {
    resetRouter({ dropbear: dropbear() }); // no netui.ssh
    renderApp('#/settings/system');
    const c = await card();
    await within(c).findByText('netui could not read the SSH keys, so password sign-in stays on.');
    expect((within(c).getByRole('switch', { name: 'Password sign-in' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('keeps the last key while password sign-in is off, and says other lines stay', async () => {
    seedSshKeys(resetRouter({ dropbear: dropbear({ PasswordAuth: 'off', RootPasswordAuth: 'off' }) }), [KEY], 2);
    renderApp('#/settings/system');
    const c = await card();
    await within(c).findByText('me@mac');
    expect((within(c).getByRole('button', { name: 'Remove me@mac' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(c).getByText(/The keys file has 2 more lines netui does not show/)).toBeTruthy();
  });

  it('refuses a private key', async () => {
    renderApp('#/settings/system');
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'Add Key' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add SSH Key' });
    fireEvent.input(within(dialog).getByLabelText('Public key'), { target: { value: '-----BEGIN OPENSSH PRIVATE KEY-----' } });
    expect(within(dialog).getByText(/That is a private key/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
