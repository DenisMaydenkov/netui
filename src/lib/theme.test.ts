import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, getNetuiTheme, getTheme, isDark, onThemeChange, setTheme, themeFamily, themeKey } from './theme';

afterEach(() => {
  setTheme('system');
  localStorage.clear();
});

describe('theme', () => {
  it('follows the system until a choice is made', () => {
    expect(getTheme()).toBe('system');
    applyTheme();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('keeps a manual choice, marks <html> and tells listeners', () => {
    const fn = vi.fn();
    const off = onThemeChange(fn);
    setTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(getTheme()).toBe('dark');
    expect(isDark()).toBe(true);
    expect(fn).toHaveBeenCalledOnce();
    off();
    setTheme('light');
    expect(isDark()).toBe(false);
    expect(fn).toHaveBeenCalledOnce();
  });

  it('forgets the choice when set back to system', () => {
    setTheme('light');
    setTheme('system');
    expect(localStorage.getItem('netui.theme')).toBeNull();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('switches to the DMWorks palettes and remembers the standard choice', () => {
    setTheme('dark');
    expect(themeFamily()).toBe('netui');
    expect(getNetuiTheme()).toBe('dark');

    setTheme('dmworks');
    expect(document.documentElement.dataset.theme).toBe('dmworks');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(getTheme()).toBe('dmworks');
    expect(themeFamily()).toBe('dmworks');
    expect(isDark()).toBe(true);
    expect(themeKey()).toBe('dmworks');
    // The standard theme's own choice is kept while DMWorks is active.
    expect(getNetuiTheme()).toBe('dark');

    setTheme('dmworks-pro');
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro');
    expect(themeFamily()).toBe('dmworks-pro');
    expect(themeKey()).toBe('dmworks-pro');

    setTheme('light');
    expect(themeFamily()).toBe('netui');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(isDark()).toBe(false);
    expect(themeKey()).toBe('light');
  });

  it('marks the effective system palette in the chart key', () => {
    setTheme('system');
    expect(['system-dark', 'system-light']).toContain(themeKey());
  });
});
