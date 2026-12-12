import { describe, expect, it } from 'vitest';
import { zoneLabel } from './PolicyTab';
import type { Zone } from '../../model/policy';

const zone = (name: string, internet = false, section = name): Zone => ({ name, section, networks: [name], internet });

describe('zoneLabel', () => {
  const lan = zone('lan');
  const wan = zone('wan', true);
  const vpn = zone('vpnclient', true, 'netui_vpnclient_zone');
  const tailscale = zone('tailscale');

  it('calls the VPN client zone VPN Service, not a second Internet', () => {
    const zones = [lan, wan, vpn, tailscale];
    expect(zones.map((z) => zoneLabel(z, zones))).toEqual(['LAN', 'Internet', 'VPN Service', 'Tailscale']);
    expect(zoneLabel('vpnclient', zones)).toBe('VPN Service');
  });

  it('names an extra uplink zone after its network', () => {
    const zones = [lan, wan, zone('isp2', true)];
    expect(zones.map((z) => zoneLabel(z, zones))).toEqual(['LAN', 'Internet', 'Internet (isp2)']);
    // A lone uplink zone is just Internet, whatever it is called.
    const only = zone('isp2', true);
    expect(zoneLabel(only, [lan, only])).toBe('Internet');
  });
});
