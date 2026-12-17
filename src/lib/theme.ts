// The standard light/dark/system palette plus the DMWorks palettes, each with
// its own System/Light/Dark choice. The choice is kept per browser
// (localStorage) and applied as data-theme on <html>; index.css switches the
// palette on it. A "*"-system choice is resolved to a concrete palette here so
// CSS needs only the six static token blocks.

export type Theme =
  | 'system'
  | 'light'
  | 'dark'
  | 'dmworks'
  | 'dmworks-light'
  | 'dmworks-system'
  | 'dmworks-pro'
  | 'dmworks-pro-light'
  | 'dmworks-pro-system';

export type ThemeFamily = 'netui' | 'dmworks' | 'dmworks-pro';
export type ThemeMode = 'system' | 'light' | 'dark';

const KEY = 'netui.theme';
/** Last mode chosen inside each family, so switching families and back keeps it. */
const MODE_KEY: Record<ThemeFamily, string> = {
  netui: 'netui.theme.netui',
  dmworks: 'netui.theme.dmworks',
  'dmworks-pro': 'netui.theme.dmworks-pro',
};
const EVENT = 'netui-theme';

const ALL: Theme[] = [
  'system', 'light', 'dark', 'dmworks', 'dmworks-light', 'dmworks-system',
  'dmworks-pro', 'dmworks-pro-light', 'dmworks-pro-system',
];

const FAMILY_MODES: Record<ThemeFamily, Record<ThemeMode, Theme>> = {
  netui: { system: 'system', light: 'light', dark: 'dark' },
  dmworks: { system: 'dmworks-system', light: 'dmworks-light', dark: 'dmworks' },
  'dmworks-pro': { system: 'dmworks-pro-system', light: 'dmworks-pro-light', dark: 'dmworks-pro' },
};

const DEFAULT_MODE: Record<ThemeFamily, ThemeMode> = {
  netui: 'system',
  dmworks: 'dark',
  'dmworks-pro': 'dark',
};

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function getTheme(): Theme {
  // First visit: DMWorks Pro, the product's brand look.
  const t = stored(KEY);
  return ALL.includes(t as Theme) ? (t as Theme) : 'dmworks-pro';
}

export function themeFamily(t: Theme = getTheme()): ThemeFamily {
  if (t.startsWith('dmworks-pro')) return 'dmworks-pro';
  if (t.startsWith('dmworks')) return 'dmworks';
  return 'netui';
}

export function themeMode(t: Theme = getTheme()): ThemeMode {
  if (t === 'system' || t.endsWith('-system')) return 'system';
  if (t === 'light' || t.endsWith('-light')) return 'light';
  return 'dark';
}

export function themeFor(family: ThemeFamily, mode: ThemeMode): Theme {
  return FAMILY_MODES[family][mode];
}

/** The last System/Light/Dark choice inside one family. */
export function getMode(family: ThemeFamily): ThemeMode {
  const t = stored(MODE_KEY[family]);
  return t === 'light' || t === 'dark' ? t : DEFAULT_MODE[family];
}

/** Kept for callers that only need the standard family's choice. */
export function getNetuiTheme(): Theme {
  const mode = getMode('netui');
  return mode === 'light' || mode === 'dark' ? mode : 'system';
}

const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** Resolve a "system" choice to the palette CSS actually uses. */
function resolved(t: Theme): string {
  if (t === 'dmworks-system') return systemDark() ? 'dmworks' : 'dmworks-light';
  if (t === 'dmworks-pro-system') return systemDark() ? 'dmworks-pro' : 'dmworks-pro-light';
  return t;
}

const THEME_COLOR: Record<string, string> = {
  light: '#f4f5f7',
  dark: '#0d0f13',
  dmworks: '#000000',
  'dmworks-light': '#f2f2f2',
  'dmworks-pro': '#0f0f0f',
  'dmworks-pro-light': '#f2f2f2',
};

/** Browser chrome (favicon, address bar) cannot read CSS variables. */
function applyBrowserChrome(t: Theme, dark: boolean): void {
  const r = resolved(t);
  const favicon = document.getElementById('favicon') as HTMLLinkElement | null;
  if (favicon) {
    if (themeFamily(t) === 'netui') {
      favicon.setAttribute('href', '/favicon.ico');
      favicon.type = 'image/x-icon';
    } else {
      favicon.setAttribute('href', dark ? '/logo-mono.svg' : '/logo-mono-dark.svg');
      favicon.type = 'image/svg+xml';
    }
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = r === 'system' ? (dark ? '#0d0f13' : '#f4f5f7') : (THEME_COLOR[r] ?? '#f4f5f7');
}

export function applyTheme(t: Theme = getTheme()): void {
  const root = document.documentElement;
  const dark = isDark(t);
  if (t === 'system') {
    delete root.dataset.theme;
    root.style.colorScheme = '';
  } else {
    root.dataset.theme = resolved(t);
    // Native controls (selects, scrollbars) follow too.
    root.style.colorScheme = dark ? 'dark' : 'light';
  }
  applyBrowserChrome(t, dark);
}

export function setTheme(t: Theme): void {
  try {
    // 'system' is stored explicitly: the no-choice fallback is DMWorks Pro.
    localStorage.setItem(KEY, t);
    const family = themeFamily(t);
    const mode = themeMode(t);
    if (mode === 'system') localStorage.removeItem(MODE_KEY[family]);
    else localStorage.setItem(MODE_KEY[family], mode);
  } catch {
    // Private mode: the choice lasts until the page reloads.
  }
  applyTheme(t);
  window.dispatchEvent(new Event(EVENT));
}

export function isDark(t: Theme = getTheme()): boolean {
  if (t === 'system' || t === 'dmworks-system' || t === 'dmworks-pro-system') return systemDark();
  return t === 'dark' || t === 'dmworks' || t === 'dmworks-pro';
}

/**
 * A string that changes whenever the effective palette does, including
 * dark -> dmworks (both are dark, but the colours differ). Charts rebuild on it.
 */
export function themeKey(t: Theme = getTheme()): string {
  const r = resolved(t);
  return r === 'system' ? (systemDark() ? 'system-dark' : 'system-light') : r;
}

/** Calls `fn` when the effective theme may have changed (manual choice or system switch). */
export function onThemeChange(fn: () => void): () => void {
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  const onSystemChange = () => {
    const t = getTheme();
    if (t === 'system' || t.endsWith('-system')) applyTheme(t);
    fn();
  };
  window.addEventListener(EVENT, fn);
  mq?.addEventListener('change', onSystemChange);
  return () => {
    window.removeEventListener(EVENT, fn);
    mq?.removeEventListener('change', onSystemChange);
  };
}
