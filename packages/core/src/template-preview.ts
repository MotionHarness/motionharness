import { randomUuid } from './browser-crypto.js';
import type {CompositionSchema, ParameterSchema} from '@motionharness/sdk';
import {readTemplateRenderContext, runtimeRecord, type TemplateRenderContext} from '@motionharness/project-format';
import {applyCompositionBatch, type CompositionOperation} from './composition/batch.js';
import {resolveControlProTarget, type BoundControlRequest} from './composition/component-editor.js';
import {isComputedParameter, validateCompositionDocument, type CompositionDocument} from './composition/document.js';

export const TEMPLATE_PREVIEW_PROTOCOL = 'mh-template-preview-v1';
export interface TemplateIdentity {
  protocol: typeof TEMPLATE_PREVIEW_PROTOCOL;
  session: string;
  versionId: string;
  manifestSha256: string;
  buildId: string;
}
export interface TemplateTarget {
  epoch: number;
  requestId: number;
  time: number;
  revision: number;
  playing: boolean;
  document?: CompositionDocument;
}
export type ProTemplateRuntime = Extract<TemplateRenderContext<CompositionSchema, CompositionDocument>, {projectType: 'pro'}>;

function validateTemplateControls(value: unknown): void {
  const schema = runtimeRecord(value, 'template composition schema');
  const components = runtimeRecord(schema.components, 'template components');
  if (typeof schema.rootComponentId !== 'string' || !Object.hasOwn(components, schema.rootComponentId) || Object.keys(components).length > 5000) throw new Error('Invalid template root component');
  let count = 0;
  for (const componentValue of Object.values(components)) {
    const component = runtimeRecord(componentValue, 'template component');
    const fields = runtimeRecord(component.parameters, 'template component parameters');
    if (component.controls === undefined) continue;
    for (const controlValue of Object.values(runtimeRecord(component.controls, 'template controls'))) {
      const control = runtimeRecord(controlValue, 'template control');
      if (++count > 5000 || typeof control.label !== 'string' || !control.label.trim() || typeof control.placement !== 'string' || !['standard', 'inspector', 'toolbar', 'overlay'].includes(control.placement) ||
        !Array.isArray(control.parameters) || control.parameters.length > 5000 || new Set(control.parameters).size !== control.parameters.length ||
        control.parameters.some(parameter => typeof parameter !== 'string' || !Object.hasOwn(fields, parameter))) throw new Error('Invalid template control parameter scope');
    }
  }
}

export function readPreviewRuntime(value: unknown): TemplateRenderContext<CompositionSchema, CompositionDocument> {
  const runtime = readTemplateRenderContext(value);
  if (runtime.projectType === 'standard') return runtime;
  validateTemplateControls(runtime.schema);
  const schema = runtime.schema as CompositionSchema;
  const document = runtime.document as CompositionDocument;
  validateCompositionDocument(document, schema);
  for (const name of ['width', 'height', 'fps', 'duration'] as const) if (document.settings[name] !== runtime.settings[name]) throw new Error('Template document dimensions differ from the published runtime');
  return {...runtime, schema, document};
}

export function isTemplateFieldWritable(parameter: ParameterSchema): boolean {
  return ['text', 'color', 'number', 'boolean', 'select', 'transform', 'geometry'].includes(parameter.kind);
}

function field(document: CompositionDocument, schema: CompositionSchema, request: BoundControlRequest, value: unknown): {instanceId: string; parameter: string} {
  const input = runtimeRecord(value, 'parameter target');
  const instanceId = input.instanceId ?? document.rootInstanceId;
  if (typeof instanceId !== 'string' || typeof input.parameter !== 'string') throw new Error('Invalid parameter target');
  const target = resolveControlProTarget(document, schema, request, {$instance: instanceId}, input.parameter);
  const instance = document.instances[target.instanceId];
  const parameter = schema.components[instance.componentId]?.parameters[input.parameter];
  if (!parameter || !isTemplateFieldWritable(parameter) || isComputedParameter(instance, schema, input.parameter)) throw new Error('This parameter is read-only in the template experience');
  return {instanceId: target.instanceId, parameter: input.parameter};
}

