import { useEffect, useState } from 'preact/hooks';
import { Button, Card, Page, Segmented } from '../../components/ui';
import { setLocale, useLocale, type Locale } from '../../lib/i18n';
import {
  getTheme,
  onThemeChange,
  setTheme,
  themeFamily,
  themeFor,
  themeMode,
  type Theme,
  type ThemeFamily,
  type ThemeMode,
} from '../../lib/theme';

const FAMILIES: { value: ThemeFamily; label: string }[] = [
  { value: 'netui', label: 'Standard' },
  { value: 'dmworks', label: 'DMWorks' },
  { value: 'dmworks-pro', label: 'DMWorks Pro' },
];
const MODES: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

/** Appearance settings: all client-side, nothing is applied to the router. */
export function InterfacePage() {
  const [theme, choose] = useState<Theme>(getTheme);
  useEffect(() => onThemeChange(() => choose(getTheme())), []);
  const family = themeFamily(theme);
  const mode = themeMode(theme);
  const locale = useLocale();
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallPromptEvent);
    };
    const onInstalled = () => setInstallEvent(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const apply = (next: Theme) => {
    choose(next);
    setTheme(next);
  };

  return (
    <Page title="Interface" subtitle="How netui looks in this browser.">
      <div class="max-w-3xl space-y-4">
        <Card title="Theme">
          <p class="pb-3 text-xs text-muted">
            The choice is saved in this browser only; the router's settings are not changed.
          </p>
          <Segmented
            label="Theme family"
            value={family}
            onChange={(next) => apply(themeFor(next, mode))}
            options={FAMILIES}
          />
          <div class="mt-5">
            <p class="pb-2 text-[13px] font-medium">Mode</p>
            <Segmented
              label="Mode"
              value={mode}
              onChange={(next) => apply(themeFor(family, next))}
              options={MODES}
            />
          </div>
        </Card>
        <Card title="Language">
          <Segmented
            label="Language"
            value={locale}
            onChange={(next) => setLocale(next as Locale)}
            options={[
              { value: 'en', label: 'English' },
              { value: 'ru', label: 'Русский' },
            ]}
          />
        </Card>
        <Card title="Install app">
          <p class="pb-3 text-xs text-muted">
            Open this panel over a trusted HTTPS address to install it as a Chrome app on your phone.
          </p>
          {installEvent ? (
            <Button
              variant="primary"
              onClick={() => {
                void installEvent.prompt().then(() => installEvent.userChoice).finally(() => setInstallEvent(null));
              }}
            >
              Install
            </Button>
          ) : (
            <p class="text-xs text-faint">Chrome offers installation automatically once the site is trusted.</p>
          )}
        </Card>
      </div>
    </Page>
  );
}
