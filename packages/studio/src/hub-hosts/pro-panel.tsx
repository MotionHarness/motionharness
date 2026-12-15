import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import type {Composition, CompositionSchema} from '@motionharness/sdk';
import {createComponentControl, type BoundControlRequest} from '@motionharness/core/composition-editor';
import {isTemplateFieldWritable, type TemplateTarget} from '@motionharness/core/template-preview';
import {UiProvider} from '@motionharness/ui/provider';
import {StudioI18nProvider} from '../template-controls.js';
import {createBoundFieldRenderer, HostErrorBoundary} from './control-ui.js';
import {connectParent, createPageDisposer, createPendingRpc, envelope, frameIdentity, installLayout, loadProManifest, matchesIdentity, readTarget} from './wire.js';

export async function mountCompositionHost(options: {composition: Composition; schema: CompositionSchema; buildId: string}) {
  const identity = frameIdentity(options.buildId), manifest = await loadProManifest(options.schema);
  const controls = document.getElementById('controls')!, root = createRoot(controls);
  const scene = document.getElementById('scene') as HTMLIFrameElement;
  const sceneIdentity = {...identity, session: identity.session + '-scene'};
  let target: TemplateTarget | undefined, scenePort: MessagePort | undefined;
  const rpc = createPendingRpc('Preview closed');
  const {port, locale} = await connectParent(identity);
  const send = (data: Record<string, unknown>) => port.postMessage(envelope(identity, data));
  const fail = (message: string) => send({type: 'control-error', message});
  const stopLayout = installLayout(port, identity);
  const commit = (request: BoundControlRequest, operations: readonly unknown[]) =>
    rpc.send(editId => send({type: 'edit', epoch: target?.epoch, editId, request: {...request, operations}}));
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
            const request = {instanceId: work.rootInstanceId, time: snapshot.time, expectedRevision: work.revision, expectedBuildId: identity.buildId, control};
            return <section key={control} aria-label={metadata.label}><HostErrorBoundary failed={fail} fallback={() => <p>快捷面板暂不可用，请下载模板后继续编辑。</p>}>
              {createComponentControl(options.composition, options.schema, work, request, {
                locale,
                renderField: createBoundFieldRenderer({
                  testIdPrefix: 'template-field-',
                  buildId: identity.buildId,
                  revision: work.revision,
                  time: snapshot.time,
                  isDisabled: (readonly, field) => readonly || !isTemplateFieldWritable(field),
                  canReset: disabled => !disabled,
                  reset: targets => commit(request, [{type: 'reset', parameters: targets}]),
                }),
                commit,
                invoke: async () => { throw new Error('Actions are unavailable in template previews'); },
                openPro: async () => { throw new Error('Download the template to open the complete editor'); },
                onError: error => fail(String(error)),
              })}
            </HostErrorBoundary></section>;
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
  const {dispose} = createPageDisposer(() => {
    removeEventListener('message', receiveScene);
    observer.disconnect();
    stopLayout();
    root.unmount();
    scenePort?.postMessage(envelope(sceneIdentity, {type: 'dispose'}));
    scenePort?.close();
    scene.remove();
    port.close();
    rpc.rejectAll();
  });
  port.onmessage = event => {
    if (!matchesIdentity(event.data, identity)) return;
    if (event.data.type === 'playback') {
      scenePort?.postMessage(envelope(sceneIdentity, {type: 'playback', playing: false}));
    } else if (event.data.type === 'target') {
      target = readTarget(event.data.target);
      flushSync(() => root.render(<Controls/>));
      scenePort?.postMessage(envelope(sceneIdentity, {type: 'target', target}));
    } else if (event.data.type === 'edit-result' && typeof event.data.editId === 'number') {
      rpc.settle(event.data.editId, event.data.error);
    } else if (event.data.type === 'dispose') {
      dispose();
    }
  };
}
