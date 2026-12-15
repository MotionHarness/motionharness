import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import type {Composition, CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import {createComponentControl, type BoundControlRequest} from '@motionharness/core/composition-editor';
import {UiProvider} from '@motionharness/ui/provider';
import {StudioI18nProvider} from '../template-controls.js';
import {integer, matchesIdentity, record} from '../work-runtime-sandbox.js';
import {createBoundFieldRenderer, HostErrorBoundary} from './control-ui.js';
import {connectStudioPage} from './studio-wire.js';
import {createPendingRpc} from './wire.js';

interface RenderInput {
  serial: number;
  document: CompositionDocument;
  request: BoundControlRequest;
  placement: string;
  locale: 'zh-CN' | 'en';
  theme: 'dark' | 'light';
  disabled: boolean;
}

export async function mountCompositionHost(options: {composition: Composition; schema: CompositionSchema; buildId: string}) {
  const {identity, port, send} = await connectStudioPage(options.buildId, options.schema);
  const rootElement = document.getElementById('control')!, portal = document.getElementById('portal')!, root = createRoot(rootElement);
  const rpc = createPendingRpc('Control closed');
  let current: RenderInput | undefined;
  const call = (type: string, data: Record<string, unknown>) => rpc.send(id => send({...data, type, id}));
  const fail = (message: string) => send({type: 'error', message: message.slice(0, 2000)});
  function Control({input}: {input: RenderInput}) {
    const {document: work, request, placement, disabled} = input;
    const commit = (operations: readonly unknown[]) => call('commit', {serial: input.serial, operations});
    return createComponentControl(options.composition, options.schema, work, request, {
      locale: input.locale,
      renderField: createBoundFieldRenderer({
        testIdPrefix: 'control-field-',
        buildId: request.expectedBuildId,
        revision: work.revision,
        time: request.time,
        density: placement === 'standard' ? 'comfortable' : 'compact',
        isDisabled: readonly => disabled || readonly,
        canReset: locked => placement === 'standard' && !locked,
        reset: targets => commit([{type: 'reset', parameters: targets}]),
      }),
      commit: (_request, operations) => commit(operations),
      invoke: actionRequest => call('invoke', {serial: input.serial, action: actionRequest.action}),
      openPro: (_request, target) => call('open-pro', {serial: input.serial, target}),
      onError: error => fail(error instanceof Error ? error.message : String(error)),
    });
  }
  const render = () => {
    if (!current) return;
    const input = current, chrome = {'data-studio-chrome': '', 'data-studio-theme': input.theme, 'data-mh-ui': '', 'data-mh-ui-theme': input.theme};
    for (const [key, value] of Object.entries(chrome)) portal.setAttribute(key, value);
    flushSync(() => root.render(<StudioI18nProvider locale={input.locale}><UiProvider theme={input.theme} portalContainer={portal}>
      <div {...chrome} className="studio-component-editor" data-placement={input.placement} style={{background: 'transparent'}}>
        <fieldset disabled={input.disabled} style={{border: 0, margin: 0, padding: 0, minWidth: 0}}>
          <HostErrorBoundary key={input.document.revision} failed={fail} fallback={error => <p role="alert" className="studio-field-error">{error}</p>}><Control input={input}/></HostErrorBoundary>
        </fieldset>
      </div>
    </UiProvider></StudioI18nProvider>));
  };
  let height = -1;
  const layout = () => {
    const bottoms = [
      ...Array.from(rootElement.children, element => element.getBoundingClientRect().bottom),
      ...Array.from(portal.querySelectorAll('*'), element => element.getBoundingClientRect().bottom),
    ];
    const next = Math.ceil(Math.max(0, ...bottoms.filter(Number.isFinite)));
    if (next !== height) { height = next; send({type: 'layout', height}); }
  };
  const resize = new ResizeObserver(layout);
  resize.observe(rootElement);
  const mutations = new MutationObserver(() => requestAnimationFrame(layout));
  mutations.observe(portal, {subtree: true, childList: true, attributes: true});
  port.onmessage = event => {
    if (!matchesIdentity(event.data, identity)) return;
    const data = event.data as Record<string, unknown>;
    if (data.type === 'render') {
      current = {
        serial: integer(data.serial, 'serial'),
        document: record(data.document) as never,
        request: record(data.request) as never,
        placement: String(data.placement),
        locale: data.locale === 'en' ? 'en' : 'zh-CN',
        theme: data.theme === 'light' ? 'light' : 'dark',
        disabled: data.disabled === true,
      };
      render();
      layout();
      for (const child of Array.from(rootElement.children)) resize.observe(child);
    } else if (data.type === 'result' && typeof data.id === 'number') {
      rpc.settle(data.id, data.error);
    } else if (data.type === 'dispose') {
      resize.disconnect();
      mutations.disconnect();
      root.unmount();
      port.close();
      rpc.rejectAll();
    }
  };
}
