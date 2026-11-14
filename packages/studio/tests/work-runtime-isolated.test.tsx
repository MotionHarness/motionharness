// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import {
  envelope, limits, matchesIdentity, readHits, readIdentityParams, readMirror, readOperations, readRelayedEvent, WORK_RUNTIME_PROTOCOL,
  type MirrorNode, type MirrorPayload,
} from '../src/studio/work-runtime-protocol.js';
import { createSceneMirror } from '../src/studio/work-runtime-sandbox.js';
import { isolatedWorkScene, registerSceneFrame, SceneMirrorStore, type SceneFrameLink } from '../src/studio/work-scene-isolated.js';
import { createIsolatedWorkRuntime } from '../src/studio/work-runtime-isolated.js';
import { canvasHitInstances, canvasHits } from '../src/studio/canvas-menu.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); });

const style = { transform: 'none', rotate: 'none', scale: 'none', translate: 'none', perspective: 'none', zoom: '1', opacity: '1', visibility: 'visible', display: 'block' };
const layout = { width: 10, height: 10, offsetWidth: 10, offsetHeight: 10, rendered: true };
const node = (id: number, parent: number, tag: string, attributes: [string, string][] = [], extra: Partial<MirrorNode> = {}): MirrorNode =>
  ({ id, parent, tag, attributes, rect: [0, 0, 10, 10], style, layout, ...extra });
const scenePayload = (): MirrorPayload => ({ nodes: [
  node(1, 0, 'html'), node(2, 1, 'body'),
  node(3, 2, 'div', [['data-mh-preview-buffer', 'visible']]),
  node(4, 3, 'div', [['data-mh-layer', 'title'], ['data-mh-parameter', 'transform']], { rect: [20, 10, 100, 50], style: { ...style, transform: 'matrix(1, 0, 0, 1, 20, 10)' } }),
  node(5, 4, 'span', [['data-mh-owner', 'title']]),
] });

describe('protocol readers', () => {
  const identity = { protocol: WORK_RUNTIME_PROTOCOL, session: 's', versionId: 'v', manifestSha256: 'm', buildId: 'b' };
  it('checks identity and keeps it authoritative in envelopes', () => {
    expect(matchesIdentity({ ...identity, type: 'ready' }, identity)).toBe(true);
    expect(matchesIdentity({ ...identity, session: 'other' }, identity)).toBe(false);
    expect(matchesIdentity('ready', identity)).toBe(false);
    expect(envelope(identity, { type: 'x', session: 'spoofed' }).session).toBe('s');
    const params = new URLSearchParams({ ...identity, role: 'snapshot' });
    expect(readIdentityParams(params, 'b').role).toBe('snapshot');
    expect(() => readIdentityParams(params, 'other-build')).toThrow();
    expect(() => readIdentityParams(new URLSearchParams({ ...identity, protocol: 'mh-studio-runtime-v0' }), 'b')).toThrow();
    expect(() => readIdentityParams(new URLSearchParams({ ...identity, role: 'admin' }), 'b')).toThrow();
  });
  it('validates mirrors and drops attributes that could load or style content', () => {
    const payload = scenePayload();
    payload.nodes[3].attributes.push(['onclick', 'alert(1)'], ['src', 'https://evil.invalid/x.png'], ['style', 'background:url(x)'], ['data-mh-selected', '']);
    const mirror = readMirror(payload);
    expect(mirror.nodes[3].attributes.map(([name]) => name)).toEqual(['data-mh-layer', 'data-mh-parameter', 'data-mh-selected']);
    expect(() => readMirror({ nodes: [node(2, 1, 'div')] })).toThrow('mirror order');
    expect(() => readMirror({ nodes: [node(1, 0, 'html'), node(1, 1, 'div')] })).toThrow('mirror order');
    expect(() => readMirror({ nodes: [node(1, 0, 'html'), node(2, 1, 'di v')] })).toThrow('mirror tag');
    expect(() => readMirror({ nodes: [node(1, 0, 'html', [], { rect: [0, 0, Number.NaN, 1] })] })).toThrow();
    expect(() => readMirror({ nodes: Array.from({ length: limits.mirrorNodes + 1 }, (_, index) => node(index + 1, index, 'div')) })).toThrow('mirror nodes');
    expect(() => readMirror({ nodes: [node(1, 0, 'html', [['data-x', 'y'.repeat(limits.attributeValue + 1)]])] })).toThrow();
  });
  it('validates relayed input, hit chains and author operations', () => {
    expect(readRelayedEvent({ type: 'pointerdown', clientX: 3, pointerId: 1, shiftKey: true, pointerType: 'mouse' })).toEqual({ type: 'pointerdown', clientX: 3, pointerId: 1, shiftKey: true, pointerType: 'mouse' });
    expect(() => readRelayedEvent({ type: 'submit' })).toThrow();
    expect(() => readRelayedEvent({ type: 'click', clientX: '3' })).toThrow();
    expect(() => readRelayedEvent({ type: 'keydown', key: 'k'.repeat(65) })).toThrow();
    expect(readHits(undefined)).toBeUndefined();
    expect(() => readHits({ plain: Array(limits.hitChain + 1).fill(1), revealed: [] })).toThrow();
    expect(() => readHits({ plain: [0], revealed: [] })).toThrow();
    expect(readOperations([{ type: 'edit', value: 1 }])).toEqual([{ type: 'edit', value: 1 }]);
    expect(() => readOperations(Array(limits.operations + 1).fill({}))).toThrow();
    expect(() => readOperations({ type: 'edit' })).toThrow();
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(() => readOperations([cyclic])).toThrow();
  });
});

