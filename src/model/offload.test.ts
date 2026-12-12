import { describe, expect, it } from 'vitest';
import type { UciConfig, UciGet } from '../api/types';
import wrxFirewall from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.firewall.json';
import { offloadOps, readOffload } from './offload';
import { hardwareBypasses } from './offloadBypasses';

const fw = (): UciConfig => structuredClone((wrxFirewall as UciGet).values) as UciConfig;
const defaults = (cfg: UciConfig) => Object.values(cfg).find((s) => s['.type'] === 'defaults')!;

describe('offload', () => {
  it('reads each mode', () => {
    const cfg = fw();
    const d = defaults(cfg);
    delete d.flow_offloading;
    delete d.flow_offloading_hw;
    expect(readOffload(cfg)).toBe('off');
    d.flow_offloading_hw = '1';
    expect(readOffload(cfg)).toBe('off');
    d.flow_offloading = '1';
    expect(readOffload(cfg)).toBe('hardware');
    d.flow_offloading_hw = '0';
    expect(readOffload(cfg)).toBe('software');
  });

  it('sets and unsets options', () => {
    const cfg = fw();
    const d = defaults(cfg);
    delete d.flow_offloading;
    delete d.flow_offloading_hw;
    expect(offloadOps(cfg, 'off')).toEqual([]);
    expect(offloadOps(cfg, 'hardware')).toEqual([
      { op: 'set', config: 'firewall', section: d['.name'], values: { flow_offloading: '1', flow_offloading_hw: '1' } },
    ]);
    Object.assign(d, { flow_offloading: '1', flow_offloading_hw: '1' });
    expect(offloadOps(cfg, 'software')).toEqual([
      { op: 'unset', config: 'firewall', section: d['.name'], options: ['flow_offloading_hw'] },
    ]);
    expect(offloadOps(cfg, 'off')).toEqual([
      { op: 'unset', config: 'firewall', section: d['.name'], options: ['flow_offloading', 'flow_offloading_hw'] },
    ]);
  });

  it('lists what hardware offloading skips', () => {
    const sqm = { eth1: { '.anonymous': false, '.index': 0, '.name': 'eth1', '.type': 'queue', enabled: '1' } } as UciConfig;
    expect(hardwareBypasses(fw())).toEqual([]);
    expect(hardwareBypasses(fw(), sqm)).toEqual(['Smart Queues']);
    const cfg = fw();
    cfg.l = { '.anonymous': false, '.index': 90, '.name': 'l', '.type': 'netui_limit', mac: '00:11:22:33:44:55', download: '5' };
    expect(hardwareBypasses(cfg, sqm)).toEqual(['Smart Queues', 'speed limits']);
  });

  it('leaves pauses off the list: they block new connections either way', () => {
    const cfg = fw();
    cfg.p = { '.anonymous': false, '.index': 91, '.name': 'p', '.type': 'netui_person', name: 'Kid', mac: ['00:11:22:33:44:66'], paused: '1' };
    expect(hardwareBypasses(cfg)).toEqual([]);
  });
});
