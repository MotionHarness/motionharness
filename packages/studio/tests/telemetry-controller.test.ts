// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createStudioTelemetryController, parseTelemetrySettings, type StudioTelemetryController } from '../src/studio/telemetry-controller.js';
import { deferred, enabledPolicy, json, telemetryHost } from './telemetry-fixture.js';

const controllers: StudioTelemetryController[] = [];
const create = () => { const controller = createStudioTelemetryController('/api'); controllers.push(controller); return controller; };
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); history.replaceState(null, '', '/'); });

it('ignores a status response started before a newly committed disable', async () => {
  const host = telemetryHost(), stale = deferred<Response>(), controller = create(); await controller.refresh();
  host.read = () => stale.promise; const reading = controller.refresh(); await controller.setEnabled(false);
  stale.resolve(json(enabledPolicy())); await reading;
  expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: false, epoch: '1' } });
});

it('compares u64 epochs without losing precision and never regresses the Studio notice', async () => {
  const host = telemetryHost({ ...enabledPolicy(), epoch: '9007199254740992' }), controller = create(); await controller.refresh();
  controller.acceptPolicy({ ...host.policy, enabled: false, epoch: '9007199254740993', notice: { state: 'presented', version: 3 } });
  host.policy = { ...enabledPolicy(), epoch: '9007199254740992', notice: { state: 'pending', version: 1 } }; await controller.refresh();
  expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: false, epoch: '9007199254740993', notice: { state: 'presented', version: 3 } } });
});

it('keeps failed setting changes unconfirmed and supports retry without restoring a cached enabled state', async () => {
  const host = telemetryHost(), write = deferred<Response>(), controller = create(); await controller.refresh();
  host.write = () => write.promise; const disabling = controller.setEnabled(false);
  expect(controller.getSnapshot()).toMatchObject({ kind: 'updating', enabled: false, settings: { enabled: true } });
  write.resolve(json({}, 500)); await expect(disabling).rejects.toThrow(); expect(controller.getSnapshot().kind).toBe('unavailable');
  host.write = async enabled => { host.policy = { ...host.policy, enabled, epoch: '1' }; return json(host.policy); };
  await controller.setEnabled(false); expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: false } });
});

it.each(['00', '-1', '1.0', '18446744073709551616', 'unknown', 1, null])('rejects an invalid epoch %s', epoch => {
  expect(() => parseTelemetrySettings({ ...enabledPolicy(), epoch })).toThrow();
});

it('fails closed for unreadable settings and recovers on a later small-endpoint poll', async () => {
  vi.useFakeTimers(); const host = telemetryHost(); host.read = async () => json({ enabled: true });
  const controller = create(); await controller.refresh(); expect(controller.getSnapshot().kind).toBe('unavailable');
  host.read = async () => json(host.policy); await vi.advanceTimersByTimeAsync(2000);
  expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: true } });
  expect(host.fetch.mock.calls.every(([url]) => url.endsWith('/telemetry/settings'))).toBe(true);
});

it('syncs CLI and other-tab changes on focus, visibility and online without project polling', async () => {
  const host = telemetryHost(), controller = create(); await controller.refresh();
  for (const event of ['focus', 'online', 'visibilitychange']) {
    host.policy = { ...host.policy, enabled: !host.policy.enabled, epoch: String(BigInt(host.policy.epoch) + 1n) };
    (event === 'visibilitychange' ? document : window).dispatchEvent(new Event(event)); await controller.refresh();
    expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: host.policy.enabled, epoch: host.policy.epoch } });
  }
});

it('sends only the notice version and cannot overwrite a newer user choice with a late notice response', async () => {
  const host = telemetryHost({ ...enabledPolicy(), notice: { state: 'pending', version: 1 } }), controller = create(); await controller.refresh();
  const late = deferred<Response>(), fetcher = host.fetch;
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) => url.endsWith('/notice') ? late.promise : fetcher(url, options));
  const marking = controller.markNoticePresented(1); await controller.setEnabled(false);
  late.resolve(json({ ...enabledPolicy(), notice: { state: 'presented', version: 1 } })); await marking;
  expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: false, epoch: '1' } });
  vi.stubGlobal('fetch', fetcher); await controller.markNoticePresented(1); expect(host.notices).toEqual([{ version: 1 }]);
});

it('does not get stuck when a page is hidden and focused during a settings change', async () => {
  const host = telemetryHost(), write = deferred<Response>(), controller = create(); await controller.refresh(); host.write = () => write.promise;
  const disabling = controller.setEnabled(false); window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('focus'));
  host.policy = { ...host.policy, enabled: false, epoch: '1' }; write.resolve(json(host.policy)); await disabling;
  expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: false, epoch: '1' } });
});

it('aborts settings requests on disposal and ignores their late results', async () => {
  const host = telemetryHost(), late = deferred<Response>(); host.read = () => late.promise;
  const controller = create(), read = controller.refresh(), listener = vi.fn(); controller.subscribe(listener); controller.dispose(); listener.mockClear();
  expect(host.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  late.resolve(json(host.policy)); await read; expect(listener).not.toHaveBeenCalled(); expect(controller.getSnapshot().kind).toBe('disposed');
});
