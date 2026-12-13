import { Suspense, startTransition, useLayoutEffect, useState, type ComponentProps, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ControlPanel, ControlGroup, basicSizeParameters, basicTransformParameters, defineComponent, field, type ComponentCommand, type ComponentControlProps, type ComponentDefinition } from "@motionharness/sdk";
import { applyCompositionBatch, type CompositionOperation } from "@motionharness/core/composition-commands";
import { setLocale } from "@motionharness/core/i18n";
import { ComponentEditorHost } from "../src/components/parameters/ComponentEditorHost.js";
import { parameterContextKey, resolveParameterDraft } from "../src/studio/parameter-draft.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { directRuntime } from './fixtures/work-runtime.js';
import { createTestComposition } from './helpers/composition.js';

type CommitFn = (commands: readonly ComponentCommand[]) => Promise<void>;
type HostProps = ComponentProps<typeof ComponentEditorHost>;

function setupHost(id: string, root: ComponentDefinition<any>, options: { duration?: number; width?: number; height?: number } & Partial<HostProps> = {}) {
  const { duration = 2, width = 100, height = 100, ...rest } = options;
  const { composition, schema, document } = createTestComposition({ id, root, width, height, duration });
  const command = vi.fn<HostProps['command']>(async () => {});
  const props: HostProps = { runtime: directRuntime(composition), schema, document, instanceId: document.rootInstanceId, buildId: 'a', time: 0, locked: false, command, ...rest };
  return { composition, schema, document, command, props };
}

function createGate() {
  let release!: () => void, resolved = false;
  const waiting = new Promise<void>(resolve => { release = () => { resolved = true; resolve(); }; });
  function Block({ active }: { active: boolean }) { if (active && !resolved) throw waiting; return null; }
  return { release, Block };
}

it("refuses retained callbacks after a new source/data version and permits the refreshed control", async () => {
  const callbacks: CommitFn[] = [];
  const Root = defineComponent({ id: "versioned", parameters: { value: field.number({ label: "值", default: 1 }) }, component: () => null, controls: { one: { label: "控件", parameters: ["value"], component: props => { callbacks.push(props.commit); return <span>Ready</span>; } } } });
  const { document, command, props } = setupHost("v", Root);
  const view = render(<ComponentEditorHost {...props} />), old = callbacks.at(-1)!;
  view.rerender(<ComponentEditorHost {...props} buildId="b" document={{ ...document, revision: 1 }} />);
  await expect(old([{ type: "edit", parameter: "value", value: 2 }])).rejects.toThrow(/版本已变化/);
  expect(command).not.toHaveBeenCalled();
  await callbacks.at(-1)!([{ type: "edit", parameter: "value", value: 3 }]);
  expect(command).toHaveBeenCalledOnce();
  expect(command.mock.calls[0]).toEqual(["component/control", expect.objectContaining({ expectedBuildId: "b", expectedRevision: 1 })]);
});

