// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { installStudioTelemetry, emitStudioTelemetry } from '../src/studio/ui-telemetry.js';
import { createStudioTelemetryController } from '../src/studio/telemetry-controller.js';
import { deferred, json, settle, telemetryHost } from './telemetry-fixture.js';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const stop of cleanups.splice(0)) stop(); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); history.replaceState(null, '', '/'); });
async function start(root: HTMLElement | Document = document) {
  const controller = createStudioTelemetryController('/api'), stop = installStudioTelemetry(controller, root);
  cleanups.push(() => { stop(); controller.dispose(); });
  await controller.refresh();
  return { controller, stop };
}
const element = (selector: string) => { const node = document.querySelector(selector); if (!(node instanceof HTMLElement)) throw Error(selector); return node; };

it('waits for settings before collecting and preserves the two-argument installer', async () => {
  const host = telemetryHost(), pending = deferred<Response>(); host.read = () => pending.promise;
  document.body.innerHTML = '<button data-telemetry-id="play">Play</button>';
  const stop = installStudioTelemetry('/api', document.body); cleanups.push(stop);
  element('button').click(); emitStudioTelemetry(document, 'preview.ready'); expect(host.events).toHaveLength(0);
  pending.resolve(json(host.policy)); await settle(); element('button').click();
  expect(host.events).toHaveLength(1); expect(host.events[0].value.policyEpoch).toBe('0');
});

it('records fixed click IDs and key codes without editor text or authored values', async () => {
  const host = telemetryHost();
  document.body.innerHTML = '<main data-telemetry-region="timeline"><button data-telemetry-id="timeline.play">PRIVATE</button><input data-telemetry-id="project.title" value="PRIVATE"><div role="textbox" contenteditable="true"><span>PRIVATE</span></div><div class="cm-editor"><i tabindex="0">PRIVATE</i></div></main>';
  await start(); element('button').click(); element('input').click();
  element('button').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'Space', key: ' ', ctrlKey: true }));
  for (const selector of ['input', 'span', 'i']) element(selector).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyA', key: 'a', ctrlKey: true }));
  expect(host.events.map(event => event.value)).toMatchObject([
    { event_name: 'ui.click', target_id: 'timeline.play', region_id: 'timeline', button: 'left' },
    { event_name: 'ui.click', target_id: 'project.title', region_id: 'timeline', button: 'left' },
    { event_name: 'ui.keydown', key: 'Space', modifiers: ['Ctrl'], repeat: false },
  ]);
  expect(JSON.stringify(host.events)).not.toContain('PRIVATE');
});

it('handles middle/right clicks, SVG targets, slider parent IDs and root-scoped portals', async () => {
  const host = telemetryHost();
  document.body.innerHTML = '<aside><button data-telemetry-id="chat.send">Send</button></aside><section data-telemetry-region="canvas"><svg><rect data-telemetry-id="timeline.graph.key" data-graph-key="PRIVATE"/></svg><span data-telemetry-id="preview.zoom"><span role="slider"></span></span><div data-studio-portal><button data-telemetry-id="studio.close">Close</button></div></section>';
  await start(element('section'));
  element('aside button').click(); element('[role=slider]').click(); element('section button').click();
  const rect = document.querySelector('rect');
  rect?.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
  rect?.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 2 }));
  rect?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
  expect(host.events.map(event => event.value.target_id)).toEqual(['preview.zoom', 'studio.close', 'timeline.graph.key', 'timeline.graph.key']);
  expect(host.events.map(event => event.value.button)).toEqual(['left', 'left', 'middle', 'right']);
  expect(JSON.stringify(host.events)).not.toContain('PRIVATE');
});

