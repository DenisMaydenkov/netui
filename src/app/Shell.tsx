import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Link, useLocation } from 'wouter-preact';
import { useInterfaces, useSystemBoard } from '../api/queries';
import { getSession } from '../api/ubus';
import { NETUI_VERSION, useNetuiUpdate } from '../api/update';
import { getNetuiTheme, getTheme, setTheme, themeFamily, type Theme, type ThemeFamily } from '../lib/theme';
import { setLocale, t, translateDom, useLocale, type Locale } from '../lib/i18n';
import { useWayOut } from '../model/wayOut';
import {
  IconAccessPoint,
  IconClients,
  IconDashboard,
  IconDownload,
  IconExternal,
  IconInsights,
  IconLog,
  IconLogout,
  IconPeople,
  IconSettings,
  IconTopology,
} from '../components/icons';
import { Dot, Segmented, cx } from '../components/ui';
import { Notifications } from './Notifications';
import { Search } from './Search';
import { InsecureBanner } from './InsecureBanner';

const THEME_FAMILIES: { value: ThemeFamily; label: string }[] = [
  { value: 'netui', label: 'Standard' },
  { value: 'dmworks', label: 'DMWorks' },
  { value: 'dmworks-pro', label: 'DMWorks Pro' },
];

const NAV = [
  { href: '/', label: t('Dashboard'), icon: IconDashboard, match: (p: string) => p === '/' },
  { href: '/topology', label: t('Topology'), icon: IconTopology, match: (p: string) => p.startsWith('/topology') },
  { href: '/devices', label: t('Devices'), icon: IconAccessPoint, match: (p: string) => p.startsWith('/devices') },
  { href: '/clients', label: t('Client Devices'), icon: IconClients, match: (p: string) => p.startsWith('/clients') },
  { href: '/people', label: t('People'), icon: IconPeople, match: (p: string) => p.startsWith('/people') },
  { href: '/insights', label: t('Insights'), icon: IconInsights, match: (p: string) => p.startsWith('/insights') },
  { href: '/logs', label: t('System Log'), icon: IconLog, match: (p: string) => p.startsWith('/logs') },
  { href: '/settings', label: t('Settings'), icon: IconSettings, match: (p: string) => p.startsWith('/settings') },
];

function RailLink({ href, label, active, children }: { href: string; label: string; active: boolean; children: ComponentChildren }) {
  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      class={cx(
        'group relative flex size-10 items-center justify-center rounded-lg transition-colors',
        // Active: a soft tint and a brand bar on the rail's edge (along the top on phones).
        active
          ? 'bg-accent-soft text-accent before:absolute before:-top-2 before:h-[3px] before:w-5 before:rounded-b before:bg-linear-to-r before:from-accent before:to-live md:before:top-2.5 md:before:-left-2 md:before:h-5 md:before:w-[3px] md:before:rounded-r md:before:rounded-bl-none md:before:bg-linear-to-b'
          : 'text-muted hover:bg-hover hover:text-fg',
      )}
    >
      {children}
      <span class="pointer-events-none absolute left-12 z-30 hidden rounded-md bg-fg px-2 py-1 text-xs whitespace-nowrap text-bg opacity-0 shadow-pop transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 md:block">
        {label}
      </span>
    </Link>
  );
}

function InternetStatus() {
  // The same answer as the Dashboard's headline (model/wayOut): a VPN
  // service that dropped with its kill switch on is "Offline" here too.
  const q = useInterfaces();
  const way = useWayOut();
  if (!q.data) return null;
  return (
    <span
      title={way.say}
      class="hidden h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-xs font-medium sm:inline-flex"
    >
      <Dot tone={way.tone} pulse={way.online} />
      {way.pill}
    </span>
  );
}

function UpdateHint() {
  const { available } = useNetuiUpdate();
  return available ? <span class="font-medium text-accent">{available.version} available</span> : null;
}

/** A newer netui is released: one pill in the header, to System > About. */
function UpdatePill() {
  const { available } = useNetuiUpdate();
  if (!available) return null;
  return (
    <Link
      href="/settings/system"
      title={`netui ${available.version} is available (this is ${NETUI_VERSION})`}
      class="inline-flex h-7 items-center gap-1.5 rounded-full bg-accent-soft px-2.5 text-xs font-medium text-accent hover:bg-accent hover:text-white"
    >
      <IconDownload size={14} />
      <span class="hidden sm:inline">netui {available.version} available</span>
      <span class="sm:hidden">Update</span>
    </Link>
  );
}