it("reports client-side scope rejection without sending data and remains usable", async () => {
  const Root = defineComponent({ id: "scoped", parameters: { allowed: field.number({ label: "可编辑", default: 1 }), other: field.number({ label: "其他", default: 1 }) }, component: () => null,
    controls: { one: { label: "受限控件", parameters: ["allowed"], component: ({ commit }) => <><button onClick={() => void commit([{ type: "edit", parameter: "other", value: 9 }]).catch(() => {})}>越界</button><button onClick={() => void commit([{ type: "edit", parameter: "allowed", value: 2 }]).catch(() => {})}>合法修改</button></> } } });
  const { command, props } = setupHost("scope", Root);
  render(<ComponentEditorHost {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "越界" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("unbound"));
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "合法修改" }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("mounts only the declared placement and rejects retained callbacks after unmount", async () => {
  let retained: CommitFn | undefined;
  const Root = defineComponent({ id: "placed", parameters: { value: field.number({ label: "值", default: 1 }) }, component: () => null, controls: {
    tool: { label: "工具", parameters: ["value"], placement: "toolbar", component: props => { retained = props.commit; return <span>Toolbar content</span>; } },
    overlay: { label: "覆盖", parameters: ["value"], placement: "overlay", component: () => <span>Overlay content</span> },
  } });
  const { command, props } = setupHost("placed", Root, { placement: "toolbar" });
  const view = render(<ComponentEditorHost {...props} />);
  expect(screen.getByText("Toolbar content")).toBeTruthy();
  expect(screen.queryByText("Overlay content")).toBeNull();
  view.unmount();
  await expect(retained!([{ type: "edit", parameter: "value", value: 2 }])).rejects.toThrow(/已卸载/);
  expect(command).not.toHaveBeenCalled();
});

it("binds custom commits and actions to the visible version and isolates a broken control", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Root = defineComponent({ id: "root", parameters: { amount: field.number({ label: "数量", default: 1 }) }, component: () => null,
    actions: { increment: { label: "增加", run: () => [{ type: "edit", parameter: "amount", value: 2 }] } },
    controls: { edit: { label: "数量控件", parameters: ["amount"], component: ({ commit }) => <button onClick={() => void commit([{ type: "edit", parameter: "amount", value: 3 }])}>设为三</button> }, broken: { label: "坏控件", parameters: ["amount"], component: () => { throw new Error("render failed"); } } } });
  const { document, command, props } = setupHost("controls", Root, { buildId: "build-a", time: 0.5 });
  render(<ComponentEditorHost {...props} />);
  expect(screen.getByRole("alert").textContent).toContain("render failed");
  fireEvent.click(screen.getByRole("button", { name: "设为三" }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  expect(command.mock.calls[0]).toEqual(["component/control", expect.objectContaining({ control: "edit", expectedBuildId: "build-a", expectedRevision: 0, operations: [expect.objectContaining({ type: "edit", value: 3, instanceId: document.rootInstanceId })] })]);
  await waitFor(() => expect(screen.getByRole("button", { name: "增加" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "增加" }));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(2));
  expect(command.mock.calls[1]).toEqual(["component/action", expect.objectContaining({ action: "increment", expectedBuildId: "build-a", expectedRevision: 0, time: 0.5 })]);
});

it("discovers a standard panel and uses the same versioned scoped command port", async () => {
  const Root = defineComponent({ id: "standard", parameters: { amount: field.number({ label: "Amount", default: 1 }) }, component: () => null, controls: {
    main: { label: "Simple controls", placement: "standard", parameters: ["amount"], component: ({ commit }) => <button onClick={() => void commit([{ type: "edit", parameter: "amount", value: 4 }])}>Apply standard value</button> },
    inspector: { label: "Advanced controls", parameters: ["amount"], component: () => <span>Advanced only</span> },
  } });
  const { schema, command, props } = setupHost("standard", Root, { buildId: "standard-build", time: 0.5, placement: "standard" });
  expect(schema.components.standard.controls?.main.placement).toBe('standard');
  render(<ComponentEditorHost {...props} />);
  expect(screen.queryByText('Advanced only')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Apply standard value' }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  expect(command.mock.calls[0]).toEqual(['component/control', expect.objectContaining({ control: 'main', expectedBuildId: 'standard-build', expectedRevision: 0, operations: [expect.objectContaining({ parameter: 'amount', value: 4, time: 0.5 })] })]);
});

it("rejects callbacks retained across a seek without requiring a document revision change", async () => {
  const callbacks: CommitFn[] = [];
  const Root = defineComponent({ id: 'seek-control', parameters: { value: field.number({ label: 'Value', default: 0, animatable: true }) }, controls: { editor: { label: 'Editor', parameters: ['value'], component: props => { callbacks.push(props.commit); return <span>Ready</span>; } } }, component: () => null });
  const { command, props } = setupHost('seek', Root, { duration: 3 });
  const view = render(<ComponentEditorHost {...props} />), old = callbacks.at(-1)!;
  view.rerender(<ComponentEditorHost {...props} time={1} />);
  await expect(old([{ type: 'edit', parameter: 'value', value: 2 }])).rejects.toThrow(/播放时间/);
  expect(command).not.toHaveBeenCalled();
  await callbacks.at(-1)!([{ type: 'edit', parameter: 'value', value: 3 }]);
  expect(command).toHaveBeenCalledExactlyOnceWith('component/control', expect.objectContaining({ time: 1, expectedRevision: 0 }));
});

it("switches standard control chrome and decorative captions without translating authored values", () => {
  setLocale('en');
  const Root = defineComponent({ id: "localized-standard", parameters: { title: field.text({ label: "Title", default: "我的作品" }) }, component: () => null, controls: {
    standard: { label: "快速编辑", placement: "standard", parameters: ["title"], component: ({ locale, values }) => <><span>{locale === 'en' ? 'Opening' : '开场'}</span><span>{values.title}</span></> },
  } });
  const { props } = setupHost("localized", Root, { buildId: "localized", placement: "standard" });
  const { container } = render(<ComponentEditorHost {...props} />);
  const heading = () => container.querySelector('.studio-standard-heading')!;
  expect(screen.getByRole('region', { name: 'Quick edit' })).toBeTruthy();
  expect(heading().querySelector('strong')?.textContent).toBe('Quick edit');
  expect(heading().querySelector('small')?.textContent).toBe('快速编辑');
  expect(heading().querySelector('small')?.lang).toBe('zh-CN');
  expect(screen.getByText('Opening')).toBeTruthy();
  expect(screen.getByText('我的作品')).toBeTruthy();
  act(() => setLocale('zh-CN'));
  expect(heading().querySelector('strong')?.textContent).toBe('快速编辑');
  expect(heading().querySelector('small')?.textContent).toBe('Quick edit');
  expect(screen.getByText('开场')).toBeTruthy();
  expect(screen.getByText('我的作品')).toBeTruthy();
});

it("keeps standard native fields localized and routes edits and resets through the bound control", async () => {
  setLocale('en');
  const Root = defineComponent({ id: 'native-standard', parameters: { title: field.text({ label: '标题', labelTranslations: { en: 'Title' }, default: '原始标题' }) }, component: () => null, controls: {
    standard: { label: '快速编辑', placement: 'standard', parameters: ['title'], component: ({ instanceId, renderField }) => <>{renderField({ $instance: instanceId }, 'title')}</> },
  } });
  const { document, command, props } = setupHost('native-standard', Root, { buildId: 'native-fields', time: 0.5, placement: 'standard' });
  render(<ComponentEditorHost {...props} />);
  const input = screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
  expect(input.value).toBe('原始标题');
  fireEvent.focus(input); fireEvent.change(input, { target: { value: 'Edited' } }); fireEvent.blur(input);
  await waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith('component/control', expect.objectContaining({ control: 'standard', expectedBuildId: 'native-fields', expectedRevision: 0, time: 0.5, operations: [expect.objectContaining({ type: 'edit', instanceId: document.rootInstanceId, parameter: 'title', value: 'Edited', time: 0.5 })] })));
  const reset = screen.getByRole('button', { name: 'Reset Title' });
  await waitFor(() => expect(reset.hasAttribute('disabled')).toBe(false));
  fireEvent.click(reset);
  await waitFor(() => expect(command).toHaveBeenLastCalledWith('component/control', expect.objectContaining({ control: 'standard', expectedBuildId: 'native-fields', expectedRevision: 0, time: 0.5, operations: [{ type: 'reset', parameters: [{ instanceId: document.rootInstanceId, parameter: 'title' }] }] })));
});

it('reuses controls for a presentation-only parent update while routing writes to the current host', async () => {
  const renderControl = vi.fn();
  const Root = defineComponent({ id: 'stable-control', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: props => { renderControl(props.time); return <button onClick={() => void props.commit([{ type: 'edit', parameter: 'value', value: 2 }])}>Change</button>; } } } });
  const original = vi.fn(async () => {}), current = vi.fn(async () => {});
  const { props } = setupHost('stable-control', Root, { command: original });
  const view = render(<ComponentEditorHost {...props} />);
  view.rerender(<ComponentEditorHost {...props} command={current} />);
  expect(renderControl).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  await waitFor(() => expect(current).toHaveBeenCalledOnce());
  expect(original).not.toHaveBeenCalled();
  view.rerender(<ComponentEditorHost {...props} time={1} command={current} />);
  expect(renderControl).toHaveBeenLastCalledWith(1);
});

it('rejects a retained asset replacement after the bound document changes', async () => {
  const replacements: Array<(file: File) => Promise<void>> = [];
  const asset = { $asset: 'a'.repeat(64), kind: 'image' as const, name: 'image.png' };
  const Root = defineComponent({ id: 'asset-control', parameters: { image: field.asset({ label: 'Image', accept: ['image'], default: asset }) }, component: () => null, controls: { one: { label: 'Assets', parameters: ['image'], component: ({ instanceId, renderField }) => {
    const node = renderField({ $instance: instanceId }, 'image') as ReactElement<any>;
    replacements.push(node.props.assetEditor.props.onReplace); return node;
  } } } });
  const replaceAsset = vi.fn(async () => {});
  const { document, props } = setupHost('assets', Root, { read: async <T,>() => ({ items: [] } as T), assetPreview: () => new Promise<any>(() => {}), replaceAsset });
  const view = render(<ComponentEditorHost {...props} />, { wrapper: StudioThemeProvider }), old = replacements.at(-1)!;
  expect(screen.queryByText(/自定义控件无法显示/)).toBeNull();
  view.rerender(<ComponentEditorHost {...props} document={{ ...document, revision: 1 }} />);
  await expect(old(new File(['x'], 'new.png'))).rejects.toThrow(/版本已变化/);
  expect(replaceAsset).not.toHaveBeenCalled();
  await replacements.at(-1)!(new File(['x'], 'current.png'));
  expect(replaceAsset).toHaveBeenCalledOnce();
});

it('keeps the visible command port while a replacement render suspends, then publishes it on commit', async () => {
  const Root = defineComponent({ id: 'suspended-port', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: ({ commit }) => <button onClick={() => void commit([{ type: 'edit', parameter: 'value', value: 2 }]).catch(() => {})}>Apply visible control</button> } } });
  const original = vi.fn(async () => {}), next = vi.fn(async () => {}), { props } = setupHost('suspended-port', Root, { command: original });
  const { release, Block } = createGate();
  let update!: (next: boolean) => void;
  function App() { const [changed, setChanged] = useState(false); update = setChanged; return <Suspense fallback="Waiting for control"><ComponentEditorHost {...props} command={changed ? next : original} /><Block active={changed} /></Suspense>; }
  render(<App />);
  await act(async () => { startTransition(() => update(true)); });
  expect(screen.queryByText('Waiting for control')).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply visible control' })); });
  expect(original).toHaveBeenCalledOnce(); expect(next).not.toHaveBeenCalled();
  await act(async () => release());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply visible control' })); });
  expect(next).toHaveBeenCalledOnce(); expect(original).toHaveBeenCalledOnce();
});

