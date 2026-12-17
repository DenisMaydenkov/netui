import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/preact';
import { resetRouter } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';

beforeEach(() => {
  localStorage.clear();
  resetRouter();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.colorScheme = '';
});

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.colorScheme = '';
});

describe('Interface settings', () => {
  it('offers System/Light/Dark for every theme family and carries the mode over', async () => {
    renderApp('#/settings/interface');
    expect(await screen.findByRole('heading', { name: 'Interface' })).toBeTruthy();
    const family = screen.getByRole('tablist', { name: 'Theme family' });
    const mode = () => screen.getByRole('tablist', { name: 'Mode' });
    expect(within(family).getByRole('tab', { name: 'Standard' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('tablist', { name: 'Language' }).length).toBeGreaterThan(0);

    fireEvent.click(within(mode()).getByRole('tab', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(within(family).getByRole('tab', { name: 'DMWorks' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks');
    expect(within(mode()).getByRole('tab', { name: 'Dark' }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(within(mode()).getByRole('tab', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks-light');
    expect(document.documentElement.style.colorScheme).toBe('light');

    fireEvent.click(within(family).getByRole('tab', { name: 'DMWorks Pro' }));
    // The Light mode carries over from DMWorks instead of resetting to dark.
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro-light');
    expect(within(mode()).getByRole('tab', { name: 'Light' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(mode()).getByRole('tab', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro');
    fireEvent.click(within(mode()).getByRole('tab', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro-light');

    fireEvent.click(within(family).getByRole('tab', { name: 'Standard' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(within(mode()).getByRole('tab', { name: 'Light' }).getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the System mode when switching to a DMWorks family', async () => {
    renderApp('#/settings/interface');
    const family = await screen.findByRole('tablist', { name: 'Theme family' });
    const mode = () => screen.getByRole('tablist', { name: 'Mode' });
    fireEvent.click(within(mode()).getByRole('tab', { name: 'System' }));
    fireEvent.click(within(family).getByRole('tab', { name: 'DMWorks Pro' }));
    expect(within(mode()).getByRole('tab', { name: 'System' }).getAttribute('aria-selected')).toBe('true');
    expect(['dmworks-pro', 'dmworks-pro-light']).toContain(document.documentElement.dataset.theme);
  });

  it('offers an install button when Chrome fires beforeinstallprompt', async () => {
    renderApp('#/settings/interface');
    await screen.findByRole('heading', { name: 'Interface' });
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    const event = new Event('beforeinstallprompt', { cancelable: true });
    fireEvent(window, event);
    expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
  });

  it('lists Interface in the settings navigation', async () => {
    renderApp('#/settings/interface');
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Interface' })).toBeTruthy();
  });
});
