// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
const runtime = vi.hoisted(() => ({
  render: vi.fn(), unmount: vi.fn(), prepare: vi.fn(async () => {}), retain: vi.fn(), dispose: vi.fn(), frameDispose: vi.fn(async () => {}),
}));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: runtime.render, unmount: runtime.unmount }) }));
vi.mock('@motionharness/core/composition-surface', () => ({ CompositionSurface: () => null, captureCompositionSnapshot: vi.fn() }));
vi.mock('@motionharness/core/composition-resources', () => ({ createCompositionResources: () => ({ prepare: runtime.prepare, retain: runtime.retain, dispose: runtime.dispose }) }));
vi.mock('@motionharness/core/composition-frames', () => ({ createCompositionFrameScope: () => ({ dispose: runtime.frameDispose }) }));
vi.mock('@motionharness/core/composition-assets', () => ({ compositionAssetReferences: (document: any) => document.assets }));
import { mountCompositionHost } from '../node/composition-frame.js';

afterEach(() => { vi.clearAllMocks(); document.body.replaceChildren(); });
it('retains both buffers and pending preparation, then releases superseded assets without reloading the realm', async () => {
  const host = window as any;
  let bridge: any; host.__mhFrameConnect = (value: any) => { bridge = value; };
  document.body.innerHTML = '<div id="root"></div>';
  const schema = { fonts: [] };
  mountCompositionHost({ composition: {} as any, schema: schema as any, buildId: 'b' });
  const make = (name: string) => ({ document: { revision: 1, assets: [name] }, schema, buildId: 'b', generation: '1', draft: false, time: 0, pixelRatio: 1, source: { assets: [], assetUrl: () => '' } });
  const latest = () => runtime.render.mock.calls.at(-1)![0].props;
  const retained = () => runtime.retain.mock.calls.at(-1)![0];
  const a = make('a'), b = make('b'), c = make('c'), d = make('d');
  bridge.update(a); await vi.waitFor(() => expect(runtime.render).toHaveBeenCalledTimes(1));
  latest().retainedDocuments([a.document]);
  let finish!: () => void;
  runtime.prepare.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  bridge.update(b); bridge.update(c);
  await vi.waitFor(() => expect(runtime.render).toHaveBeenCalledTimes(2));
  latest().retainedDocuments([a.document, c.document]);
  expect(new Set(retained())).toEqual(new Set(['a', 'b', 'c']));
  finish(); await vi.waitFor(() => expect(new Set(retained())).toEqual(new Set(['a', 'c'])));
  expect(runtime.render).toHaveBeenCalledTimes(2);
  bridge.update(d); await vi.waitFor(() => expect(runtime.render).toHaveBeenCalledTimes(3));
  latest().retainedDocuments([c.document, d.document]);
  expect(new Set(retained())).toEqual(new Set(['c', 'd']));
  await bridge.dispose(); await bridge.dispose();
  expect(runtime.dispose).toHaveBeenCalledOnce(); expect(runtime.frameDispose).toHaveBeenCalledOnce();
});

it('protects an uncommitted render when the following resource request fails', async () => {
  const host = window as any; let bridge: any;
  host.__mhFrameConnect = (value: any) => { bridge = value; }; host.__mhFrameFailed = vi.fn();
  document.body.innerHTML = '<div id="root"></div>';
  const schema = { fonts: [] }; mountCompositionHost({ composition: {} as any, schema: schema as any, buildId: 'b' });
  const make = (name: string) => ({ document: { revision: 1, assets: [name] }, schema, buildId: 'b', generation: '1', draft: false, time: 0, pixelRatio: 1, source: { assets: [], assetUrl: () => '' } });
  const a = make('a'); bridge.update(a);
  await vi.waitFor(() => expect(runtime.render).toHaveBeenCalledOnce());
  // No layout-effect acknowledgement: React has not committed A yet.
  runtime.prepare.mockRejectedValueOnce(new Error('B failed')); bridge.update(make('b'));
  await vi.waitFor(() => expect(host.__mhFrameFailed).toHaveBeenCalled());
  expect(runtime.retain.mock.calls.at(-1)![0]).toContain('a');
  runtime.render.mock.calls[0][0].props.retainedDocuments([a.document]);
  expect(runtime.retain.mock.calls.at(-1)![0]).toContain('a');
  await bridge.dispose();
});

it('ignores resource preparation that completes after the frame is disposed', async () => {
  const host = window as any; let bridge: any;
  host.__mhFrameConnect = (value: any) => { bridge = value; }; host.__mhFrameFailed = vi.fn();
  document.body.innerHTML = '<div id="root"></div>';
  const schema = { fonts: [] };
  let finish!: () => void;
  runtime.prepare.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  mountCompositionHost({ composition: {} as any, schema: schema as any, buildId: 'b' });
  bridge.update({ document: { revision: 1, assets: [] }, schema, buildId: 'b', source: { assets: [], assetUrl: () => '' } });
  await bridge.dispose(); finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(runtime.render).not.toHaveBeenCalled(); expect(runtime.retain).not.toHaveBeenCalled();
  expect(host.__mhFrameFailed).not.toHaveBeenCalled();
  await expect(bridge.snapshot('root', 320, 200)).rejects.toMatchObject({ name: 'AbortError' });
  await bridge.dispose();
  expect(runtime.unmount).toHaveBeenCalledOnce(); expect(runtime.dispose).toHaveBeenCalledOnce();
});