it('keeps the visible version and lock until a suspended update commits', async () => {
  const callbacks: CommitFn[] = [];
  const Root = defineComponent({ id: 'suspended-version', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: ({ commit }) => { callbacks.push(commit); return <span>Versioned control</span>; } } } });
  const { document, command, props } = setupHost('suspended-version', Root), nextDocument = { ...document, revision: 1 };
  const { release, Block } = createGate();
  let update!: (next: boolean) => void;
  function App() { const [changed, setChanged] = useState(false); update = setChanged; return <Suspense fallback="Waiting for version"><ComponentEditorHost {...props} document={changed ? nextDocument : document} buildId={changed ? 'b' : 'a'} time={changed ? 1 : 0} locked={changed} /><Block active={changed} /></Suspense>; }
  render(<App />);
  const visible = callbacks.at(-1)!, operations = [{ type: 'edit', parameter: 'value', value: 2 }] as const;
  await act(async () => { startTransition(() => update(true)); });
  expect(screen.queryByText('Waiting for version')).toBeNull();
  await act(async () => { await visible(operations); });
  expect(command).toHaveBeenCalledExactlyOnceWith('component/control', expect.objectContaining({ expectedBuildId: 'a', expectedRevision: 0, time: 0 }));
  await act(async () => release());
  await act(async () => { await expect(visible(operations)).rejects.toThrow(/版本已变化/); });
  await act(async () => { await expect(callbacks.at(-1)!(operations)).rejects.toThrow(/当前无法编辑/); });
  expect(command).toHaveBeenCalledOnce();
});

