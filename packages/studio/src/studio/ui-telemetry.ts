import { createStudioTelemetryController, isTelemetryPreview, type StudioTelemetryController, type TelemetryEpoch } from './telemetry-controller.js';

const idPattern = /^[a-z0-9._-]{1,128}$/;
const editingSelector = 'input,textarea,[contenteditable],[role="textbox"],.cm-editor,.monaco-editor';
const workflowEvents = new Set(['preview.ready','preview.runtime_failed','preview.recovery_started','preview.recovery_completed','preview.recovery_failed','studio.connection_lost','studio.reconnected','studio.reopen_started','studio.reopen_completed','studio.reopen_failed','export.delivery_saved','export.delivery_failed','export.download_requested','pro.result_opened','marker.attachment_prepared','marker.attachment_failed','marker.capture_completed','marker.capture_failed']);
const eventType = 'mh-studio-telemetry';
// A shortcut is recorded once with its modifiers; held keys and lone modifiers add no information.
const modifierCode = /^(Control|Shift|Alt|Meta|OS)(Left|Right)$/;

/** Telemetry must also work in ordinary HTTP embeds and never block product work. */
export function telemetryId(): string | undefined {
  try {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  } catch { return undefined; }
}

/** Local products install the collector; embedded scenes have no implicit collector. */
export function emitStudioTelemetry(target: EventTarget | null, event_name: string, fields: Record<string, unknown> = {}) {
  try { target?.dispatchEvent(new CustomEvent(eventType, { bubbles: true, detail: { ...fields, event_name } })); } catch { /* Observers never change the operation. */ }
}

export function installStudioTelemetry(api: string | StudioTelemetryController, root: HTMLElement | Document = document): () => void {
  if (isTelemetryPreview()) return () => {};
  const controller = typeof api === 'string' ? createStudioTelemetryController(api) : api;
  let lifecycle: { epoch: TelemetryEpoch; stop(): void } | undefined;
  const update = () => {
    const state = controller.getSnapshot();
    const next = state.kind === 'ready' && state.settings.enabled && state.settings.configured ? state.settings : null;
    if (next && lifecycle?.epoch === next.epoch) return;
    lifecycle?.stop(); lifecycle = undefined;
    if (next) lifecycle = { epoch: next.epoch, stop: collectStudioTelemetry(controller, root, next.epoch) };
  };
  const unsubscribe = controller.subscribe(update);
  update();
  return () => { unsubscribe(); lifecycle?.stop(); lifecycle = undefined; if (typeof api === 'string') controller.dispose(); };
}

function collectStudioTelemetry(controller: StudioTelemetryController, root: HTMLElement | Document, epoch: TelemetryEpoch): () => void {
  const configuredClient = document.querySelector<HTMLMetaElement>('meta[name="mh-client"]')?.content;
  const client_id = configuredClient && /^[0-9a-f-]{36}$/i.test(configuredClient) ? configuredClient : telemetryId();
  const pending: Record<string, unknown>[] = [];
  const requests = new Set<AbortController>();
  let stopped = false;
  const active = () => {
    const state = controller.getSnapshot();
    return !stopped && state.kind === 'ready' && state.settings.enabled && state.settings.configured && state.settings.epoch === epoch;
  };
  const deliver = async (event: Record<string, unknown>) => {
    if (!active()) return;
    const cancellation = new AbortController(); requests.add(cancellation);
    const timeout = setTimeout(() => cancellation.abort(), 5000);
    try {
      const response = await fetch(`${controller.api}/telemetry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event), signal: cancellation.signal });
      if (!active()) return;
      if (response.ok) {
        let value: unknown;
        try { value = await response.json(); }
        catch { if (active()) controller.acceptPolicy(undefined); return; }
        if (active()) controller.acceptPolicy(typeof value === 'object' && value !== null && 'ok' in value && value.ok === true && 'policy' in value ? value.policy : undefined);
        return;
      }
      if (response.status < 500 && response.status !== 408 && response.status !== 429) return;
    } catch { /* Only the current collection lifecycle may retain a transient failure. */ }
    finally { clearTimeout(timeout); requests.delete(cancellation); }
    if (active()) { pending.push(event); if (pending.length > 100) pending.shift(); }
  };
  const flush = () => { for (const event of pending.splice(0)) void deliver(event); };
  const send = (event: Record<string, unknown>) => {
    void deliver({ ...event, client_id, event_id: telemetryId(), occurred_at: new Date().toISOString(), policyEpoch: epoch });
  };
  const ids = (target: EventTarget | null) => {
    const element = target instanceof Element ? target : null;
    const control = element?.closest('[data-telemetry-id]');
    const raw = control?.getAttribute('data-telemetry-id');
    const region = element?.closest('[data-telemetry-region]')?.getAttribute('data-telemetry-region') ?? 'studio';
    return { target_id: raw && idPattern.test(raw) ? raw : null, region_id: idPattern.test(region) ? region : 'studio' };
  };
  const click = (event: Event) => {
    if (!(event instanceof MouseEvent)) return;
    if (event.type === 'click' && event.button !== 0 || event.type === 'auxclick' && event.button !== 1) return;
    send({ event_name: 'ui.click', ...ids(event.target), button: event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left' });
  };
  const keydown = (event: Event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.isComposing || event.key === 'Process' || event.repeat || modifierCode.test(event.code)) return;
    if (event.composedPath().some(item => item instanceof Element && (item.matches(editingSelector) || item.closest(editingSelector)))) return;
    send({ event_name: 'ui.keydown', ...ids(event.target), key: /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(event.code) ? event.code : 'unknown', modifiers: [event.ctrlKey && 'Ctrl', event.metaKey && 'Meta', event.shiftKey && 'Shift', event.altKey && 'Alt'].filter(Boolean), repeat: false });
  };
  const workflow = (event: Event) => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
    if (typeof detail !== 'object' || detail === null || !('event_name' in detail) || typeof detail.event_name !== 'string' || !workflowEvents.has(detail.event_name)) return;
    const fields: Record<string, unknown> = { event_name: detail.event_name };
    for (const [key, value] of Object.entries(detail)) if (['operation_id','duration_ms','error_code','error_stage','item_count'].includes(key)) fields[key] = value;
    send(fields);
  };
  const timer = setInterval(flush, 5000);
  root.addEventListener(eventType, workflow);
  root.addEventListener('click', click, true);
  root.addEventListener('auxclick', click, true);
  root.addEventListener('contextmenu', click, true);
  root.addEventListener('keydown', keydown, true);
  return () => {
    stopped = true; pending.length = 0; clearInterval(timer);
    for (const cancellation of requests) cancellation.abort();
    requests.clear(); root.removeEventListener(eventType, workflow);
    root.removeEventListener('click', click, true); root.removeEventListener('auxclick', click, true);
    root.removeEventListener('contextmenu', click, true); root.removeEventListener('keydown', keydown, true);
  };
}
