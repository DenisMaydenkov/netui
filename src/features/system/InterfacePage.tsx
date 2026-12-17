import { useEffect, useState } from 'preact/hooks';
import { Card, Page, Segmented } from '../../components/ui';
import {
  getNetuiTheme,
  getTheme,
  onThemeChange,
  setTheme,
  themeFamily,
  type Theme,
  type ThemeFamily,
} from '../../lib/theme';

const FAMILIES: { value: ThemeFamily; label: string }[] = [
  { value: 'netui', label: 'Standard' },
  { value: 'dmworks', label: 'DMWorks' },
  { value: 'dmworks-pro', label: 'DMWorks Pro' },
];

/** Appearance settings: all client-side, nothing is applied to the router. */
export function InterfacePage() {
  const [theme, choose] = useState<Theme>(getTheme);
  useEffect(() => onThemeChange(() => choose(getTheme())), []);
  const family = themeFamily(theme);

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
            onChange={(next) => apply(next === 'netui' ? getNetuiTheme() : next)}
            options={FAMILIES}
          />
          {family === 'netui' && (
            <div class="mt-5">
              <p class="pb-2 text-[13px] font-medium">Mode</p>
              <Segmented
                label="Mode"
                value={theme}
                onChange={apply}
                options={[
                  { value: 'system', label: 'System' },
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                ]}
              />
            </div>
          )}
        </Card>
      </div>
    </Page>
  );
}