it('does not overwrite an accepted write lock with a render whose pending state is still false', async () => {
  let retained!: CommitFn, finish!: () => void, update!: (next: boolean) => void, refresh!: () => void;
  const Root = defineComponent({ id: 'pending-write', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: ({ commit }) => { retained = commit; return <span>Pending control</span>; } } } });
  const command = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const { props } = setupHost('pending-write', Root, { command }), { release, Block } = createGate();
  function App() { const [changed, setChanged] = useState(false), [tick, setTick] = useState(0); update = setChanged; refresh = () => setTick(v => v + 1); return <Suspense fallback="Waiting for write"><span>{tick}</span><ComponentEditorHost {...props} /><Block active={changed} /></Suspense>; }
  render(<App />);
  const operations = [{ type: 'edit', parameter: 'value', value: 2 }] as const;
  let write!: Promise<void>, duplicateError: unknown;
  await act(async () => { startTransition(() => { write = retained(operations); update(true); }); });
  expect(command).toHaveBeenCalledOnce();
  await act(async () => { flushSync(() => refresh()); void retained(operations).catch(cause => { duplicateError = cause; }); });
  expect(command).toHaveBeenCalledOnce(); expect(String(duplicateError)).toContain('当前无法编辑');
  await act(async () => { finish(); await write; release(); });
  await act(async () => { write = retained(operations); });
  expect(command).toHaveBeenCalledTimes(2);
  await act(async () => { finish(); await write; });
});