describe('runtime-side scene mirror', () => {
  it('keeps tagged nodes, styled ancestors and images with stable ids', () => {
    document.body.innerHTML = '<div id="root"><div data-mh-preview-buffer="visible"><section><div class="wrap" style="transform: scale(2)"><p data-mh-layer="a" data-mh-parameter="transform" style="color:red"><b>text</b></p><img src="x.png"></div></section></div></div>';
    const mirror = createSceneMirror(document), first = mirror.build();
    const tags = first.nodes.map(item => item.tag);
    expect(tags).toEqual(['html', 'body', 'div', 'div', 'p', 'img']);
    const [html, body, buffer, wrap, layer, image] = first.nodes;
    expect([html.parent, body.parent, buffer.parent, wrap.parent, layer.parent, image.parent]).toEqual([0, html.id, body.id, buffer.id, wrap.id, wrap.id]);
    expect(wrap.style.transform).not.toBe('none');
    expect(layer.attributes).toEqual([['data-mh-layer', 'a'], ['data-mh-parameter', 'transform']]);
    expect(image.attributes).toEqual([]);
    expect(readMirror(first)).toEqual(first);
    // Untagged hits resolve to the nearest mirrored node; ids survive rebuilds.
    expect(mirror.nearest(document.querySelector('b')!)).toBe(layer.id);
    expect(mirror.nearest(document.querySelector('section')!)).toBe(buffer.id);
    expect(mirror.build().nodes.map(item => item.id)).toEqual(first.nodes.map(item => item.id));
    expect(mirror.element(layer.id)).toBe(document.querySelector('p'));
  });
  it('reports plain and revealed hit chains without leaving pointer-events changed', () => {
    document.body.innerHTML = '<canvas data-mh-canvas data-mh-owner="c" style="pointer-events:none"></canvas><div data-mh-layer="a"></div>';
    const canvas = document.querySelector('canvas')!, layer = document.querySelector('[data-mh-layer]')!;
    const mirror = createSceneMirror(document); mirror.build();
    document.elementsFromPoint = () => canvas.style.getPropertyValue('pointer-events') === 'auto' ? [canvas, layer] : [layer];
    const hits = mirror.hits(1, 1);
    expect(hits.plain).toEqual([mirror.nearest(layer)]);
    expect(hits.revealed).toEqual([mirror.nearest(canvas), mirror.nearest(layer)]);
    expect(canvas.style.getPropertyValue('pointer-events')).toBe('none');
  });
});

