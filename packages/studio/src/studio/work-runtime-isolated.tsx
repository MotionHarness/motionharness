import { randomUuid } from '@motionharness/core/browser-crypto';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { CompositionSchema } from '@motionharness/sdk';
import { compositionInstanceOwners, type CompositionDocument } from '@motionharness/core/composition';
import type { CompositionAudio } from '@motionharness/core/composition-audio';
import type { BoundControlRequest } from '@motionharness/core/composition-editor';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
import type { BakedSamples } from '@motionharness/core/composition-bake';
import { Button } from '@motionharness/ui/button';
import { useStudioI18n } from '../lib/i18n.js';
import { useStudioTheme } from '../lib/theme.js';
import {
  envelope, identityParams, integer, matchesIdentity, message, ProtocolError, readAudioChunk, readControlTarget, readHits, readMirror,
  readOperations, readReceipt, readRelayedEvent, readSamples, text, limits, WORK_RUNTIME_PROTOCOL,
  type RelayedEvent, type WorkRuntimeIdentity, type WorkRuntimeRole,
} from './work-runtime-protocol.js';
import { frameTransform, isolatedWorkScene, notifySceneFrame, registerSceneFrame, SceneMirrorStore, type SceneFrameLink } from './work-scene-isolated.js';
import type { WorkControlPort, WorkRuntime, WorkSnapshotSceneProps, WorkViewportProps } from './work-runtime.js';

export interface IsolatedWorkRuntimeStatus {
  state: 'loading' | 'ready' | 'unresponsive' | 'failed';
  message?: string;
}
export interface IsolatedWorkRuntimeOptions {
  /** `runtimeBase` from the Studio session; the sandbox pages are `studio/runtime.html` and `studio/control.html` under it. */
  runtimeBase: string;
  versionId: string;
  manifestSha256: string;
  buildId: string;
  /** The version's declared schema (from the verified manifest). */
  schema: CompositionSchema;
  /** Initial chrome for control frames; Studio's current theme and locale take precedence once mounted. */
  locale?: 'zh-CN' | 'en';
  theme?: 'dark' | 'light';
  onStatus?(status: IsolatedWorkRuntimeStatus): void;
  /** Ping period for runtime frames. Default 1000 ms. */
  heartbeatInterval?: number;
  /** A runtime frame without a pong for this long is unresponsive. Default 5000 ms. */
  heartbeatTimeout?: number;
  /** A frame that has not connected after this long failed to load. Default 20000 ms. */
  loadTimeout?: number;
  /** Author calls (actions, bake sampling, audio, snapshots) time out after this long. Default 30000 ms. */
  callTimeout?: number;
  /** Pause between removing and recreating frames on restart, so the browser can retire a hung renderer. Default 1000 ms. */
  restartDelay?: number;
}
export interface IsolatedWorkRuntime extends WorkRuntime {
  readonly mode: 'isolated';
  status(): IsolatedWorkRuntimeStatus;
  subscribeStatus(listener: () => void): () => void;
  /** Replace every runtime and control frame, e.g. after the template stopped responding. */
  restart(): void;
  dispose(): void;
}

type Data = Record<string, unknown>;
interface FrameChannel {
  readonly iframe: HTMLIFrameElement;
  readonly identity: WorkRuntimeIdentity;
  post(data: Data, transfer?: Transferable[]): void;
  call(type: string, data: Data, options?: { signal?: AbortSignal; timeout?: number; transfer?: Transferable[] }): Promise<unknown>;
  dispose(): void;
}
interface FrameOptions {
  owner: Document;
  base: string;
  page: 'runtime' | 'control';
  role?: WorkRuntimeRole;
  identity: Omit<WorkRuntimeIdentity, 'protocol' | 'session'>;
  connect: Data;
  receive(data: Data): void | Promise<void>;
  /** Runtime frames answer pings; control frames do not. */
  heartbeat?: { interval: number; timeout: number; load: number; report(state: 'loading' | 'ready' | 'unresponsive' | 'failed'): void };
  callTimeout: number;
}