it('accepts child layout effect writes on mount and routes update effects to the committed version and port', async () => {
  const failures: unknown[] = [];
  const Root = defineComponent({ id: 'layout-write', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: ({ projectTime, commit }) => {
      useLayoutEffect(() => { void commit([{ type: 'edit', parameter: 'value', value: projectTime + 2 }]).catch(cause => failures.push(cause)); }, [projectTime]);
      return <span>Layout control</span>;
    } } } });
  const original = vi.fn(async () => {}), next = vi.fn(async () => {});
  const { document, props } = setupHost('layout-write', Root, { command: original });
  const view = render(<ComponentEditorHost {...props} />);
  await act(async () => {});
  expect(original).toHaveBeenCalledExactlyOnceWith('component/control', expect.objectContaining({ expectedBuildId: 'a', expectedRevision: 0, time: 0 }));
  view.rerender(<ComponentEditorHost {...props} command={next} time={1} buildId="b" document={{ ...document, revision: 1 }} />);
  await act(async () => {});
  expect(next).toHaveBeenCalledExactlyOnceWith('component/control', expect.objectContaining({ expectedBuildId: 'b', expectedRevision: 1, time: 1 }));
  expect(original).toHaveBeenCalledOnce(); expect(failures).toEqual([]);
});

it('routes native asset ports invoked in child layout effects after the host snapshot commits', async () => {
  const failures: unknown[] = [], asset = { $asset: 'b'.repeat(64), kind: 'image' as const, name: 'image.png' }, file = new File(['x'], 'replacement.png');
  const Root = defineComponent({ id: 'layout-asset', parameters: { image: field.asset({ label: 'Image', accept: ['image'], default: asset }) }, component: () => null,
    controls: { one: { label: 'Assets', parameters: ['image'], component: ({ instanceId, projectTime, renderField }) => {
      const node = renderField({ $instance: instanceId }, 'image') as ReactElement<any>, ports = node.props.assetEditor.props;
      useLayoutEffect(() => { void Promise.all([ports.read('assets/catalog'), ports.preview(asset.$asset, new AbortController().signal), ports.onReplace(file)]).catch(cause => failures.push(cause)); }, [projectTime]);
      return <span>Asset effect</span>;
    } } } });
  const makePorts = () => ({ read: vi.fn(async (_path: string) => ({ items: [] })), assetPreview: vi.fn(async () => ({} as import('../src/components/assets/types.js').AssetInfo)), replaceAsset: vi.fn(async () => {}) });
  const original = makePorts(), next = makePorts();
  const { document, props } = setupHost('layout-asset', Root);
  const view = render(<ComponentEditorHost {...props} {...original} read={async <T,>(path: string) => original.read(path) as Promise<T>} />);
  await act(async () => {});
  for (const port of Object.values(original)) expect(port).toHaveBeenCalledOnce();
  view.rerender(<ComponentEditorHost {...props} {...next} read={async <T,>(path: string) => next.read(path) as Promise<T>} time={1} buildId="b" document={{ ...document, revision: 1 }} />);
  await act(async () => {});
  for (const port of Object.values(next)) expect(port).toHaveBeenCalledOnce();
  for (const port of Object.values(original)) expect(port).toHaveBeenCalledOnce();
  expect(failures).toEqual([]);
});

