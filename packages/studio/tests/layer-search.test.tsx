// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineAudioComponent, defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { instanceTree } from '../src/studio/instance-tree.js';
import { emptyLayerSearch, searchLayers, type LayerSearchFilter } from '../src/studio/layer-search.js';
import { LayerTree } from '../src/components/layers/LayerTree.js';
import { CompositionTimeline } from '../src/studio/CompositionTimeline.js';
import { createTimelineState } from '../src/studio/timeline.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { preservesKeyframeSelection } from '../src/studio/keyframe-interaction.js';

function fixture() {
  const Shape = defineComponent({ id: 'TailShape', parameters: {
    opacity: field.number({ label: '透明度', default: 1, animatable: true, defaultAnimation: { keyframes: [{ time: 1, value: .5 }] } }),
    x: field.number({ label: '横坐标', default: 0, animatable: true, defaultAnimation: { keyframes: [{ time: 2, value: 20 }] } }),
  }, component: () => null });
  const Group = defineComponent({ id: 'cat-group', parameters: { tail: field.component({ label: '猫的尾巴', component: Shape }), other: field.component({ label: '胡须', component: Shape }) }, component: () => null });
  const Sound = defineAudioComponent({ id: 'sound', asset: { $asset: 'a'.repeat(64), kind: 'audio', name: 'music.wav' } });
  const Root = defineComponent({ id: 'scene', parameters: {
    group: field.component({ label: '角色组', component: Group, timing: { start: 1, duration: 3 } }),
    sound: field.component({ label: '配乐', component: Sound }),
  }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: '查找工程', component: Root, width: 100, height: 100, duration: 6, fps: 30 }));
  const document = createCompositionDocument(schema), tree = instanceTree(document, schema);
  const group = tree.children[0], tail = group.children[0], other = group.children[1], sound = tree.children[1];
  return { schema, document, tree, group, tail, other, sound };
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'])
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: vi.fn(() => false) });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('finds names, component names and IDs, keeping only matching layers and ancestor context without editing data', () => {
  const f = fixture(), before = structuredClone(f.document);
  const find = (query: string) => searchLayers(f.document, f.schema, f.tree, { ...emptyLayerSearch, query }, [], 0);
  expect([...find('尾巴').matches]).toEqual([f.tail.id]);
  expect([...find('尾巴').included]).toEqual([f.tail.id, f.tree.id, f.group.id]);
  expect([...find(' ｔａｉｌｓｈａｐｅ ').matches]).toEqual([f.tail.id, f.other.id]);
  expect([...find(f.tail.id).matches]).toContain(f.tail.id);
  expect(find('missing').count).toBe(0);
  expect(f.document).toEqual(before);
});

it('combines scope, types, authored keyframes and states and respects parent clipping', () => {
  const f = fixture();
  f.document.instances[f.tail.id].visible = false;
  const find = (filter: Partial<LayerSearchFilter>, time = 2) => searchLayers(f.document, f.schema, f.tree, { ...emptyLayerSearch, ...filter }, [f.tail.id], time);
  expect([...find({ groupId: f.group.id, keys: 'with', state: 'hidden', currentTime: true }).matches]).toEqual([f.tail.id]);
  expect([...find({ keys: 'with', state: 'selected' }).matches]).toEqual([f.tail.id]);
  expect([...find({ kind: 'audio', keys: 'without' }).matches]).toEqual([f.sound.id]);
  expect([...find({ kind: 'group' }).matches]).toEqual([f.group.id]);
  expect(find({ query: '尾巴', currentTime: true }, .5).count).toBe(0);
  expect(find({ query: '尾巴', currentTime: true }, 4).count).toBe(0);
  f.document.instances[f.tail.id].tracks.opacity.keyframes[0].time = 20;
  f.document.instances[f.tail.id].tracks.x.keyframes[0].time = 21;
  const changed = structuredClone(f.document);
  expect(searchLayers(changed, f.schema, instanceTree(changed, f.schema), { ...emptyLayerSearch, query: '尾巴', keys: 'with' }, [], 0).matches.has(f.tail.id)).toBe(true);
});