it('records a shortcut once without held-key repeats or lone modifier presses', async () => {
  const host = telemetryHost();
  document.body.innerHTML = '<main data-telemetry-region="canvas"><div tabindex="0"></div></main>';
  await start();
  const canvas = element('div');
  for (const init of [
    { code: 'ControlLeft', key: 'Control', ctrlKey: true },
    { code: 'ControlLeft', key: 'Control', ctrlKey: true, repeat: true },
    { code: 'KeyZ', key: 'z', ctrlKey: true },
    { code: 'ShiftRight', key: 'Shift', shiftKey: true },
    { code: 'MetaLeft', key: 'Meta', metaKey: true },
    { code: 'AltLeft', key: 'Alt', altKey: true },
    { code: 'ArrowRight', key: 'ArrowRight' },
    { code: 'ArrowRight', key: 'ArrowRight', repeat: true },
  ]) canvas.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
  expect(host.events.map(event => event.value)).toMatchObject([
    { event_name: 'ui.keydown', target_id: null, region_id: 'canvas', key: 'KeyZ', modifiers: ['Ctrl'], repeat: false },
    { event_name: 'ui.keydown', target_id: null, region_id: 'canvas', key: 'ArrowRight', modifiers: [], repeat: false },
  ]);
});

it('retries transient failures with original identities, times and epoch, and filters workflow fields', async () => {
  vi.useFakeTimers(); const host = telemetryHost(); host.deliver = async () => { throw Error('offline'); };
  const { stop } = await start(); const id = crypto.randomUUID();
  emitStudioTelemetry(document, 'export.delivery_saved', { operation_id: id, message: 'PRIVATE', path: '/PRIVATE' });
  emitStudioTelemetry(document, 'arbitrary.event', { message: 'PRIVATE' });
  await settle(); expect(host.events).toHaveLength(1); const original = host.events[0].value;
  expect(original).toMatchObject({ event_name: 'export.delivery_saved', operation_id: id, policyEpoch: '0' });
  expect(original.event_id).toMatch(/^[0-9a-f-]{36}$/); expect(original.client_id).toMatch(/^[0-9a-f-]{36}$/);
  host.deliver = async () => json({ ok: true, policy: host.policy });
  await vi.advanceTimersByTimeAsync(5000); stop();
  expect(host.events).toHaveLength(2); expect(host.events[1].value).toEqual(original); expect(JSON.stringify(host.events)).not.toContain('PRIVATE');
});

it.each(['reject', 'resolve'])('pauses immediately on disable, clears pending and ignores a late %s after re-enable', async completion => {
  vi.useFakeTimers(); const host = telemetryHost(), late = deferred<Response>(), write = deferred<Response>();
  host.deliver = async () => { throw Error('offline'); }; const { controller } = await start();
  document.body.click(); await settle(); host.deliver = () => late.promise;
  document.body.click(); const signal = host.events[1].signal;
  host.write = () => write.promise; const disabling = controller.setEnabled(false);
  expect(signal?.aborted).toBe(true); document.body.click(); expect(host.events).toHaveLength(2);
  host.policy = { ...host.policy, enabled: false, epoch: '1' }; write.resolve(json(host.policy)); await disabling;
  host.write = async enabled => { host.policy = { ...host.policy, enabled, epoch: '2' }; return json(host.policy); };
  await controller.setEnabled(true);
  if (completion === 'reject') late.reject(Error('late failure')); else late.resolve(json({ ok: true, policy: { ...host.policy, enabled: false, epoch: '1' } }));
  await settle();
  host.deliver = async () => json({ ok: true, policy: host.policy });
  await vi.advanceTimersByTimeAsync(10000); expect(host.events).toHaveLength(2);
  document.body.click(); expect(host.events[2].value.policyEpoch).toBe('2');
});

it('destroys retries when a polled CLI disable/enable changes the epoch', async () => {
  vi.useFakeTimers(); const host = telemetryHost(); host.deliver = async () => { throw Error('offline'); };
  await start(); document.body.click(); await settle(); host.policy = { ...host.policy, epoch: '2' };
  await vi.advanceTimersByTimeAsync(6000); expect(host.events).toHaveLength(1);
  document.body.click(); expect(host.events[1].value.policyEpoch).toBe('2');
});