it('accepts only one of two writes queued in the same turn and releases the lock when it settles', async () => {
  let retained!: CommitFn, finish!: () => void;
  const Root = defineComponent({ id: 'queued-writes', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: ({ commit }) => { retained = commit; return <span>Queued control</span>; } } } });
  const command = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const { props } = setupHost('queued-writes', Root, { command });
  render(<ComponentEditorHost {...props} />);
  const operations = [{ type: 'edit', parameter: 'value', value: 2 }] as const;
  let first!: Promise<void>, next!: Promise<void>;
  await act(async () => { first = retained(operations); await expect(retained(operations)).rejects.toThrow(/当前无法编辑/); });
  expect(command).toHaveBeenCalledOnce();
  await act(async () => { finish(); await first; });
  await act(async () => { next = retained(operations); });
  expect(command).toHaveBeenCalledTimes(2);
  await act(async () => { finish(); await next; });
});

for (const change of ['unmount', 'revision', 'time'] as const) it(`rejects a queued write if ${change} changes before dispatch without rebinding it`, async () => {
  let retained!: CommitFn;
  const Root = defineComponent({ id: 'queued-context', parameters: { value: field.number({ label: 'Value', default: 1 }) }, component: () => null,
    controls: { one: { label: 'Control', parameters: ['value'], component: ({ commit }) => { retained = commit; return <span>Queued context</span>; } } } });
  const { document, command, props } = setupHost('queued-context', Root), view = render(<ComponentEditorHost {...props} />);
  await act(async () => {
    const write = retained([{ type: 'edit', parameter: 'value', value: 2 }]);
    flushSync(() => { if (change === 'unmount') view.unmount(); else view.rerender(<ComponentEditorHost {...props} time={change === 'time' ? 1 : 0} document={change === 'revision' ? { ...document, revision: 1 } : document} />); });
    await expect(write).rejects.toThrow(change === 'unmount' ? /已卸载/ : change === 'revision' ? /版本已变化/ : /播放时间已变化/);
  });
  expect(command).not.toHaveBeenCalled();
});

it("previews standard sliders before release, cancels drafts, and commits only once", async () => {
  const Root = defineComponent({ id: "live-standard", parameters: { yaw: field.number({ label: "Yaw", default: 0, min: -10, max: 10, step: 0.25 }) }, component: () => null,
    controls: { main: { label: "View", placement: "standard", parameters: ["yaw"], component: ({ instanceId, renderField }) => <>{renderField({ $instance: instanceId }, "yaw")}</> } } });
  let previewDocument: ReturnType<typeof resolveParameterDraft>;
  const onFieldStart = vi.fn();
  const { schema, document, command, props } = setupHost("live-standard", Root, { placement: "standard", onFieldStart });
  const onFieldPreview = vi.fn((instanceId: string, parameter: string, value: unknown) => {
    previewDocument = resolveParameterDraft(document, schema, "a", 0, value === undefined ? null : { instanceId, parameter, value, contextKey: parameterContextKey(document, schema, "a", 0, instanceId, parameter) });
  });
  render(<ComponentEditorHost {...props} onFieldPreview={onFieldPreview} />);
  const slider = screen.getByRole("slider");
  fireEvent.pointerDown(slider); fireEvent.change(slider, { target: { value: "2.5" } });
  expect(onFieldStart).toHaveBeenCalled();
  expect(previewDocument?.instances[document.rootInstanceId].values.yaw).toBe(2.5);
  expect(document.instances[document.rootInstanceId].values.yaw).toBe(0);
  expect(onFieldPreview).toHaveBeenLastCalledWith(document.rootInstanceId, "yaw", 2.5);
  expect(command).not.toHaveBeenCalled();
  fireEvent.pointerCancel(slider);
  expect(previewDocument).toBeUndefined();
  expect(onFieldPreview).toHaveBeenLastCalledWith(document.rootInstanceId, "yaw", undefined);
  expect(command).not.toHaveBeenCalled();
  fireEvent.pointerDown(slider); fireEvent.change(slider, { target: { value: "5" } });
  expect(onFieldPreview).toHaveBeenLastCalledWith(document.rootInstanceId, "yaw", 5);
  expect(command).not.toHaveBeenCalled();
  fireEvent.pointerUp(slider);
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  expect(command.mock.calls[0]).toEqual(["component/control", expect.objectContaining({ operations: [expect.objectContaining({ parameter: "yaw", value: 5 })] })]);
  await waitFor(() => expect(onFieldPreview).toHaveBeenLastCalledWith(document.rootInstanceId, "yaw", undefined));
});