/** Sandboxed, cross-origin iframe joined by a MessagePort after an identity handshake. */
function openFrame(options: FrameOptions): FrameChannel {
  const view = options.owner.defaultView!;
  const identity: WorkRuntimeIdentity = { protocol: WORK_RUNTIME_PROTOCOL, session: randomUuid(), ...options.identity };
  const iframe = options.owner.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('allow', 'autoplay');
  iframe.dataset.mhWorkRuntime = options.page === 'control' ? 'control' : options.role ?? 'viewport';
  iframe.src = new URL(`studio/${options.page}.html?${identityParams(identity, options.role)}`, options.base).href;
  let port: MessagePort | undefined, disposed = false, serial = 0, lastPong = 0;
  const created = Date.now(), queue: { data: Data; transfer?: Transferable[] }[] = [];
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const settle = (id: unknown, error?: Error, value?: unknown) => {
    const waiting = typeof id === 'number' ? pending.get(id) : undefined;
    if (!waiting) return;
    pending.delete(id as number);
    if (error) waiting.reject(error); else waiting.resolve(value);
  };
  const receive = (event: MessageEvent<unknown>) => {
    if (disposed || !matchesIdentity(event.data, identity)) return;
    const data = event.data as Data;
    try {
      if (data.type === 'pong') { lastPong = Date.now(); if (options.heartbeat) options.heartbeat.report('ready'); return; }
      if (data.type === 'reply') {
        const id = integer(data.id, 'reply id');
        if (data.ok === true) settle(id, undefined, data.value); else settle(id, new Error(message(data.error)));
        return;
      }
      void Promise.resolve(options.receive(data)).catch(() => {});
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      // Malformed runtime messages are dropped; the runtime is untrusted.
    }
  };
  const handshake = (event: MessageEvent<unknown>) => {
    if (disposed || port || event.source !== iframe.contentWindow || !matchesIdentity(event.data, identity) || (event.data as Data).type !== 'ready') return;
    const channel = new MessageChannel();
    port = channel.port1; port.onmessage = receive; port.start();
    lastPong = Date.now();
    iframe.contentWindow?.postMessage(envelope(identity, { type: 'connect', ...options.connect }), '*', [channel.port2]);
    for (const item of queue.splice(0)) port.postMessage(envelope(identity, item.data), item.transfer ?? []);
    options.heartbeat?.report('ready');
  };
  view.addEventListener('message', handshake);
  const timer = options.heartbeat && view.setInterval(() => {
    const heartbeat = options.heartbeat!;
    if (!port) { if (Date.now() - created > heartbeat.load) heartbeat.report('failed'); return; }
    port.postMessage(envelope(identity, { type: 'ping', id: ++serial }));
    if (Date.now() - lastPong > heartbeat.timeout) heartbeat.report('unresponsive');
  }, options.heartbeat.interval);
  const post = (data: Data, transfer?: Transferable[]) => {
    if (disposed) return;
    if (port) port.postMessage(envelope(identity, data), transfer ?? []);
    else { queue.push({ data, transfer }); if (queue.length > 64) queue.shift(); }
  };
  return {
    iframe, identity, post,
    call(type, data, { signal, timeout = options.callTimeout, transfer } = {}) {
      if (disposed) return Promise.reject(new Error('Template runtime closed'));
      signal?.throwIfAborted();
      const id = ++serial;
      return new Promise((resolve, reject) => {
        const clear = () => { view.clearTimeout(expiry); signal?.removeEventListener('abort', abort); };
        const abort = () => { clear(); pending.delete(id); reject(signal!.reason); };
        const expiry = view.setTimeout(() => { clear(); pending.delete(id); reject(new Error('Template runtime did not answer in time')); }, timeout);
        signal?.addEventListener('abort', abort, { once: true });
        pending.set(id, { resolve: value => { clear(); resolve(value); }, reject: error => { clear(); reject(error); } });
        post({ ...data, type, id }, transfer);
      });
    },
    dispose() {
      if (disposed) return;
      post({ type: 'dispose' });
      disposed = true;
      if (timer !== undefined) view.clearInterval(timer);
      view.removeEventListener('message', handshake);
      port?.close();
      iframe.remove();
      for (const waiting of pending.values()) waiting.reject(new Error('Template runtime closed'));
      pending.clear();
    },
  };
}