function frameLink(visible = true) {
  const stage = document.createElement('div'), iframe = document.createElement('iframe');
  stage.append(iframe); document.body.append(stage);
  iframe.getBoundingClientRect = () => new DOMRect(100, 50, 400, 200);
  Object.defineProperties(iframe, { offsetWidth: { value: 800 }, offsetHeight: { value: 400 } });
  const store = new SceneMirrorStore(document);
  const link: SceneFrameLink = { iframe, store, visible, pressed: new Set(), capture: vi.fn(), toggle: vi.fn(), decoded: vi.fn(async () => {}) };
  iframe.dataset.mhWorkRuntime = 'viewport';
  const unregister = registerSceneFrame(link);
  return { stage, iframe, store, link, unregister };
}

describe('Studio-side isolated scene', () => {
  it('answers scene queries from the mirror through the frame boundary', () => {
    const { stage, iframe, store, link, unregister } = frameLink();
    store.apply(readMirror(scenePayload()));
    const [layer] = isolatedWorkScene.elements<HTMLElement>(stage, '[data-mh-layer]');
    expect(layer.dataset.mhLayer).toBe('title');
    expect(layer.ownerDocument).not.toBe(document);
    expect(isolatedWorkScene.contains(stage, layer)).toBe(true);
    expect(isolatedWorkScene.contains(document.createElement('div'), layer)).toBe(false);
    expect(isolatedWorkScene.parent(store.root!)).toBe(iframe);
    expect(isolatedWorkScene.parent(layer)?.getAttribute('data-mh-preview-buffer')).toBe('visible');
    // The iframe is drawn at half size: logical (20,10,100,50) maps to host (110,55,50,25).
    const bounds = isolatedWorkScene.bounds(layer);
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([110, 55, 50, 25]);
    expect(isolatedWorkScene.style(layer).transform).toBe('matrix(1, 0, 0, 1, 20, 10)');
    expect(isolatedWorkScene.layout(layer)).toEqual(layout);
    isolatedWorkScene.toggleAttribute(layer, 'data-mh-selected', true);
    expect(layer.hasAttribute('data-mh-selected')).toBe(true);
    expect(link.toggle).toHaveBeenCalledWith(4, 'data-mh-selected', true);
    // Element identity is kept across pushes; removed nodes leave the scene.
    const next = scenePayload(); next.nodes.pop();
    store.apply(readMirror(next));
    expect(isolatedWorkScene.elements(stage, '[data-mh-layer]')[0]).toBe(layer);
    expect(isolatedWorkScene.elements(stage, '[data-mh-owner]')).toEqual([]);
    link.visible = false;
    expect(isolatedWorkScene.elements(stage, '[data-mh-layer]')).toEqual([]);
    unregister();
  });
  it('uses the hit chain recorded with the relayed event at the same point', () => {
    const { iframe, store, link, unregister } = frameLink();
    store.apply(readMirror(scenePayload()));
    document.elementsFromPoint = () => [iframe, document.body];
    expect(isolatedWorkScene.hits(document, 120, 60)).toEqual([iframe, document.body]);
    link.hits = { x: 120, y: 60, chains: { plain: [5, 4, 1], revealed: [4, 1] } };
    expect(isolatedWorkScene.hits(document, 120, 60).map(element => element.getAttribute('data-mh-owner') ?? element.getAttribute('data-mh-layer') ?? element.localName)).toEqual(['title', 'title', 'html', 'iframe', 'body']);
    expect(isolatedWorkScene.hits(document, 120, 60, [document.createElement('canvas')])[0].getAttribute('data-mh-layer')).toBe('title');
    expect(isolatedWorkScene.hits(document, 300, 60)).toEqual([iframe, document.body]);
    unregister();
  });
  it('picks bound layers through a render-only shared drawing surface in the mirror', () => {
    const { stage, iframe, store, link, unregister } = frameLink();
    const surface = (id: number, owner: string, renderOnly: boolean) => node(id, 3, 'canvas', [['data-mh-canvas', '2d'], ['data-mh-owner', owner], ...(renderOnly ? [['data-mh-render-only', ''] as [string, string]] : [])]);
    const payload = scenePayload(); payload.nodes.pop();
    payload.nodes.push(surface(6, 'group', true));
    store.apply(readMirror(payload));
    document.elementsFromPoint = () => [iframe, stage, document.body];
    const document_ = { rootInstanceId: 'root', instances: { title: {}, group: {}, drawn: {} } } as never;
    link.hits = { x: 120, y: 60, chains: { plain: [6, 4, 3, 2, 1], revealed: [6, 4, 3, 2, 1] } };
    const [hit] = canvasHits(isolatedWorkScene, stage, { x: 120, y: 60 }, null, 'root');
    expect(hit.owner).toBe('title');
    expect(hit.element.getAttribute('data-mh-layer')).toBe('title');
    expect(canvasHitInstances(isolatedWorkScene, stage, { x: 120, y: 60 }, null, document_)).toEqual(['title']);
    // An editable surface whose author disabled pointer events is picked through the revealed chain.
    payload.nodes.push(surface(7, 'drawn', false));
    store.apply(readMirror(payload));
    link.hits = { x: 120, y: 60, chains: { plain: [6, 4, 3, 2, 1], revealed: [7, 6, 4, 3, 2, 1] } };
    expect(canvasHitInstances(isolatedWorkScene, stage, { x: 120, y: 60 }, null, document_)).toEqual(['drawn', 'title']);
    // A hidden viewport frame hides its whole scene from picking.
    iframe.style.visibility = 'hidden';
    expect(canvasHits(isolatedWorkScene, stage, { x: 120, y: 60 }, null, 'root')).toEqual([]);
    unregister();
  });
  it('captures pointers in the runtime when the press started there', () => {
    const { stage, link, unregister } = frameLink();
    link.store.apply(readMirror(scenePayload()));
    stage.setPointerCapture = vi.fn(); stage.hasPointerCapture = vi.fn(() => false); stage.releasePointerCapture = vi.fn();
    link.pressed.add(7);
    isolatedWorkScene.pointerCapture(stage, 7, true);
    expect(link.capture).toHaveBeenCalledWith(7, true);
    expect(stage.setPointerCapture).not.toHaveBeenCalled();
    isolatedWorkScene.pointerCapture(stage, 8, true);
    expect(stage.setPointerCapture).toHaveBeenCalledWith(8);
    isolatedWorkScene.pointerCapture(stage, 7, false);
    expect(link.capture).toHaveBeenCalledWith(7, false);
    unregister();
  });
});

