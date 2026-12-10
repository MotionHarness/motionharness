import {Component, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import type {Composition, CompositionSchema} from '@motionharness/sdk';
import {createComponentControl, type BoundControlRequest} from '@motionharness/core/composition-editor';
import {isTemplateFieldWritable, type TemplateTarget} from '@motionharness/core/template-preview';
import {UiProvider} from '@motionharness/ui/provider';
import {BoundParameterField, StudioI18nProvider} from '../template-controls.js';
import {canonical, connectParent, envelope, frameContext, frameIdentity, installLayout, matchesIdentity, readTarget} from './wire.js';

class PanelBoundary extends Component<{children: ReactNode; failed(message: string): void}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  componentDidCatch(error: Error) {
    this.props.failed(error.message);
  }
  render() {
    return this.state.failed ? <p>快捷面板暂不可用，请下载模板后继续编辑。</p> : this.props.children;
  }
}

export async function mountCompositionHost(options: {composition: Composition; schema: CompositionSchema; buildId: string}) {
  const identity = frameIdentity(options.buildId), manifest = await frameContext();
  if (manifest.projectType !== 'pro' || canonical(manifest.schema) !== canonical(options.schema)) {
    throw new Error('Component declarations changed between build and preview');
  }
  const controls = document.getElementById('controls')!, root = createRoot(controls);
  const scene = document.getElementById('scene') as HTMLIFrameElement;
  const sceneIdentity = {...identity, session: identity.session + '-scene'};
  let target: TemplateTarget | undefined, scenePort: MessagePort | undefined, serial = 0, disposed = false;
  const pending = new Map<number, {resolve(): void; reject(error: Error): void}>();
  const {port, locale} = await connectParent(identity);
  const send = (data: Record<string, unknown>) => port.postMessage(envelope(identity, data));
  const fail = (message: string) => send({type: 'control-error', message});
  const stopLayout = installLayout(port, identity);
  function commit(request: BoundControlRequest, operations: readonly unknown[]): Promise<void> {
    const editId = ++serial;
    return new Promise((resolve, reject) => {
      pending.set(editId, {resolve, reject});
      send({type: 'edit', epoch: target?.epoch, editId, request: {...request, operations}});
    });
  }
  function Controls() {
    const snapshot = target;
    if (!snapshot?.document) return null;
    const work = snapshot.document;
    return <StudioI18nProvider locale={locale}><UiProvider theme="light" portalContainer={controls}>
      <div data-studio-chrome data-mh-ui data-studio-theme="light"
        onPointerDownCapture={() => send({type: 'pause-for-edit', requestId: snapshot.requestId})}
        onFocusCapture={() => send({type: 'pause-for-edit', requestId: snapshot.requestId})}>
        {Object.entries(options.schema.components[options.schema.rootComponentId].controls ?? {})
          .filter(([, metadata]) => metadata.placement === 'standard')
          .map(([control, metadata]) => {
            const request = {
              instanceId: work.rootInstanceId,
              time: snapshot.time,
              expectedRevision: work.revision,
              expectedBuildId: identity.buildId,
              control,
            };
            return <section key={control} aria-label={metadata.label}><PanelBoundary failed={fail}>
              {createComponentControl(options.composition, options.schema, work, request, {
                locale,
                renderField(reference, parameter, field, value, readonly, onChange, targets) {
                  const disabled = readonly || !isTemplateFieldWritable(field);
                  return <BoundParameterField
                    key={reference.$instance + ':' + parameter}
                    testId={'template-field-' + reference.$instance + '-' + parameter}
                    parameter={field}
                    value={value}
                    contextKey={[identity.buildId, work.revision, snapshot.time, reference.$instance, parameter].join(':')}
                    disabled={disabled}
                    onCommit={onChange}
                    onReset={disabled ? undefined : () => commit(request, [{type: 'reset', parameters: targets}])}
                  />;
                },
                commit,
                invoke: async () => {
                  throw new Error('Actions are unavailable in template previews');
                },
                openPro: async () => {
                  throw new Error('Download the template to open the complete editor');
                },
                onError: error => fail(String(error)),
              })}
            </PanelBoundary></section>;
          })}
      </div>
    </UiProvider></StudioI18nProvider>;
  }
  const receiveScene = (event: MessageEvent<unknown>) => {
    if (event.source !== scene.contentWindow || scenePort || !matchesIdentity(event.data, sceneIdentity) || event.data.type !== 'ready') return;
    const channel = new MessageChannel();
    scenePort = channel.port1;
    scenePort.start();
    scenePort.onmessage = inner => {
      if (matchesIdentity(inner.data, sceneIdentity)) send({...inner.data, session: identity.session});
    };
    scene.contentWindow?.postMessage(envelope(sceneIdentity, {type: 'connect', locale}), '*', [channel.port2]);
    if (target) scenePort.postMessage(envelope(sceneIdentity, {type: 'target', target}));
  };
  addEventListener('message', receiveScene);
  const url = new URL(manifest.frame, location.href);
  for (const [key, value] of Object.entries(sceneIdentity)) url.searchParams.set(key, value);
  scene.src = url.href;
  scene.style.width = manifest.settings.width + 'px';
  scene.style.height = manifest.settings.height + 'px';
  const layout = () => {
    const wrapper = document.getElementById('scene-wrap')!;
    const wide = document.documentElement.clientWidth >= Math.min(700, manifest.settings.width + 320);
    document.querySelector('main')!.style.gridTemplateColumns = wide ? 'minmax(0,1fr)320px' : 'minmax(0,1fr)';
    const scale = wrapper.clientWidth / manifest.settings.width;
    scene.style.transform = `scale(${scale})`;
    wrapper.style.height = manifest.settings.height * scale + 'px';
  };
  const observer = new ResizeObserver(layout);
  observer.observe(document.getElementById('scene-wrap')!);
  layout();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    removeEventListener('message', receiveScene);
    observer.disconnect();
    stopLayout();
    root.unmount();
    scenePort?.postMessage(envelope(sceneIdentity, {type: 'dispose'}));
    scenePort?.close();
    scene.remove();
    port.close();
    for (const request of pending.values()) request.reject(new Error('Preview closed'));
    pending.clear();
  };
  port.onmessage = event => {
    if (!matchesIdentity(event.data, identity)) return;
    if (event.data.type === 'playback') {
      scenePort?.postMessage(envelope(sceneIdentity, {type: 'playback', playing: false}));
    } else if (event.data.type === 'target') {
      target = readTarget(event.data.target);
      flushSync(() => root.render(<Controls/>));
      scenePort?.postMessage(envelope(sceneIdentity, {type: 'target', target}));
    } else if (event.data.type === 'edit-result' && typeof event.data.editId === 'number') {
      const waiting = pending.get(event.data.editId);
      if (!waiting) return;
      pending.delete(event.data.editId);
      typeof event.data.error === 'string' ? waiting.reject(new Error(event.data.error)) : waiting.resolve();
    } else if (event.data.type === 'dispose') {
      dispose();
    }
  };
  addEventListener('pagehide', dispose, {once: true});
}
