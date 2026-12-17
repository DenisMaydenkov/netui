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
  it('switches themes and keeps the standard mode choice', async () => {
    renderApp('#/settings/interface');
    expect(await screen.findByRole('heading', { name: 'Interface' })).toBeTruthy();
    const family = screen.getByRole('tablist', { name: 'Theme family' });
    expect(within(family).getByRole('tab', { name: 'Standard' }).getAttribute('aria-selected')).toBe('true');

    const mode = () => screen.getByRole('tablist', { name: 'Mode' });
    fireEvent.click(within(mode()).getByRole('tab', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('netui.theme')).toBe('dark');

    fireEvent.click(within(family).getByRole('tab', { name: 'DMWorks' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks');
    expect(localStorage.getItem('netui.theme')).toBe('dmworks');
    expect(screen.queryByRole('tablist', { name: 'Mode' })).toBeNull();

    fireEvent.click(within(family).getByRole('tab', { name: 'DMWorks Pro' }));
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro');
    expect(localStorage.getItem('netui.theme')).toBe('dmworks-pro');

    fireEvent.click(within(family).getByRole('tab', { name: 'Standard' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('netui.theme')).toBe('dark');
    expect(within(mode()).getByRole('tab', { name: 'Dark' }).getAttribute('aria-selected')).toBe('true');
  });

  it('lists Interface in the settings navigation', async () => {
    renderApp('#/settings/interface');
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Interface' })).toBeTruthy();
  });
});
