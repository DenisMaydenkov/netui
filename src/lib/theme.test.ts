import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  getMode,
  getNetuiTheme,
  getTheme,
  isDark,
  onThemeChange,
  setTheme,
  themeFamily,
  themeFor,
  themeKey,
  themeMode,
} from './theme';

afterEach(() => {
  setTheme('system');
  localStorage.clear();
});

describe('theme', () => {
  it('defaults to DMWorks Pro until a choice is made', () => {
    expect(getTheme()).toBe('dmworks-pro');
    applyTheme();
    expect(document.documentElement.dataset.theme).toBe('dmworks-pro');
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

  it('keeps an explicit System choice instead of falling back to the default', () => {
    setTheme('light');
    setTheme('system');
    expect(localStorage.getItem('netui.theme')).toBe('system');
    // The Standard System palette is resolved by CSS media queries, no marker.
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('switches to the DMWorks palettes and remembers each family mode', () => {
    setTheme('dark');
    expect(themeFamily()).toBe('netui');
    expect(getNetuiTheme()).toBe('dark');

    setTheme('dmworks');
    expect(document.documentElement.dataset.theme).toBe('dmworks');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(getTheme()).toBe('dmworks');
    expect(themeFamily()).toBe('dmworks');
    expect(themeMode()).toBe('dark');
    expect(isDark()).toBe(true);
    expect(themeKey()).toBe('dmworks');

    setTheme('dmworks-light');
    expect(document.documentElement.dataset.theme).toBe('dmworks-light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(isDark()).toBe(false);
    expect(getMode('dmworks')).toBe('light');

    setTheme('dmworks-pro-light');
    expect(themeFamily()).toBe('dmworks-pro');
    expect(themeMode()).toBe('light');
    expect(getMode('dmworks-pro')).toBe('light');

    setTheme('light');
    expect(themeFamily()).toBe('netui');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(getNetuiTheme()).toBe('light');
  });

  it('maps family and mode to a theme and resolves system choices', () => {
    expect(themeFor('netui', 'system')).toBe('system');
    expect(themeFor('dmworks', 'dark')).toBe('dmworks');
    expect(themeFor('dmworks', 'light')).toBe('dmworks-light');
    expect(themeFor('dmworks-pro', 'system')).toBe('dmworks-pro-system');

    setTheme('dmworks-system');
    expect(['dmworks', 'dmworks-light']).toContain(document.documentElement.dataset.theme);
    expect(themeMode()).toBe('system');
    expect(themeKey()).toBe(document.documentElement.dataset.theme);
  });

  it('keeps one brand favicon across palettes and follows the theme colour', () => {
    const link = document.createElement('link');
    link.id = 'favicon';
    link.rel = 'icon';
    link.setAttribute('href', '/favicon.svg');
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(link, meta);
    try {
      setTheme('dmworks');
      expect(link.getAttribute('href')).toBe('/favicon.svg');
      expect(meta.content).toBe('#000000');
      setTheme('dmworks-light');
      expect(link.getAttribute('href')).toBe('/favicon.svg');
      expect(meta.content).toBe('#f2f2f2');
      setTheme('dmworks-pro');
      expect(link.getAttribute('href')).toBe('/favicon.svg');
      expect(meta.content).toBe('#0f0f0f');
    } finally {
      link.remove();
      meta.remove();
    }
  });

  it('marks the effective system palette in the chart key', () => {
    setTheme('system');
    expect(['system-dark', 'system-light']).toContain(themeKey());
  });
});