it('matches animated properties without turning every property of the layer into a hit', () => {
  const f = fixture();
  const result = searchLayers(f.document, f.schema, f.tree, { ...emptyLayerSearch, query: '尾巴 透明度' }, [], 0, true);
  expect([...result.matches]).toEqual([f.tail.id]);
  expect([...result.propertyMatches.get(f.tail.id)!]).toHaveLength(1);
  expect([...result.propertyMatches.get(f.tail.id)!][0]).toContain('opacity');
});

it('reveals collapsed unchecked layers in both layer views, restoring collapse and preserving membership', () => {
  const f = fixture(), display = vi.fn(), select = vi.fn(), commit = vi.fn(async () => {});
  render(<LayerTree document={f.document} schema={f.schema} selected={[]} select={select} locked={false} commit={commit}
    hiddenTimelineInstances={[f.tail.id]} onTimelineDisplay={display}/>, { wrapper: StudioThemeProvider });
  fireEvent.click(screen.getByRole('button', { name: '折叠角色组' }));
  expect(screen.queryByRole('button', { name: '猫的尾巴' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '搜索图层' }));
  const input = screen.getByRole('textbox', { name: '搜索图层名称' });
  fireEvent.change(input, { target: { value: '尾巴' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByRole('button', { name: '猫的尾巴' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '胡须' })).toBeNull();
  expect(screen.getByRole('checkbox', { name: '在时间线显示猫的尾巴' }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: '预览图显示图层' }));
  expect(within(screen.getByRole('region', { name: '图层预览' })).getByRole('button', { name: '猫的尾巴' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '列表显示图层' }));
  fireEvent.click(screen.getByRole('button', { name: '搜索图层' }));
  fireEvent.click(screen.getByRole('button', { name: '清除全部条件' }));
  expect(screen.queryByRole('button', { name: '猫的尾巴' })).toBeNull();
  expect(screen.getByRole('button', { name: '展开角色组' })).toBeTruthy();
  expect(display).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled();
});

it('temporarily reveals and edits an unchecked timeline layer; only the compact add action changes membership', async () => {
  const f = fixture(), display = vi.fn(), move = vi.fn(async () => {}), selectedKey = vi.fn(), seek = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, left: 0, y: 0, top: 0, right: 500, bottom: 32, width: 500, height: 32, toJSON: () => ({}) });
  function Harness() {
    const [hidden, setHidden] = useState([f.tail.id]), [selected, setSelected] = useState<string[]>([]);
    return <CompositionTimeline document={f.document} schema={f.schema} time={0} seek={seek} move={move} selectKey={selectedKey}
      view={createTimelineState({ duration: 6, fps: 30, width: 500, pixelsPerSecond: 100 })}
      selectedInstances={selected} selectInstance={id => setSelected([id])} hiddenInstances={hidden}
      onTimelineDisplay={(id, visible) => { display(id, visible); setHidden(ids => ids.filter(value => value !== id)); }}/>
  }
  render(<Harness/>, { wrapper: StudioThemeProvider });
  expect(screen.queryByRole('button', { name: '选择猫的尾巴' })).toBeNull();
  const search = () => fireEvent.click(screen.getByRole('button', { name: '搜索图层' }));
  const query = () => screen.getByRole('textbox', { name: '搜索图层或属性' });
  search(); fireEvent.change(query(), { target: { value: '尾巴' } }); fireEvent.keyDown(query(), { key: 'Enter' });
  const add = screen.getByRole('button', { name: '将猫的尾巴加入时间线' });
  expect(add.textContent).toBe('');
  expect(add.closest('.studio-timeline-track-heading')?.children[0]).toBe(add);
  fireEvent.click(screen.getByRole('button', { name: '选择猫的尾巴' }));
  expect((screen.getByRole('button', { name: '下一个关键帧' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '展开猫的尾巴属性轨道' }));
  const key = f.document.instances[f.tail.id].tracks.opacity.keyframes[0];
  const keyButton = screen.getByRole('button', { name: `Timeline keyframe ${key.id}` });
  fireEvent.keyDown(keyButton, { key: 'Enter' }); expect(selectedKey).toHaveBeenCalled();
  const lane = keyButton.closest('.studio-timeline-lane')!;
  fireEvent.pointerDown(keyButton, { button: 0, clientX: 200 });
  fireEvent.pointerMove(lane, { clientX: 220 }); fireEvent.pointerUp(lane, { clientX: 220 });
  await waitFor(() => expect(move).toHaveBeenCalledExactlyOnceWith(f.tail.id, 'opacity', key.id, 2.2));
  search(); fireEvent.click(screen.getByRole('button', { name: '清除全部条件' }));
  expect(screen.queryByRole('button', { name: '选择猫的尾巴' })).toBeNull();
  expect(display).not.toHaveBeenCalled();
  fireEvent.change(query(), { target: { value: '尾巴' } }); fireEvent.keyDown(query(), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: '将猫的尾巴加入时间线' }));
  expect(display).toHaveBeenCalledExactlyOnceWith(f.tail.id, true);
  expect(screen.queryByRole('button', { name: '将猫的尾巴加入时间线' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '选择猫的尾巴' }));
  search(); fireEvent.click(screen.getByRole('button', { name: '清除全部条件' }));
  expect(screen.getByRole('button', { name: '选择猫的尾巴' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '展开猫的尾巴属性轨道' })).toBeTruthy();
});