it("preserves native fields and author UI state across saved revisions while retrying failed controls", () => {
  let mounts = 0, broken = true;
  function Panel({ instanceId, renderField }: ComponentControlProps<any>) {
    const [expanded, setExpanded] = useState(false);
    useLayoutEffect(() => { mounts++; }, []);
    return <><button onClick={() => setExpanded(!expanded)}>Toggle details</button>{expanded && <span>Details remain open</span>}{renderField({ $instance: instanceId }, "yaw")}</>;
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Root = defineComponent({ id: "stable-controls", parameters: { yaw: field.number({ label: "Yaw", default: 0 }) }, component: () => null, controls: {
    main: { label: "View", parameters: ["yaw"], component: Panel },
    retry: { label: "Retry", parameters: [], component: () => { if (broken) throw new Error("retry me"); return <span>Recovered</span>; } },
  } });
  const { document, props } = setupHost("stable-controls", Root);
  const view = render(<ComponentEditorHost {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Toggle details" }));
  const input = screen.getByRole("spinbutton", { name: "Yaw" });
  broken = false;
  view.rerender(<ComponentEditorHost {...props} document={{ ...document, revision: 1 }} />);
  expect(screen.getByRole("spinbutton", { name: "Yaw" })).toBe(input);
  expect(screen.getByText("Details remain open")).toBeTruthy();
  expect(mounts).toBe(1);
  expect(screen.getByText("Recovered")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

for (const parameter of ["width", "height"] as const) for (const bothBound of [false, true]) {
  it(`matches scoped ${parameter} preview to the saved edit with aspect lock (both bound: ${bothBound})`, async () => {
    const Root = defineComponent({ id: "scoped-size", parameters: { ...basicTransformParameters(), ...basicSizeParameters(200, 100) }, component: () => null,
      controls: { main: { label: "Size", placement: "standard", parameters: bothBound ? ["width", "height"] : [parameter], component: ({ instanceId, renderField }) => <>{renderField({ $instance: instanceId }, parameter)}</> } } });
    const { schema, document, props } = setupHost("scoped-size", Root, { width: 800, height: 450, placement: "standard" });
    const id = document.rootInstanceId;
    document.instances[id].values.aspectLocked = true;
    let preview: ReturnType<typeof resolveParameterDraft>, saved: typeof document | undefined;
    const command = vi.fn(async (route: string, change: Record<string, unknown>) => {
      expect(route).toBe("component/control");
      const operations = change.operations as CompositionOperation[];
      expect(operations).toHaveLength(1);
      expect(operations[0]).toMatchObject({ type: "edit", instanceId: id, parameter });
      saved = applyCompositionBatch(document, schema, { operations, expectedRevision: document.revision });
    });
    const view = render(<ComponentEditorHost {...props} command={command}
      onFieldPreview={(instanceId, name, value) => { preview = resolveParameterDraft(document, schema, "a", 0, value === undefined ? null : { instanceId, parameter: name, value, singleParameter: true, contextKey: parameterContextKey(document, schema, "a", 0, instanceId, name) }); }} />);
    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.focus(input); fireEvent.change(input, { target: { value: parameter === "width" ? "300" : "150" } });
    const expected = parameter === "width" ? { width: 300, height: 100 } : { width: 200, height: 150 };
    expect(preview?.instances[id].values).toMatchObject(expected);
    expect(command).not.toHaveBeenCalled();
    const previewValues = preview!.instances[id].values;
    fireEvent.blur(input);
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved!.instances[id].values).toEqual(previewValues);
    expect(document.instances[id].values).toMatchObject({ width: 200, height: 100, aspectLocked: true });
    view.rerender(<ComponentEditorHost {...props} command={command} document={saved!} />);
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe(String(expected[parameter]));
  });
}

it("keeps standard groups collapsed after edits and resets linked native fields together", async () => {
  const Root = defineComponent({ id: "grouped", parameters: { a: field.number({ label: "A", default: 1 }), b: field.number({ label: "B", default: 2 }) }, component: () => null, controls: { standard: { label: "Controls", placement: "standard", parameters: ["a", "b"], component: props => <ControlPanel><ControlGroup label="Grouped">{props.renderField({ $instance: props.instanceId }, "a", { label: "Linked amount", linked: [{ reference: { $instance: props.instanceId }, parameter: "b" }] })}</ControlGroup></ControlPanel> } } });
  const { document, command, props } = setupHost("groups", Root, { placement: "standard" });
  const view = render(<ComponentEditorHost {...props} />, { wrapper: StudioThemeProvider });
  const group = screen.getByText('Grouped').closest('details')!;
  expect(group.open).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '重置Linked amount' }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  expect(command.mock.calls[0]).toEqual(['component/control', expect.objectContaining({ operations: [{ type: 'reset', parameters: [{ instanceId: document.rootInstanceId, parameter: 'a' }, { instanceId: document.rootInstanceId, parameter: 'b' }] }] })]);
  group.open = false; fireEvent(group, new Event('toggle'));
  view.rerender(<ComponentEditorHost {...props} document={{ ...document, revision: 1 }} />);
  expect(screen.getByText('Grouped').closest('details')!.open).toBe(false);
});

it("finishes a focused field before navigating to PRO and rejects stale source callbacks", async () => {
  const navigations: Array<(ref: any, parameter?: string) => Promise<void>> = [];
  const Root = defineComponent({ id: "pro-link", parameters: { value: field.text({ label: "Text", default: "before" }) }, component: () => null, controls: { standard: { label: "Controls", placement: "standard", parameters: ["value"], component: props => { navigations.push(props.openPro); return <ControlGroup label="Text" proTargets={[{ label: 'Text', reference: { $instance: props.instanceId }, parameter: 'value' }]} onOpenPro={props.openPro}>{props.renderField({ $instance: props.instanceId }, 'value')}</ControlGroup>; } } } });
  let finish!: () => void;
  const command = vi.fn(async () => new Promise<void>(resolve => { finish = resolve; })), onOpenPro = vi.fn();
  const { document, props } = setupHost("pro-link", Root, { placement: "standard", command, onOpenPro });
  const view = render(<ComponentEditorHost {...props} />, { wrapper: StudioThemeProvider }), retained = navigations.at(-1)!;
  const input = screen.getByRole('textbox', { name: 'Text' });
  act(() => input.focus()); fireEvent.change(input, { target: { value: 'after' } });
  fireEvent.click(screen.getByRole('button', { name: 'PRO ↗ · Text' }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce()); expect(onOpenPro).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(onOpenPro).toHaveBeenCalledWith({ instanceId: document.rootInstanceId, parameter: 'value' }));
  expect(command.mock.calls[0]).toEqual(['component/control', expect.objectContaining({ operations: [expect.objectContaining({ value: 'after' })] })]);
  view.rerender(<ComponentEditorHost {...props} buildId="b" />);
  await expect(retained({ $instance: document.rootInstanceId }, 'value')).rejects.toThrow(/来源已变化/);
  expect(onOpenPro).toHaveBeenCalledOnce();
});

it("keeps invalid numeric input in Standard instead of navigating away", async () => {
  const Root = defineComponent({ id: "pro-invalid", parameters: { value: field.number({ label: "Number", default: 1 }) }, component: () => null, controls: { standard: { label: "Controls", placement: "standard", parameters: ["value"], component: props => <ControlGroup label="Number" proTargets={[{ label: 'Number', reference: { $instance: props.instanceId }, parameter: 'value' }]} onOpenPro={props.openPro}>{props.renderField({ $instance: props.instanceId }, 'value')}</ControlGroup> } } });
  const onOpenPro = vi.fn(), { command, props } = setupHost("pro-invalid", Root, { placement: "standard", onOpenPro });
  render(<ComponentEditorHost {...props} />, { wrapper: StudioThemeProvider });
  const input = screen.getByRole('spinbutton', { name: 'Number' });
  act(() => input.focus()); fireEvent.change(input, { target: { value: 'bad' } });
  fireEvent.click(screen.getByRole('button', { name: 'PRO ↗ · Number' }));
  await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
  expect(onOpenPro).not.toHaveBeenCalled(); expect(command).not.toHaveBeenCalled();
});