it('accepts permanent stale/disabled drops without retrying', async () => {
  vi.useFakeTimers(); const host = telemetryHost();
  host.deliver = async () => { host.policy = { ...host.policy, enabled: false, epoch: '1' }; return json({ ok: true, policy: host.policy }); };
  const { controller } = await start(); document.body.click(); await settle();
  expect(controller.getSnapshot()).toMatchObject({ kind: 'ready', settings: { enabled: false } });
  await vi.advanceTimersByTimeAsync(10000); document.body.click(); expect(host.events).toHaveLength(1);
});

it('does not flush pending events on dispose or resurrect late callbacks', async () => {
  vi.useFakeTimers(); const host = telemetryHost(), late = deferred<Response>(); host.deliver = () => late.promise;
  const { controller, stop } = await start(); document.body.click(); stop(); controller.dispose();
  expect(host.events[0].signal?.aborted).toBe(true); late.reject(Error('late')); await settle();
  await vi.advanceTimersByTimeAsync(10000); document.body.click(); expect(host.events).toHaveLength(1);
});

it('clears pending failures without flushing on dispose', async () => {
  vi.useFakeTimers(); const host = telemetryHost(); host.deliver = async () => { throw Error('offline'); };
  const { stop } = await start(); document.body.click(); await settle(); stop();
  await vi.advanceTimersByTimeAsync(10000); expect(host.events).toHaveLength(1);
});

it('synchronizes before collecting after focus or pagehide', async () => {
  const host = telemetryHost(); const { controller } = await start();
  document.body.click(); window.dispatchEvent(new Event('pagehide')); document.body.click(); expect(host.events).toHaveLength(1);
  host.policy = { ...host.policy, epoch: '2' }; const read = deferred<Response>(); host.read = () => read.promise;
  window.dispatchEvent(new Event('focus')); document.body.click(); expect(host.events).toHaveLength(1);
  read.resolve(json(host.policy)); await controller.refresh(); document.body.click(); expect(host.events[1].value.policyEpoch).toBe('2');
});

it('fails closed when a delivery returns an unknown policy', async () => {
  const host = telemetryHost(); host.deliver = async () => json({ ok: true, policy: { enabled: true, epoch: 'unknown' } });
  const { controller } = await start(); document.body.click(); await settle(); document.body.click();
  expect(controller.getSnapshot().kind).toBe('unavailable'); expect(host.events).toHaveLength(1);
});

it('keeps unconfigured installations inactive even when the persistent preference is enabled', async () => {
  vi.useFakeTimers(); const host = telemetryHost(); host.policy.configured = false; await start();
  document.body.click(); emitStudioTelemetry(document, 'preview.ready'); await vi.advanceTimersByTimeAsync(10000);
  expect(host.events).toHaveLength(0); expect(host.notices).toHaveLength(0);
});

it('fails closed instead of retrying an unreadable successful response', async () => {
  vi.useFakeTimers(); const host = telemetryHost(); host.deliver = async () => new Response('invalid JSON');
  const { controller } = await start(); document.body.click(); await settle();
  expect(controller.getSnapshot().kind).toBe('unavailable');
  await vi.advanceTimersByTimeAsync(5000); expect(host.events).toHaveLength(1);
});

it('preserves the UUID fallback and leaves internal capture tabs entirely inactive', async () => {
  const host = telemetryHost(), getRandomValues = crypto.getRandomValues.bind(crypto); vi.stubGlobal('crypto', { getRandomValues });
  const { stop, controller } = await start(); document.body.click(); stop(); controller.dispose();
  expect(host.events[0].value.event_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  history.replaceState(null, '', '/?telemetry=preview'); host.fetch.mockClear();
  const interval = vi.spyOn(globalThis, 'setInterval'), capture = createStudioTelemetryController('/api'), listener = vi.fn();
  capture.subscribe(listener); const stopCapture = installStudioTelemetry('/api');
  await capture.refresh(); await capture.setEnabled(false); await capture.markNoticePresented(1);
  document.body.click(); emitStudioTelemetry(document, 'preview.ready'); window.dispatchEvent(new Event('focus')); stopCapture(); capture.dispose();
  expect(interval).not.toHaveBeenCalled(); expect(host.fetch).not.toHaveBeenCalled(); expect(listener).not.toHaveBeenCalled();
});