describe('createIsolatedWorkRuntime', () => {
  const Root = defineComponent({ id: 'root', parameters: { size: field.number({ label: 'Size', default: 10 }) }, component: () => null });
  const composition = defineComposition({ id: 'isolated', component: Root, width: 320, height: 180, duration: 2, fps: 30 });
  const schema = discoverComposition(composition), document_ = createCompositionDocument(schema);
  const options = { runtimeBase: 'https://preview.invalid/studio/token/', versionId: 'version', manifestSha256: 'a'.repeat(64), buildId: 'build', schema };

  function connect(iframe: HTMLIFrameElement) {
    const identity = Object.fromEntries(new URL(iframe.src).searchParams);
    delete identity.role;
    const posted = vi.spyOn(iframe.contentWindow!, 'postMessage');
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { ...identity, type: 'ready' } })); });
    const [message, , transfer] = posted.mock.calls[0] as unknown as [Record<string, unknown>, string, MessagePort[]];
    expect(message).toMatchObject({ type: 'connect', protocol: WORK_RUNTIME_PROTOCOL });
    const port = transfer[0], received: Record<string, unknown>[] = [];
    port.onmessage = event => { received.push(event.data); };
    return { port, identity, received, send: (data: Record<string, unknown>) => port.postMessage({ ...data, ...identity }) };
  }
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

  it('mounts a sandboxed runtime frame, validates receipts and relays input in host coordinates', async () => {
    const runtime = createIsolatedWorkRuntime(options);
    const ready = vi.fn(), failed = vi.fn();
    const view = render(<div data-testid="stage"><runtime.Viewport frame={{ document: document_, schema, time: 0.5 } as never} generation="1" buildId="build" draft={false} ready={ready} failed={failed} /></div>);
    const iframe = view.container.querySelector<HTMLIFrameElement>('iframe[data-mh-work-runtime="viewport"]')!;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    const url = new URL(iframe.src);
    expect(url.origin + url.pathname).toBe('https://preview.invalid/studio/token/studio/runtime.html');
    expect(url.searchParams.get('protocol')).toBe(WORK_RUNTIME_PROTOCOL);
    expect(url.searchParams.get('role')).toBe('viewport');
    const frame = connect(iframe);
    await settle();
    expect(frame.received.find(item => item.type === 'update')).toMatchObject({ input: { time: 0.5, generation: '1', draft: false } });
    // Malformed and foreign messages are ignored.
    frame.send({ type: 'presented', receipt: { buildId: 'build', generation: '1', revision: 0, time: 0.5, draft: false }, mirror: { nodes: [node(2, 1, 'div')] } });
    frame.port.postMessage({ type: 'presented', receipt: { buildId: 'build', generation: '1', revision: 0, time: 0.5, draft: false }, mirror: scenePayload() });
    await settle();
    expect(ready).not.toHaveBeenCalled();
    frame.send({ type: 'presented', receipt: { buildId: 'build', generation: '1', revision: document_.revision, time: 0.5, draft: false }, mirror: scenePayload() });
    await settle();
    expect(ready).toHaveBeenCalledWith({ buildId: 'build', generation: '1', revision: document_.revision, time: 0.5, draft: false });
    expect(iframe.style.opacity).toBe('1');
    const stage = view.getByTestId('stage');
    expect(runtime.scene.elements(stage, '[data-mh-layer]')).toHaveLength(1);
    iframe.getBoundingClientRect = () => new DOMRect(10, 20, 160, 90);
    Object.defineProperties(iframe, { offsetWidth: { value: 320 }, offsetHeight: { value: 180 } });
    const pointer = vi.fn((event: MouseEvent) => [event.type, event.clientX, event.clientY, event.shiftKey]);
    stage.addEventListener('pointerdown', pointer as never);
    frame.send({ type: 'event', event: { type: 'pointerdown', clientX: 100, clientY: 40, pointerId: 1, shiftKey: true }, hits: { plain: [4, 1], revealed: [4, 1] } });
    await settle();
    expect(pointer.mock.results[0]?.value).toEqual(['pointerdown', 60, 40, true]);
    document.elementsFromPoint = () => [iframe];
    expect(runtime.scene.hits(document, 60, 40)[0].getAttribute('data-mh-layer')).toBe('title');
    frame.send({ type: 'failed', message: 'x'.repeat(5000) });
    await settle();
    expect(failed.mock.calls[0][0]).toHaveLength(limits.message);
    view.unmount();
    await settle();
    expect(frame.received.at(-1)?.type).toBe('dispose');
    runtime.dispose();
  });

  it('reports an unresponsive runtime and recovers or restarts it', async () => {
    const statuses: string[] = [];
    const runtime = createIsolatedWorkRuntime({ ...options, heartbeatInterval: 10, heartbeatTimeout: 60, onStatus: status => statuses.push(status.state) });
    const view = render(<runtime.Viewport frame={{ document: document_, schema, time: 0 } as never} generation="1" buildId="build" draft={false} ready={() => {}} failed={() => {}} />);
    const first = view.container.querySelector('iframe')!;
    const frame = connect(first);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(runtime.status().state).toBe('unresponsive');
    expect(view.container.querySelector('[data-mh-work-runtime-status="unresponsive"]')).not.toBeNull();
    frame.send({ type: 'pong', id: 1 });
    await settle();
    expect(runtime.status().state).toBe('ready');
    expect(statuses).toEqual(['ready', 'unresponsive', 'ready']);
    act(() => runtime.restart());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
    const second = view.container.querySelector('iframe')!;
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
    view.unmount(); runtime.dispose();
  });

  it('serves author actions from a hidden worker frame and bounds the answer', async () => {
    const runtime = createIsolatedWorkRuntime(options);
    const result = runtime.evaluateAction(schema, document_, { instanceId: document_.rootInstanceId, time: 0, expectedRevision: document_.revision, action: 'grow' });
    const iframe = document.querySelector<HTMLIFrameElement>('iframe[data-mh-work-runtime="worker"]')!;
    expect(new URL(iframe.src).searchParams.get('role')).toBe('worker');
    const frame = connect(iframe);
    await settle();
    const request = frame.received.find(item => item.type === 'action')!;
    expect(request).toMatchObject({ document: { revision: document_.revision }, request: { action: 'grow' } });
    frame.send({ type: 'reply', id: request.id, ok: true, value: [{ type: 'edit', parameter: 'size', value: 20 }] });
    await expect(result).resolves.toEqual([{ type: 'edit', parameter: 'size', value: 20 }]);
    const tooMany = runtime.evaluateAction(schema, document_, { instanceId: document_.rootInstanceId, time: 0, expectedRevision: document_.revision, action: 'grow' });
    await settle();
    const second = frame.received.filter(item => item.type === 'action')[1];
    frame.send({ type: 'reply', id: second.id, ok: true, value: Array(200).fill({ type: 'edit' }) });
    await expect(tooMany).rejects.toThrow('operations');
    runtime.dispose();
  });

  it('does not deliver an old control response to the replacement frame after restart', async () => {
    const runtime = createIsolatedWorkRuntime({ ...options, restartDelay: 0 });
    let finish!: () => void;
    const commit = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const request = { instanceId: document_.rootInstanceId, control: 'size', time: 0, expectedBuildId: 'build', expectedRevision: document_.revision };
    const view = render(<>{runtime.renderControl(schema, document_, request, { commit, invoke: async () => {} })}</>);
    try {
      const first = connect(view.container.querySelector('iframe')!);
      await settle();
      first.send({ type: 'commit', id: 1, serial: first.received.find(item => item.type === 'render')!.serial, operations: [] });
      await settle();
      expect(commit).toHaveBeenCalledOnce();
      act(() => runtime.restart());
      await settle();
      const replacement = connect(view.container.querySelector('iframe')!);
      await settle();
      finish();
      await settle();
      expect(replacement.received.filter(item => item.type === 'result')).toEqual([]);
    } finally { view.unmount(); runtime.dispose(); }
  });

  it('fails pending thumbnails when their sandbox page never connects', async () => {
    vi.useFakeTimers();
    const runtime = createIsolatedWorkRuntime({ ...options, heartbeatInterval: 10, loadTimeout: 20 });
    const failed = vi.fn(), ready = vi.fn();
    const view = render(<runtime.SnapshotScene frame={{ document: document_, schema, time: 0 } as never} buildId="build" ready={ready} failed={failed}/>);
    try {
      await act(() => vi.advanceTimersByTimeAsync(40));
      expect(failed).toHaveBeenCalledOnce();
      expect(ready).not.toHaveBeenCalled();
    } finally { view.unmount(); runtime.dispose(); }
  });
});