/** Synthetic event in host coordinates on the iframe, matching the same-origin viewport relay. */
function dispatchRelayed(iframe: HTMLIFrameElement, relayed: RelayedEvent) {
  const view = iframe.ownerDocument.defaultView!, transform = frameTransform(iframe);
  const { type, clientX = 0, clientY = 0, scale, rotation, ...fields } = relayed;
  const init = { bubbles: true, cancelable: true, composed: true, ...fields, clientX: transform.x + clientX * transform.sx, clientY: transform.y + clientY * transform.sy };
  const event = type.startsWith('key') ? new view.KeyboardEvent(type, init) : type === 'wheel' ? new view.WheelEvent(type, init)
    : (type.startsWith('pointer') || type === 'lostpointercapture') && typeof view.PointerEvent === 'function' ? new view.PointerEvent(type, init) : new view.MouseEvent(type, init);
  if (type.startsWith('gesture')) Object.assign(event, { scale, rotation });
  if ((type.startsWith('pointer') || type === 'lostpointercapture') && !('pointerId' in event)) Object.assign(event, { pointerId: fields.pointerId, pointerType: fields.pointerType, isPrimary: fields.isPrimary });
  iframe.dispatchEvent(event);
}

/** Instances whose sound the mix includes (core's visible-audio rule; no author code). */
function audioInstanceIds(document: CompositionDocument, schema: CompositionSchema): string[] {
  const owners = compositionInstanceOwners(document, schema);
  return Object.entries(document.instances).filter(([id, instance]) => {
    if (!schema.components[instance.componentId]?.audio) return false;
    for (let at: string | undefined = id; at; at = owners.get(at)) if (document.instances[at]?.visible === false) return false;
    return true;
  }).map(([id]) => id);
}
function hiddenHost(owner: Document) {
  // Visible to the browser (1 px in the viewport) so it keeps rendering; invisible to the user.
  const element = owner.createElement('div');
  element.dataset.mhWorkRuntimeHost = '';
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', overflow: 'hidden', opacity: '0', pointerEvents: 'none', zIndex: '-1' });
  owner.body.append(element);
  return element;
}
function placeFrame(iframe: HTMLIFrameElement, width: number, height: number, scaleX = 1, scaleY = 1) {
  Object.assign(iframe.style, { position: 'absolute', left: '0', top: '0', border: '0', width: `${width}px`, height: `${height}px`, transform: `scale(${scaleX}, ${scaleY})`, transformOrigin: '0 0' });
}
function controlPlacement(schema: CompositionSchema, document: CompositionDocument, request: BoundControlRequest) {
  const instance = document.instances[request.instanceId];
  return (instance && schema.components[instance.componentId]?.controls?.[request.control]?.placement) ?? 'inspector';
}

/**
 * Work runtime for untrusted template code: every author touchpoint runs in
 * sandboxed cross-origin iframes served from `runtimeBase` (§2, §9.3).
 */
