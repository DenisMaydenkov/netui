import { describe, expect, it } from 'vitest';
import acl from '../../openwrt/files/usr/share/rpcd/acl.d/netui.json';
import configPlugin from '../../openwrt/files/usr/share/rpcd/ucode/netui-config?raw';
import historyPlugin from '../../openwrt/files/usr/share/rpcd/ucode/netui-history?raw';
import { CONFIG_PACKAGES } from '../demo/configMask';
import { packageLabel } from '../model/history';

/** A `const NAME = ['a', 'b', ...];` list in a plugin's source. */
const pluginList = (src: string, name: string) =>
  [...(new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(src)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);

// The viewer group is written out in full (rpcd has no group inheritance):
// keep it equal to the admin group's reads, minus what viewers must not get.
describe('ACL', () => {
  it('gives viewers every read except the backup, the user list and secrets, and no writes', () => {
    const admin = structuredClone(acl.netui.read) as Record<string, unknown> & { ubus: Record<string, string[]>; uci?: string[] };
    delete admin['cgi-io'];
    delete admin.ubus['netui.users'];
    // No uci at all: configs hold passwords and keys (WireGuard, PPPoE, DDNS,
    // WiFi), and rpcd grants a package whole. Viewers read through
    // netui.config, which leaves those out; cloudflared (all token) not even that.
    delete admin.ubus.uci;
    delete admin.uci;
    expect(acl['netui-viewer'].read).toEqual(admin);
    expect('write' in acl['netui-viewer']).toBe(false);
  });

  it('has viewers read configs only through netui.config', () => {
    const viewer = acl['netui-viewer'].read as { ubus: Record<string, string[]>; uci?: string[] };
    expect(viewer.ubus.uci).toBeUndefined();
    expect(viewer.uci).toBeUndefined();
    expect(viewer.ubus['netui.config']).toEqual(['get']);
  });

  it('lets a session ask about its own access (role detection) and end itself (sign out)', () => {
    expect(acl.netui.read.ubus.session).toEqual(['access', 'destroy']);
  });

  it('keeps the package lists in step with the uci lists', () => {
    // netui.config serves every package viewers' pages read, except the all-secret cloudflared and uhttpd (admins only).
    const reads = acl.netui.read.uci.filter((p) => p !== 'cloudflared' && p !== 'uhttpd');
    expect(new Set(pluginList(configPlugin, 'CONFIGS'))).toEqual(new Set(reads));
    expect(new Set(CONFIG_PACKAGES)).toEqual(new Set(reads));
    // Change History records every package netui writes, under a name.
    const writes = acl.netui.write.uci;
    expect(new Set(pluginList(historyPlugin, 'MANAGED'))).toEqual(new Set(writes));
    for (const p of writes.filter((p) => p !== 'uhttpd')) expect(packageLabel(p), p).not.toBe(p);
  });
});
