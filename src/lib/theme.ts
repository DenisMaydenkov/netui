// Light, dark, or whatever the system uses, plus the two DMWorks dark palettes
// (amoled "dmworks" and "dmworks-pro"). The choice is kept per browser
// (localStorage) and applied as data-theme on <html>; index.css switches the
// palette on it, and on the system setting when there is none.

export type Theme = 'system' | 'light' | 'dark' | 'dmworks' | 'dmworks-pro';

/** The three entries of the theme picker: the standard netui look and the two DMWorks palettes. */
export type ThemeFamily = 'netui' | 'dmworks' | 'dmworks-pro';

const KEY = 'netui.theme';
/** Last System/Light/Dark choice, kept while a DMWorks theme is active. */
const NETUI_KEY = 'netui.theme.netui';
const EVENT = 'netui-theme';

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function getTheme(): Theme {
  const t = stored(KEY);
  if (t === 'light' || t === 'dark' || t === 'dmworks' || t === 'dmworks-pro') return t;
  return 'system';
}

/** Which picker entry a theme belongs to. */
export function themeFamily(t: Theme = getTheme()): ThemeFamily {
  return t === 'dmworks' || t === 'dmworks-pro' ? t : 'netui';
}

/** The standard theme's own choice (system, light or dark), remembered across DMWorks switches. */
export function getNetuiTheme(): Theme {
  const t = stored(NETUI_KEY);
  return t === 'light' || t === 'dark' ? t : 'system';
}

export function applyTheme(t: Theme = getTheme()): void {
  const root = document.documentElement;
  if (t === 'system') {
    delete root.dataset.theme;
    root.style.colorScheme = '';
  } else {
    root.dataset.theme = t;
    // Native controls (selects, scrollbars) follow too.
    root.style.colorScheme = isDark(t) ? 'dark' : 'light';
  }
}

export function setTheme(t: Theme): void {
  try {
    if (t === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
    // Remember the standard choice so returning from DMWorks restores it.
    if (t === 'system') localStorage.removeItem(NETUI_KEY);
    else if (t === 'light' || t === 'dark') localStorage.setItem(NETUI_KEY, t);
  } catch {
    // Private mode: the choice lasts until the page reloads.
  }
  applyTheme(t);
  window.dispatchEvent(new Event(EVENT));
}

const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

export function isDark(t: Theme = getTheme()): boolean {
  if (t === 'dark' || t === 'dmworks' || t === 'dmworks-pro') return true;
  return t === 'system' && systemDark();
}

/**
 * A string that changes whenever the effective palette does, including
 * dark -> dmworks (both are dark, but the colours differ). Charts rebuild on it.
 */
export function themeKey(t: Theme = getTheme()): string {
  return t === 'system' ? (systemDark() ? 'system-dark' : 'system-light') : t;
}

/** Calls `fn` when the effective theme may have changed (manual choice or system switch). */
export function onThemeChange(fn: () => void): () => void {
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  window.addEventListener(EVENT, fn);
  mq?.addEventListener('change', fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    mq?.removeEventListener('change', fn);
  };
}