export function createIsolatedWorkRuntime(options: IsolatedWorkRuntimeOptions): IsolatedWorkRuntime {
  const base = new URL(options.runtimeBase).href.replace(/\/?$/, '/');
  const identity = { versionId: options.versionId, manifestSha256: options.manifestSha256, buildId: options.buildId };
  const heartbeatInterval = options.heartbeatInterval ?? 1000, heartbeatTimeout = options.heartbeatTimeout ?? 5000;
  const loadTimeout = options.loadTimeout ?? 20000, callTimeout = options.callTimeout ?? 30000;
  // Odd epochs are the pause inside a restart: every frame is removed and none is created.
  let epoch = 0, disposed = false, status: IsolatedWorkRuntimeStatus = { state: 'loading' };
  const epochListeners = new Set<() => void>(), statusListeners = new Set<() => void>();
  const frameStates = new Map<object, 'loading' | 'ready' | 'unresponsive' | 'failed'>();
  const publishStatus = () => {
    const states = [...frameStates.values()];
    const next: IsolatedWorkRuntimeStatus = states.includes('unresponsive') ? { state: 'unresponsive', message: '模板无响应' }
      : states.includes('failed') ? { state: 'failed', message: '模板运行环境未能加载' }
      : states.includes('loading') ? { state: 'loading' } : { state: 'ready' };
    if (next.state === status.state) return;
    status = next;
    try { options.onStatus?.(status); } catch { /* Observers cannot affect the runtime. */ }
    for (const listener of [...statusListeners]) listener();
  };
  const track = (key: object, failed?: () => void) => ({
    interval: heartbeatInterval, timeout: heartbeatTimeout, load: loadTimeout,
    report(state: 'loading' | 'ready' | 'unresponsive' | 'failed') {
      if (!frameStates.has(key) || frameStates.get(key) === state) return;
      frameStates.set(key, state); publishStatus();
      if (state === 'failed') failed?.();
    },
  });
  const begin = (key: object) => { frameStates.set(key, 'loading'); publishStatus(); };
  const end = (key: object) => { frameStates.delete(key); publishStatus(); };
  const useEpoch = () => useSyncExternalStore(listener => { epochListeners.add(listener); return () => epochListeners.delete(listener); }, () => epoch);
  const useStatus = () => useSyncExternalStore(listener => { statusListeners.add(listener); return () => statusListeners.delete(listener); }, () => status);

  // Author calls run in one hidden worker frame, recreated after a restart.
  let worker: { channel: FrameChannel; host: HTMLElement; key: object } | undefined;
  const workerChannel = (): FrameChannel => {
    if (disposed) throw new Error('Template runtime closed');
    if (worker) return worker.channel;
    const key = {}, owner = globalThis.document, host = hiddenHost(owner);
    begin(key);
    const channel = openFrame({ owner, base, page: 'runtime', role: 'worker', identity, connect: { locale: options.locale ?? 'zh-CN' }, receive() {}, heartbeat: track(key), callTimeout });
    placeFrame(channel.iframe, 16, 16);
    host.append(channel.iframe);
    worker = { channel, host, key };
    return channel;
  };
  const releaseWorker = () => { if (!worker) return; worker.channel.dispose(); worker.host.remove(); end(worker.key); worker = undefined; };

  function UnresponsiveNotice() {
    const current = useStatus(), { locale } = useStudioI18n();
    if (current.state !== 'unresponsive') return null;
    return <div data-studio-canvas-overlay="" data-mh-work-runtime-status="unresponsive" role="alert"
      style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', gap: 12, justifyItems: 'center', background: 'rgba(16,17,16,.72)', color: '#fff', font: '14px system-ui', zIndex: 1 }}>
      <span>{locale === 'en' ? 'The template is not responding.' : '模板无响应。'}</span>
      <Button data-telemetry-id="studio.work-runtime.restart" size="sm" variant="secondary" onClick={() => runtime.restart()}>{locale === 'en' ? 'Restart template' : '重启模板'}</Button>
    </div>;
  }

  function Viewport(props: WorkViewportProps) {
    const restartEpoch = useEpoch();
    const host = useRef<HTMLDivElement>(null);
    const latest = useRef(props); latest.current = props;
    type Entry = { key: string; status: object; channel: FrameChannel; link: SceneFrameLink; unregister(): void; disposed: boolean; width: number; height: number; input?: Data };
    const entries = useRef<{ visible?: Entry; candidate?: Entry }>({});
    const release = (entry?: Entry) => {
      if (!entry || entry.disposed) return;
      entry.disposed = true; entry.link.visible = false; entry.unregister(); entry.channel.dispose(); end(entry.status);
    };
    const update = (entry: Entry) => {
      const current = latest.current;
      const pixelRatio = current.drawingPixelRatio ?? 1;
      const input: Data = { document: current.frame.document, time: current.frame.time, generation: current.generation, draft: current.draft,
        requestId: current.requestId, pixelRatio, transparent: current.transparent, doubleBuffered: current.doubleBuffered === true };
      if (entry.input && Object.keys(input).every(key => Object.is(input[key], entry.input![key]))) return;
      entry.input = input;
      entry.channel.post({ type: 'update', input });
    };
    useLayoutEffect(() => {
      const current = latest.current, logical = current.frame.document.settings;
      if (restartEpoch % 2) { release(entries.current.candidate); release(entries.current.visible); entries.current = {}; return; }
      if (current.buildId !== options.buildId) { current.failed('Template build differs from the isolated runtime'); return; }
      const owner = host.current!.ownerDocument;
      const displayRatio = (owner.defaultView?.devicePixelRatio || 1) * (owner.defaultView?.visualViewport?.scale || 1);
      const key = JSON.stringify([current.buildId, current.generation, logical.width, logical.height, displayRatio, current.doubleBuffered === true, restartEpoch]);
      let entry = entries.current.candidate ?? entries.current.visible;
      if (entry?.key !== key) {
        release(entries.current.candidate); release(entries.current.visible);
        entries.current = {};
        current.preparing?.();
        const width = logical.width, height = logical.height;
        let candidate!: Entry;
        const store = new SceneMirrorStore(owner), status = {};
        begin(status);
        const channel = openFrame({
          owner, base, page: 'runtime', role: 'viewport', identity, connect: { locale: options.locale ?? 'zh-CN' }, callTimeout,
          heartbeat: track(status, () => { if (!candidate.disposed) latest.current.failed('Composition viewport did not load'); }),
          receive(data) {
            if (candidate.disposed) return;
            if (data.type === 'presented') {
              const receipt = readReceipt(data.receipt), mirror = readMirror(data.mirror);
              if (receipt.buildId !== latest.current.buildId || receipt.generation !== latest.current.generation) return;
              store.apply(mirror);
              if (entries.current.visible !== candidate) {
                release(entries.current.visible); entries.current.visible = candidate; entries.current.candidate = undefined;
                Object.assign(channel.iframe.style, { opacity: '1', pointerEvents: '' });
                link.visible = true;
              }
              host.current!.style.width = `${candidate.width}px`; host.current!.style.height = `${candidate.height}px`;
              notifySceneFrame(link);
              latest.current.ready(receipt);
            } else if (data.type === 'mirror') {
              store.apply(readMirror(data.mirror)); notifySceneFrame(link);
            } else if (data.type === 'failed') {
              latest.current.failed(message(data.message));
            } else if (data.type === 'event') {
              if (!link.visible) return;
              const relayed = readRelayedEvent(data.event), hits = readHits(data.hits);
              const pointer = relayed.pointerId;
              if (relayed.type === 'pointerdown' && pointer !== undefined) link.pressed.add(pointer);
              dispatchRelayedWithHits(channel.iframe, relayed, hits, link);
              if (pointer !== undefined && ['pointerup', 'pointercancel', 'lostpointercapture'].includes(relayed.type)) link.pressed.delete(pointer);
            }
          },
        });
        const link: SceneFrameLink = {
          iframe: channel.iframe, store, visible: false, pressed: new Set(),
          capture: (pointer, capture) => channel.post({ type: 'capture', pointerId: pointer, capture }),
          toggle: (node, name, force) => channel.post({ type: 'attribute', node, name, force }),
          decoded: async () => { await channel.call('decoded', {}); },
        };
        candidate = { key, status, channel, link, unregister: registerSceneFrame(link), disposed: false, width, height };
        placeFrame(channel.iframe, logical.width, logical.height, width / logical.width, height / logical.height);
        Object.assign(channel.iframe.style, { opacity: '0', pointerEvents: 'none' });
        channel.iframe.title = 'Composition';
        entries.current.candidate = candidate;
        host.current!.style.width = `${width}px`; host.current!.style.height = `${height}px`;
        host.current!.insertBefore(channel.iframe, host.current!.querySelector(':scope > [data-studio-canvas-overlay]'));
        entry = candidate;
      }
      update(entry);
    });
    useLayoutEffect(() => () => { release(entries.current.candidate); release(entries.current.visible); entries.current = {}; }, []);
    // Frames are appended imperatively; the notice is the only React child and stays on top.
    return <div ref={host} data-mh-viewport-host="" style={{ position: 'relative', isolation: 'isolate' }}><UnresponsiveNotice /></div>;
  }

  const snapshotFrames = new WeakMap<Element, FrameChannel>();
  function SnapshotScene({ frame, buildId, ready, failed }: WorkSnapshotSceneProps) {
    const restartEpoch = useEpoch();
    const marker = useRef<HTMLDivElement>(null);
    const latest = useRef({ ready, failed }); latest.current = { ready, failed };
    useLayoutEffect(() => {
      if (restartEpoch % 2) return;
      if (buildId !== options.buildId) { latest.current.failed(new Error('Template build differs from the isolated runtime')); return; }
      const owner = marker.current!.ownerDocument, container = hiddenHost(owner), key = {};
      let settled = false;
      const fail = (error: Error) => { if (!settled) { settled = true; latest.current.failed(error); } };
      begin(key);
      const channel = openFrame({
        owner, base, page: 'runtime', role: 'snapshot', identity, connect: { locale: options.locale ?? 'zh-CN' }, callTimeout,
        heartbeat: track(key, () => fail(new Error('Snapshot viewport did not load'))),
        receive(data) {
          if (data.type === 'presented') { readReceipt(data.receipt); if (!settled) { settled = true; latest.current.ready(); } }
          else if (data.type === 'failed') fail(new Error(message(data.message)));
        },
      });
      const logical = frame.document.settings;
      placeFrame(channel.iframe, logical.width, logical.height);
      container.append(channel.iframe);
      snapshotFrames.set(marker.current!, channel);
      channel.post({ type: 'update', input: { document: frame.document, time: frame.time, generation: 'snapshot', draft: false, pixelRatio: 1, doubleBuffered: false } });
      return () => { channel.dispose(); container.remove(); end(key); };
    }, [frame.document, frame.time, buildId, restartEpoch]);
    return <div ref={marker} data-mh-work-snapshot="" />;
  }

  function IsolatedControl({ schema, document, request, port }: { schema: CompositionSchema; document: CompositionDocument; request: BoundControlRequest; port: WorkControlPort }) {
    const restartEpoch = useEpoch();
    const { theme } = useStudioTheme(), { locale } = useStudioI18n();
    const container = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState(0);
    const latest = useRef({ port, request }); latest.current = { port, request };
    const state = useRef<{ channel?: FrameChannel; key?: string; serial: number; requests: Map<number, BoundControlRequest>; sent?: string }>({ serial: 0, requests: new Map() });
    const placement = controlPlacement(schema, document, request);
    useLayoutEffect(() => {
      const key = JSON.stringify([request.instanceId, request.control, request.expectedBuildId, restartEpoch]);
      const current = state.current;
      if (restartEpoch % 2) { current.channel?.dispose(); current.channel = undefined; current.key = undefined; return; }
      if (current.key !== key) {
        current.channel?.dispose();
        current.requests.clear(); current.sent = undefined; current.key = key;
        if (request.expectedBuildId !== options.buildId) { current.channel = undefined; latest.current.port.onError?.(new Error('Template build differs from the isolated runtime')); return; }
        const reply = (id: unknown, error?: unknown) => channel.post({ type: 'result', id, ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }) });
        const bound = (serial: unknown) => {
          const value = current.requests.get(integer(serial, 'control serial'));
          if (!value) throw new Error('控件版本已变化，请使用更新后的组件控件。');
          return value;
        };
        const channel = openFrame({
          owner: container.current!.ownerDocument, base, page: 'control', identity, connect: { locale, theme }, callTimeout,
          async receive(data) {
            const { port: target } = latest.current;
            if (data.type === 'layout') { setHeight(Math.min(limits.controlHeight, Math.max(0, Math.ceil(finiteHeight(data.height))))); return; }
            if (data.type === 'error') { target.onError?.(new Error(message(data.message))); return; }
            const id = integer(data.id, 'control call');
            try {
              if (data.type === 'commit') await target.commit(bound(data.serial), readOperations(data.operations) as never);
              else if (data.type === 'invoke') { const fixed = bound(data.serial); await target.invoke({ ...fixed, action: text(data.action, 'action', 256) }); }
              else if (data.type === 'open-pro') {
                const fixed = bound(data.serial);
                if (!target.openPro) throw new Error('This host does not provide PRO navigation');
                await target.openPro(fixed, readControlTarget(data.target));
              } else return;
              reply(id);
            } catch (error) { reply(id, error); }
          },
        });
        Object.assign(channel.iframe.style, { display: 'block', width: '100%', height: '100%', border: '0', background: 'transparent', colorScheme: 'normal' });
        channel.iframe.title = request.control;
        container.current!.append(channel.iframe);
        current.channel = channel;
      }
      const channel = current.channel;
      if (!channel) return;
      const disabled = Boolean(container.current!.closest('fieldset:disabled'));
      const signature = JSON.stringify([document.revision, request, locale, theme, disabled, placement]);
      if (current.sent === signature) return;
      current.sent = signature;
      const serial = ++current.serial;
      current.requests.set(serial, { ...request });
      for (const old of current.requests.keys()) if (old < serial - 4) current.requests.delete(old);
      channel.post({ type: 'render', serial, document, request, placement, locale, theme, disabled });
    });
    useLayoutEffect(() => () => { state.current.channel?.dispose(); state.current.channel = undefined; state.current.key = undefined; }, []);
    return <div ref={container} data-mh-work-control="" style={{ height, minHeight: 24, overflow: 'hidden' }} />;
  }

  const runtime: IsolatedWorkRuntime = {
    mode: 'isolated',
    capabilities: { inlineControls: false, computedAudio: false, canvasEditing: true, snapshots: true, exportPreview: false },
    Viewport,
    scene: isolatedWorkScene,
    SnapshotScene,
    async snapshot(root, request) {
      const marker = root.querySelector('[data-mh-work-snapshot]'), channel = marker && snapshotFrames.get(marker);
      if (!channel) throw new Error('Snapshot viewport unavailable');
      const value = await channel.call('snapshot', { instanceId: request.instanceId, width: request.width, height: request.height }, { signal: request.signal });
      if (typeof ImageBitmap === 'undefined' || !(value instanceof ImageBitmap)) throw new Error('Invalid template snapshot');
      if (request.signal.aborted || value.width > 4096 || value.height > 4096) { value.close(); request.signal.throwIfAborted(); throw new Error('Invalid template snapshot'); }
      return value;
    },
    renderControl: (schema, document, request, port): ReactNode => <IsolatedControl key={`${request.instanceId}:${request.control}`} schema={schema} document={document} request={request} port={port} />,
    async evaluateAction(_schema, document, request) {
      return readOperations(await workerChannel().call('action', { document, request })) as CompositionOperation[];
    },
    async sampleOutputs(_schema, document, request) {
      return readSamples(await workerChannel().call('bake', { document, request }), request.targets.length) as BakedSamples[];
    },
    createAudio(document, schema, _resources, audio = {}): CompositionAudio {
      const audioId = randomUuid(), solo = audio.solo ? [...audio.solo] : undefined, sampleRate = 48000;
      const payload = { audioId, document, solo };
      return {
        sampleRate, numberOfChannels: 2, instanceIds: audioInstanceIds(document, schema),
        async prepare(signal) { await workerChannel().call('audio-prepare', payload, { signal }); },
        async render(start, duration, signal) {
          if (![start, duration].every(Number.isFinite) || duration < 0) throw new Error('Invalid audio interval');
          const value = await workerChannel().call('audio-render', { ...payload, start, duration }, { signal });
          const chunk = readAudioChunk(value, Math.ceil(duration * sampleRate) + 2);
          if (chunk.channels.length !== 2) throw new Error('Invalid template audio');
          return chunk;
        },
      };
    },
    computed: undefined,
    status: () => status,
    subscribeStatus(listener) { statusListeners.add(listener); return () => statusListeners.delete(listener); },
    restart() {
      if (disposed || epoch % 2) return;
      releaseWorker();
      const pause = {};
      for (const key of frameStates.keys()) frameStates.set(key, 'loading');
      begin(pause);
      const advance = () => { epoch++; for (const listener of [...epochListeners]) listener(); };
      advance();
      setTimeout(() => { if (!disposed) { end(pause); advance(); } }, options.restartDelay ?? 1000);
    },
    dispose() { if (disposed) return; releaseWorker(); disposed = true; epochListeners.clear(); statusListeners.clear(); },
  };
  return runtime;
}

function finiteHeight(value: unknown): number { return typeof value === 'number' && Number.isFinite(value) ? value : 0; }

function dispatchRelayedWithHits(iframe: HTMLIFrameElement, relayed: RelayedEvent, hits: ReturnType<typeof readHits>, link: SceneFrameLink) {
  if (hits) {
    const transform = frameTransform(iframe);
    link.hits = { x: transform.x + (relayed.clientX ?? 0) * transform.sx, y: transform.y + (relayed.clientY ?? 0) * transform.sy, chains: hits };
  }
  dispatchRelayed(iframe, relayed);
}
