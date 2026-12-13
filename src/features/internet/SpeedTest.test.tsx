import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/preact';
import { resetRouter, router } from '../../../test/fakeRouter';
import { seedSpeedTest } from '../../../test/fakeReads/speedtest';
import { renderApp } from '../../../test/renderApp';
import type { SpeedTestStatus } from '../../api/types';
import done from '../../../test/fixtures/ubus/bench-v2/netui.speedtest.status.done.json';
import running from '../../../test/fixtures/ubus/bench-v2/netui.speedtest.status.running.json';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

beforeEach(() => {
  resetRouter();
});

async function card() {
  renderApp('#/settings/internet');
  return (await screen.findByRole('heading', { name: /^Speed Test/ })).closest('section') as HTMLElement;
}

describe('speed test', () => {
  it('runs a test on the router and shows the result', async () => {
    const c = await card();
    expect(within(c).getByText(/No speed test yet/)).toBeTruthy();
    fireEvent.click(within(c).getByRole('button', { name: 'Run Speed Test' }));
    expect(await within(c).findByText(/takes about 40 seconds/)).toBeTruthy();
    expect(await within(c).findByText('913 Mbps', {}, { timeout: 8_000 })).toBeTruthy();
    expect(within(c).getByText('40 Mbps')).toBeTruthy();
    expect(within(c).getByText('15 ms')).toBeTruthy();
    expect(within(c).getByText(/Example City \(LibreSpeed\)/)).toBeTruthy();
    expect(within(c).getByText('A')).toBeTruthy();
    expect(within(c).getByText('+26 ms down · +2 ms up')).toBeTruthy();
    expect(within(c).queryByText(/Smart Queues fixes/)).toBeNull();
    expect(router.calls.filter((x) => x.object === 'netui.speedtest' && x.method === 'start')).toHaveLength(1);
  }, 12_000);

  it('shows live speeds and the phase only while a test runs', async () => {
    seedSpeedTest(router, { ...(running as SpeedTestStatus), phase: 'download' });
    const c = await card();
    expect(await within(c).findByText('Measuring download…')).toBeTruthy();
    expect(within(c).getByText('Download now')).toBeTruthy();
    expect(within(c).getByText('Upload now')).toBeTruthy();
    seedSpeedTest(router, done as SpeedTestStatus);
    const c2 = await card();
    await within(c2).findByText('913 Mbps');
    expect(within(c2).queryByText('Download now')).toBeNull();
  });

  it('lists earlier results and shows the last one on the dashboard', async () => {
    const r = (done as SpeedTestStatus).history[0]!;
    seedSpeedTest(router, { ...(done as SpeedTestStatus), history: [r, { ...r, at: r.at - 86400, download: 500e6 }] });
    const c = await card();
    expect(within(await within(c).findByRole('table', { name: 'Speed test history' })).getByText('500 Mbps')).toBeTruthy();
  });

  it('suggests Smart Queues when ping rises a lot under load', async () => {
    const r = (done as SpeedTestStatus).history[0]!;
    seedSpeedTest(router, { ...(done as SpeedTestStatus), history: [{ ...r, latency: { idle: 15, download: 300, upload: 20 } }, { ...r, at: r.at - 86400, latency: undefined }] });
    const c = await card();
    // In the summary and in the history's latest row.
    expect((await within(c).findAllByText('D')).length).toBe(2);
    expect(within(c).getByText(/Smart Queues fixes most of this/)).toBeTruthy();
    // An older run without latency has no grade.
    expect(within(within(c).getByRole('table', { name: 'Speed test history' })).getByText('–')).toBeTruthy();
  });

  it('suggests lower limits when Smart Queues is on, and Software first under hardware offloading', async () => {
    const r = (done as SpeedTestStatus).history[0]!;
    const bloatedRun = { ...(done as SpeedTestStatus), history: [{ ...r, latency: { idle: 15, download: 300, upload: 20 } }] };
    router.configs.sqm = { eth1: { '.anonymous': false, '.index': 0, '.name': 'eth1', '.type': 'queue', enabled: '1', interface: 'eth1' } };
    seedSpeedTest(router, bloatedRun);
    let c = await card();
    expect(await within(c).findByText(/Smart Queues is on: lower its download and upload limits/)).toBeTruthy();
    cleanup();

    const d = Object.values(router.configs.firewall!).find((x) => x['.type'] === 'defaults')!;
    Object.assign(d, { flow_offloading: '1', flow_offloading_hw: '1' });
    c = await card();
    expect(await within(c).findByText(/hardware offloading skips it: set Acceleration to Software first/)).toBeTruthy();
  });

  it('fails a run whose ping went unanswered under load', async () => {
    const r = (done as SpeedTestStatus).history[0]!;
    seedSpeedTest(router, { ...(done as SpeedTestStatus), history: [{ ...r, latency: { idle: 15, download: 18, upload: null } }] });
    const c = await card();
    expect(await within(c).findByText('F')).toBeTruthy();
    expect(within(c).getByText('+3 ms down · ping lost up')).toBeTruthy();
    expect(within(c).getByText(/Ping went unanswered while the line was busy/)).toBeTruthy();
  });

  it('says what to install when no speed test tool is there', async () => {
    seedSpeedTest(router, { available: false, tool: null, running: false, started: null, error: null, history: [] });
    const c = await card();
    expect(c.textContent).toMatch(/Test the internet speed from the router/);
    expect(within(c).getByRole('heading').textContent).toMatch(/Not installed/);
    expect(within(c).getByRole('button', { name: 'Install' })).toBeTruthy();
  });

  it('shows why the last run failed', async () => {
    seedSpeedTest(router, { ...(done as SpeedTestStatus), error: 'The speed test did not finish within 2 minutes.' });
    const c = await card();
    expect((await within(c).findByRole('alert')).textContent).toMatch(/did not finish within 2 minutes/);
  });
});

describe('dashboard', () => {
  it('shows the last speed test under the internet chart', async () => {
    seedSpeedTest(router, done as SpeedTestStatus);
    renderApp('#/');
    expect((await screen.findByText(/^Speed test /)).textContent).toMatch(/913 Mbps down, 40 Mbps up, 15 ms/);
  });
});
