import { describe, expect, it } from 'vitest';
import type { UciConfig, UciGet } from '../api/types';
import sqmJson from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.sqm.json';
import { normalizeSqm, SQM_WAN2, sqmDraft, sqmOps, sqmWan2Draft, sqmWan2Ops, validateSqm, validateSqmWan2 } from './sqm';

const recorded: UciGet = sqmJson;
const cfg = (): UciConfig => structuredClone(recorded.values);

describe('sqm', () => {
  it('reads the factory queue in Mbps', () => {
    const q = normalizeSqm(cfg(), 'wan');
    expect(q).toEqual({ section: 'eth1', enabled: false, interface: 'eth1', download: 85000, upload: 10000 });
    expect(sqmDraft(q)).toEqual({ enabled: false, down: '85', up: '10' });
  });

  it('enabling points the queue at the WAN device', () => {
    const c = cfg();
    const q = normalizeSqm(c, 'wan');
    expect(sqmOps({ enabled: true, down: '450', up: '42.5' }, q, c, 'wan')).toEqual([
      { op: 'set', config: 'sqm', section: 'eth1', values: { enabled: '1', interface: 'wan', download: '450000', upload: '42500' } },
    ]);
  });

  it('disabling only flips enabled', () => {
    const c = cfg();
    c.eth1!.enabled = '1';
    expect(sqmOps({ enabled: false, down: '85', up: '10' }, normalizeSqm(c), c, 'wan')).toEqual([
      { op: 'set', config: 'sqm', section: 'eth1', values: { enabled: '0' } },
    ]);
  });

  it('adds a queue when the config has none', () => {
    expect(sqmOps({ enabled: true, down: '100', up: '20' }, undefined, {}, 'pppoe-wan')).toEqual([
      {
        op: 'add',
        config: 'sqm',
        type: 'queue',
        name: 'wan',
        values: { enabled: '1', interface: 'pppoe-wan', qdisc: 'cake', script: 'piece_of_cake.qos', download: '100000', upload: '20000', linklayer: 'none' },
      },
    ]);
  });

  it('validates limits only when enabled', () => {
    expect(validateSqm({ enabled: false, down: '', up: '' })).toEqual({});
    expect(Object.keys(validateSqm({ enabled: true, down: '0', up: 'abc' }))).toEqual(['down', 'up']);
  });
});

describe('sqm WAN2', () => {
  it('adds its own queue on WAN2\'s device when both limits are set', () => {
    expect(sqmWan2Ops(true, { down2: '50', up2: '10' }, cfg(), 'wlan1')).toEqual([
      {
        op: 'add',
        config: 'sqm',
        type: 'queue',
        name: SQM_WAN2,
        values: { enabled: '1', interface: 'wlan1', qdisc: 'cake', script: 'piece_of_cake.qos', download: '50000', upload: '10000', linklayer: 'none' },
      },
    ]);
  });

  it('leaves WAN2 unshaped with empty limits or Smart Queues off', () => {
    expect(sqmWan2Ops(true, { down2: '', up2: '' }, cfg(), 'wlan1')).toEqual([]);
    const c = { ...cfg(), [SQM_WAN2]: { '.anonymous': false, '.index': 1, '.name': SQM_WAN2, '.type': 'queue', enabled: '1', interface: 'wlan1', download: '50000', upload: '10000' } } as UciConfig;
    expect(sqmWan2Ops(false, sqmWan2Draft(c), c, 'wlan1')).toEqual([{ op: 'set', config: 'sqm', section: SQM_WAN2, values: { enabled: '0' } }]);
  });

  it('is never taken for WAN1\'s queue', () => {
    const c = { [SQM_WAN2]: { '.anonymous': false, '.index': 0, '.name': SQM_WAN2, '.type': 'queue', interface: 'wlan1' } } as UciConfig;
    expect(normalizeSqm(c, 'eth1')).toBeUndefined();
  });

  it('validates its limits only when one is set', () => {
    expect(validateSqmWan2({ down2: '', up2: '' })).toEqual({});
    expect(Object.keys(validateSqmWan2({ down2: '50', up2: '' }))).toEqual(['up2']);
  });
});