it('opens only matching property tracks and keeps keyframe selection while interacting with popovers', () => {
  const f = fixture();
  render(<CompositionTimeline document={f.document} schema={f.schema} time={0} seek={() => {}} move={async () => {}} hiddenInstances={[f.tail.id]}/>, { wrapper: StudioThemeProvider });
  fireEvent.click(screen.getByRole('button', { name: '搜索图层' }));
  const input = screen.getByRole('textbox', { name: '搜索图层或属性' });
  expect(preservesKeyframeSelection(input)).toBe(true);
  fireEvent.change(input, { target: { value: '尾巴 透明度' } });
  expect(screen.getByRole('button', { name: '选择透明度' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '选择横坐标' })).toBeNull();
  expect(screen.queryByRole('button', { name: '选择胡须' })).toBeNull();
  fireEvent.change(input, { target: { value: 'no-such-layer' } });
  expect(screen.getByText('没有匹配的图层，试试其他关键词或清除筛选。')).toBeTruthy();
});

it('filters all layers, including unchecked ones, and follows current time and selection without editing data', async () => {
  const f = fixture(), display = vi.fn();
  const props = { document: f.document, schema: f.schema, seek: vi.fn(), move: vi.fn(async () => {}), hiddenInstances: [f.tail.id], onTimelineDisplay: display };
  const ui = render(<CompositionTimeline {...props} time={2} selectedInstances={[f.tail.id]}/>, { wrapper: StudioThemeProvider });
  const choose = async (name: string, optionName: string) => {
    fireEvent.keyDown(screen.getByRole('combobox', { name }), { key: 'ArrowDown' });
    const option = await screen.findByRole('option', { name: optionName });
    expect(preservesKeyframeSelection(option)).toBe(true);
    fireEvent.click(option);
  };
  fireEvent.click(screen.getByRole('button', { name: '筛选图层' }));
  await choose('筛选图层分组', '角色组');
  expect(screen.getByRole('dialog', { name: '筛选图层' })).toBeTruthy();
  await choose('筛选图层分组', '全部图层');
  await choose('图层状态', '已选中');
  await choose('关键帧', '有关键帧');
  fireEvent.click(screen.getByRole('checkbox', { name: '当前时间范围内' }));
  expect(screen.getByRole('button', { name: '将猫的尾巴加入时间线' })).toBeTruthy();
  ui.rerender(<CompositionTimeline {...props} time={4} selectedInstances={[f.tail.id]}/>);
  expect(screen.queryByRole('button', { name: '选择猫的尾巴' })).toBeNull();
  ui.rerender(<CompositionTimeline {...props} time={2} selectedInstances={[f.other.id]}/>);
  expect(screen.getByRole('button', { name: '选择胡须' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '选择猫的尾巴' })).toBeNull();
  expect(display).not.toHaveBeenCalled();
});