export function Shell({
  username,
  onLogout,
  banner,
  children,
}: {
  username: string;
  onLogout: () => void;
  banner?: ComponentChildren;
  children: ComponentChildren;
}) {
  const [path] = useLocation();
  const board = useSystemBoard();
  const readOnly = !!getSession()?.readOnly;
  const [theme, chooseTheme] = useState<Theme>(getTheme);
  const family = themeFamily(theme);
  const chooseFamily = (next: ThemeFamily) => {
    if (next === family) return;
    // Back to the standard theme restores its last System/Light/Dark choice.
    const value: Theme = next === 'netui' ? getNetuiTheme() : next;
    chooseTheme(value);
    setTheme(value);
  };
  const locale = useLocale();
  // The account menu is a <details>: on its own it stays open until its
  // avatar is clicked again. Close it on a click elsewhere and on Escape.
  const account = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = account.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  return (
    <div class="flex h-screen overflow-hidden">
      {/* A rail on the left; on phones a tab bar along the bottom. */}
      <nav
        aria-label="Main"
        class="fixed inset-x-0 bottom-0 z-30 flex h-14 shrink-0 items-center justify-around border-t border-line bg-rail px-1 md:static md:h-auto md:w-14 md:flex-col md:justify-start md:gap-1 md:border-t-0 md:border-r md:px-0 md:py-2.5"
      >
        <Link href="/" aria-label="netui home" class="mb-3 hidden md:block">
          <img src={`${import.meta.env.BASE_URL}logo-mark.webp`} alt="" width={44} height={21} class="mx-auto mt-1.5" />
        </Link>
        {NAV.map(({ href, label, icon: Icon, match }) => (
          <RailLink key={href} href={href} label={label} active={match(path)}>
            <Icon />
          </RailLink>
        ))}
        <div class="hidden flex-1 md:block" />
        <a
          href="/cgi-bin/luci/"
          target="_blank"
          rel="noopener"
          aria-label="Open LuCI"
          title="Open LuCI (advanced settings)"
          class="hidden size-10 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg md:flex"
        >
          <IconExternal />
        </a>
        <button
          type="button"
          onClick={onLogout}
          title={`Sign out ${username}`}
          class="hidden size-10 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg md:flex"
        >
          <IconLogout />
        </button>
      </nav>

      <div class="flex min-w-0 flex-1 flex-col">
        <header class="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-bg px-4 md:px-8">
          {board.data && (
            <span class="truncate">
              <span class="font-semibold">{board.data.hostname}</span>
              <span class="ml-2 hidden text-xs text-faint md:inline">
                {board.data.model} · OpenWrt {board.data.release.version} ·{' '}
                <Link href="/settings/system" class="hover:text-fg" title="About netui and updates">
                  netui {NETUI_VERSION}
                </Link>
              </span>
            </span>
          )}
          <div class="flex-1" />
          <Search />
          <UpdatePill />
          <InternetStatus />
          <Notifications />
          <details
            class="relative"
            ref={account}
            // Choosing anything in the menu closes it (the theme too: the page changing is the feedback).
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('a, button') && !(e.target as HTMLElement).closest('summary')) e.currentTarget.open = false;
            }}
          >
            <summary
              class="flex size-7 cursor-pointer list-none items-center justify-center rounded-full bg-linear-to-br from-accent to-live text-xs font-semibold text-white uppercase [&::-webkit-details-marker]:hidden"
              title={`Signed in as ${username}${readOnly ? ' (read-only)' : ''}`}
              aria-label="Account"
            >
              {username.slice(0, 1)}
            </summary>
            <div class="absolute right-0 z-40 mt-2 w-60 rounded-lg border border-line bg-surface p-1 shadow-pop">
              <div class="px-3 py-2 text-xs text-muted">
                Signed in as <span class="font-medium text-fg">{username}</span>
                {readOnly && ' (read-only)'}
              </div>
              <Link href="/settings/system" class="flex h-8 items-center justify-between rounded-md px-3 text-xs text-muted hover:bg-hover">
                netui {NETUI_VERSION}
                <UpdateHint />
              </Link>
              <div class="px-3 pt-1 pb-2">
                <div class="px-0.5 pb-1 text-[11px] font-medium text-muted">Theme</div>
                <div role="radiogroup" aria-label="Theme" class="flex flex-col gap-0.5">
                  {THEME_FAMILIES.map((o) => {
                    const active = family === o.value;
                    return (
                      <button
                        key={o.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => chooseFamily(o.value)}
                        class={cx(
                          'flex h-8 items-center justify-between rounded-md px-3 text-xs transition-colors',
                          active ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-hover hover:text-fg',
                        )}
                      >
                        {o.label}
                        {active && <span class="size-1.5 rounded-full bg-accent" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
                {family === 'netui' && (
                  <div class="pt-2">
                    <Segmented
                      label="Mode"
                      value={theme}
                      onChange={(t) => {
                        chooseTheme(t);
                        setTheme(t);
                      }}
                      options={[
                        { value: 'system', label: 'System' },
                        { value: 'light', label: 'Light' },
                        { value: 'dark', label: 'Dark' },
                      ]}
                    />
                  </div>
                )}
              </div>
              <div class="px-3 pt-1 pb-2">
                <Segmented
                  label="Language"
                  value={locale}
                  onChange={(next) => {
                    setLocale(next as Locale);
                    if (next !== 'en') translateDom();
                  }}
                  options={[
                    { value: 'en', label: 'English' },
                    { value: 'ru', label: 'Русский' },
                  ]}
                />
              </div>
              <a href="/cgi-bin/luci/" target="_blank" rel="noopener" class="flex h-8 items-center gap-2 rounded-md px-3 hover:bg-hover">
                <IconExternal size={14} /> Open LuCI
              </a>
              <button type="button" onClick={onLogout} class="flex h-8 w-full items-center gap-2 rounded-md px-3 text-left hover:bg-hover">
                <IconLogout size={14} /> Sign Out
              </button>
            </div>
          </details>
        </header>
        {readOnly && (
          <div role="status" class="border-b border-line bg-warn-soft px-5 py-1.5 text-xs">
            Read-only access: you can look at everything, but changes are left to an admin.
          </div>
        )}
        <InsecureBanner />
        {banner}
        <main class="min-h-0 flex-1 overflow-y-auto pb-14 md:pb-0">{children}</main>
      </div>
    </div>
  );
}