export function applyTemplateEdit(runtime: ProTemplateRuntime, document: CompositionDocument, time: number, value: unknown): CompositionDocument {
  const input = runtimeRecord(value, 'template edit');
  if (input.expectedBuildId !== runtime.buildId || input.expectedRevision !== document.revision || input.time !== time || input.instanceId !== document.rootInstanceId || typeof input.control !== 'string') throw new Error('The template edit belongs to an old preview');
  const metadata = runtime.schema.components[document.instances[document.rootInstanceId].componentId].controls?.[input.control];
  if (metadata?.placement !== 'standard') throw new Error('Unknown template shortcut panel');
  if (!Array.isArray(input.operations) || !input.operations.length || input.operations.length > 128) throw new Error('Invalid parameter operation count');
  const request: BoundControlRequest = {instanceId: document.rootInstanceId, time, control: input.control, expectedRevision: document.revision, expectedBuildId: runtime.buildId};
  const operations: CompositionOperation[] = input.operations.map(value => {
    const operation = runtimeRecord(value, 'template parameter operation');
    if (operation.type === 'edit') {
      if (Object.keys(operation).some(key => !['type', 'instanceId', 'parameter', 'value', 'time'].includes(key)) || !Object.hasOwn(operation, 'value') || operation.time !== undefined && operation.time !== time) throw new Error('Only ordinary parameter values can be changed');
      return {type: 'edit', ...field(document, runtime.schema, request, operation), value: operation.value, time};
    }
    if (operation.type === 'reset') {
      if (Object.keys(operation).some(key => !['type', 'parameters'].includes(key)) || !Array.isArray(operation.parameters) || !operation.parameters.length || operation.parameters.length > 128) throw new Error('Only explicit parameters can be reset');
      return {type: 'reset', parameters: operation.parameters.map(target => field(document, runtime.schema, request, target))};
    }
    throw new Error('This operation is unavailable in the template experience');
  });
  return applyCompositionBatch(document, runtime.schema, {expectedRevision: document.revision, operations});
}

export interface TemplatePreviewState {
  ready: boolean;
  playing: boolean;
  time: number;
  revision: number;
  error?: string;
  message?: string;
}
export interface TemplateExperience {
  getSnapshot(): TemplatePreviewState;
  subscribe(listener: () => void): () => void;
  play(): void;
  pause(): void;
  seek(time: number): void;
  retry(): void;
  dispose(): void;
}

export function createTemplateExperience(options: {
  container: HTMLElement;
  runtime: unknown;
  runtimeBase: string;
  versionId: string;
  manifestSha256: string;
  locale?: 'zh-CN' | 'en';
  /** `contain`: fit the scene inside the container's own box (letterboxed) so the stage never resizes. Default fits the width. */
  fit?: 'width' | 'contain';
}): TemplateExperience {
  const runtime = readPreviewRuntime(options.runtime);
  const base = new URL(options.runtimeBase);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !base.pathname.endsWith('/')) throw new Error('Invalid template runtime base');
  const listeners = new Set<() => void>();
  let document = runtime.projectType === 'pro' ? structuredClone(runtime.document) : undefined;
  let state: TemplatePreviewState = {ready: false, playing: false, time: 0, revision: document?.revision ?? 0};
  let identity: TemplateIdentity;
  let iframe: HTMLIFrameElement;
  let surface: HTMLDivElement;
  let resizeObserver: ResizeObserver | undefined;
  let port: MessagePort | undefined;
  let epoch = 0, serial = 0, disposed = false;
  let sent: TemplateTarget | undefined, desired: TemplateTarget | undefined, presented: TemplateTarget | undefined;
  let frameTimer: ReturnType<typeof setTimeout> | undefined, readyTimer: ReturnType<typeof setTimeout> | undefined;
  let animation = 0, clockStart = 0, clockTime = 0;
  const emit = () => { for (const listener of listeners) listener(); };
  const fail = (message: string) => {
    cancelAnimationFrame(animation); clearTimeout(frameTimer); clearTimeout(readyTimer);
    port?.postMessage({...identity, type: 'dispose'}); port?.close(); port = undefined;
    sent = undefined; desired = undefined; epoch++; resizeObserver?.disconnect(); surface?.remove();
    state = {...state, playing: false, error: message, ready: false}; emit();
  };
  const envelope = (value: Record<string, unknown>) => ({...identity, ...value});
  const pump = () => {
    if (!port || sent || !desired || disposed) return;
    sent = desired; desired = undefined;
    port.postMessage(envelope({type: 'target', target: sent}));
    clearTimeout(frameTimer);
    frameTimer = setTimeout(() => fail('The template preview did not respond. Retry the preview.'), 15_000);
  };
  const publish = () => {
    desired = {epoch, requestId: ++serial, time: state.time, revision: document?.revision ?? 0, playing: state.playing, ...(document ? {document} : {})};
    pump();
  };
  const pauseAt = (time = state.time) => {
    if (disposed) return;
    cancelAnimationFrame(animation);
    state = {...state, playing: false, time};
    port?.postMessage(envelope({type: 'playback', playing: false, time}));
    publish(); emit();
  };
  const receive = (event: MessageEvent<unknown>) => {
    if (disposed || state.error) return;
    if (!event.data || typeof event.data !== 'object') return;
    const message = event.data as Record<string, unknown>;
    if (message.protocol !== identity.protocol || message.session !== identity.session || message.versionId !== identity.versionId || message.manifestSha256 !== identity.manifestSha256 || message.buildId !== identity.buildId) return;
    if (message.type === 'presented' || message.type === 'error') {
      const current = sent;
      if (!current || message.requestId !== current.requestId || message.epoch !== current.epoch || message.revision !== current.revision || message.time !== current.time) return;
      sent = undefined; clearTimeout(frameTimer);
      if (message.type === 'presented' && current.epoch === epoch && current.revision === (document?.revision ?? 0)) presented = current;
      if (message.epoch === epoch && message.revision === (document?.revision ?? 0) && message.time === state.time && message.requestId === serial) {
        if (message.type === 'error') fail(typeof message.message === 'string' ? message.message.slice(0, 2000) : 'Template rendering failed');
        else { state = {...state, ready: true, error: undefined}; emit(); }
      }
      pump();
    } else if (message.type === 'pause-for-edit') {
      if (!state.playing) return;
      const current = sent?.requestId === message.requestId ? sent : presented?.requestId === message.requestId ? presented : undefined;
      if (current && current.epoch === epoch && current.revision === (document?.revision ?? 0)) pauseAt(current.time);
    } else if (message.type === 'edit') {
      try {
        if (runtime.projectType !== 'pro' || !document || message.epoch !== epoch || typeof message.editId !== 'number') throw new Error('Invalid template edit');
        if (state.playing) throw new Error('Pause the template before editing parameters');
        document = applyTemplateEdit(runtime, document, state.time, message.request);
        state = {...state, revision: document.revision, message: undefined, ready: false};
        port?.postMessage(envelope({type: 'edit-result', editId: message.editId}));
        publish(); emit();
      } catch (error) {
        port?.postMessage(envelope({type: 'edit-result', editId: message.editId, error: error instanceof Error ? error.message : 'Parameter edit failed'}));
      }
    } else if (message.type === 'layout' && typeof message.height === 'number' && Number.isFinite(message.height) && message.height > 0 && message.height <= 10_000) {
      if (runtime.projectType === 'pro') iframe.style.height = Math.ceil(message.height) + 'px';
    } else if (message.type === 'control-error' && typeof message.message === 'string') {
      state = {...state, message: message.message.slice(0, 1000)}; emit();
    }
  };
  const handshake = (event: MessageEvent<unknown>) => {
    if (disposed || state.error || event.source !== iframe.contentWindow || port || !event.data || typeof event.data !== 'object') return;
    const message = event.data as Record<string, unknown>;
    if (message.type !== 'ready' || Object.entries(identity).some(([key, value]) => message[key] !== value)) return;
    const channel = new MessageChannel(); port = channel.port1; port.onmessage = receive; port.start();
    clearTimeout(readyTimer);
    iframe.contentWindow?.postMessage(envelope({type: 'connect', locale: options.locale ?? 'zh-CN'}), '*', [channel.port2]);
    publish();
  };
  const mount = () => {
    if (disposed) return;
    port?.postMessage(envelope({type: 'dispose'})); port?.close(); port = undefined;
    clearTimeout(frameTimer); clearTimeout(readyTimer); sent = undefined; desired = undefined;
    resizeObserver?.disconnect(); surface?.remove();
    identity = {protocol: TEMPLATE_PREVIEW_PROTOCOL, session: randomUuid(), versionId: options.versionId, manifestSha256: options.manifestSha256, buildId: runtime.buildId};
    iframe = window.document.createElement('iframe');
    iframe.title = runtime.projectType === 'pro' ? 'MotionHarness Pro template experience' : 'MotionHarness Standard template experience';
    iframe.setAttribute('sandbox', 'allow-scripts'); iframe.setAttribute('allow', 'autoplay'); iframe.referrerPolicy = 'no-referrer';
    iframe.style.cssText = `display:block;width:100%;height:${runtime.settings.height}px;border:0;`;
    surface = window.document.createElement('div'); surface.style.cssText = 'width:100%;overflow:hidden;position:relative;';
    surface.append(iframe); options.container.append(surface);
    // Pro also loads only the scene frame: the online experience plays the published defaults without a parameter panel.
    {
      iframe.style.width = runtime.settings.width + 'px'; iframe.style.transformOrigin = 'top left';
      const layout = () => {
        const {width, height} = runtime.settings, boxWidth = options.container.clientWidth || width, boxHeight = options.container.clientHeight;
        if (options.fit === 'contain' && boxHeight > 0) {
          const scale = Math.min(boxWidth / width, boxHeight / height);
          surface.style.height = '100%'; iframe.style.position = 'absolute';
          iframe.style.left = (boxWidth - width * scale) / 2 + 'px'; iframe.style.top = (boxHeight - height * scale) / 2 + 'px';
          iframe.style.transform = `scale(${scale})`;
          return;
        }
        const scale = Math.min(1, boxWidth / width);
        iframe.style.transform = `scale(${scale})`; surface.style.height = height * scale + 'px';
      };
      if (typeof ResizeObserver !== 'undefined') {resizeObserver = new ResizeObserver(layout); resizeObserver.observe(options.container);}
      layout();
    }
    const url = new URL(runtime.frame, base);
    for (const [key, value] of Object.entries(identity)) url.searchParams.set(key, value);
    iframe.src = url.href;
    readyTimer = setTimeout(() => fail('The template could not be loaded. Retry the preview.'), 60_000);
  };
  window.addEventListener('message', handshake);
  mount();
  const tick = () => {
    if (disposed || !state.playing) return;
    const time = Math.min(runtime.settings.duration, clockTime + (performance.now() - clockStart) / 1000);
    state = {...state, time}; publish(); emit();
    if (time >= runtime.settings.duration) pauseAt(time);
    else animation = requestAnimationFrame(tick);
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    play() {
      if (disposed || state.error || state.playing) return;
      if (state.time >= runtime.settings.duration) state = {...state, time: 0};
      clockStart = performance.now(); clockTime = state.time;
      state = {...state, playing: true}; publish(); emit(); animation = requestAnimationFrame(tick);
    },
    pause: () => pauseAt(),
    seek(time) {
      if (disposed) return;
      if (!Number.isFinite(time) || time < 0 || time > runtime.settings.duration) throw new Error('Invalid template time');
      cancelAnimationFrame(animation);
      epoch++;
      state = {...state, playing: false, time, ready: false};
      port?.postMessage(envelope({type: 'playback', playing: false, time}));
      publish(); emit();
    },
    retry() { if (disposed) return; pauseAt(); epoch++; state = {...state, ready: false, error: undefined, message: undefined}; mount(); emit(); },
    dispose() {
      if (disposed) return; disposed = true; cancelAnimationFrame(animation);
      clearTimeout(frameTimer); clearTimeout(readyTimer); window.removeEventListener('message', handshake);
      port?.postMessage(envelope({type: 'dispose'})); port?.close(); resizeObserver?.disconnect(); surface.remove(); listeners.clear();
    },
  };
}
