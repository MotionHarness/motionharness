// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render as renderComponent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  defineComponent,
  defineComposition,
  discoverComposition,
  field,
} from "@motionharness/sdk";
import { createCompositionDocument,editCompositionElements } from "@motionharness/core/composition";
import {
  applyCompositionBatch,
  type CompositionOperation,
} from "@motionharness/core/composition-commands";
import { instanceTree } from "../src/studio/instance-tree.js";
import { LayerTree } from "../src/components/layers/LayerTree.js";
import { UiProvider } from "@motionharness/ui/provider";
import { useState, type ReactNode } from "react";
import { timelineRows } from '../src/studio/timeline-rows.js';
const render = (ui: ReactNode) => renderComponent(ui, { wrapper: UiProvider });
afterEach(cleanup);
it('rejects text dropped into a source group and only reorders other canvas text',async()=>{
 let document=createCompositionDocument(schema);
 for(const name of ['First text','Second text'])document=editCompositionElements(document,schema,{operation:'add',name,expectedRevision:document.revision});
 const refs=document.instances[document.rootInstanceId].elements!,commit=vi.fn(async()=>{});
 render(<LayerTree document={document} schema={schema} selected={[]} select={()=>{}} locked={false} commit={commit}/>);
 const row=(name:string)=>screen.getByRole('button',{name}).closest('.studio-layer-row')!;
 const dataTransfer={effectAllowed:'',dropEffect:'',setData:vi.fn()};
 fireEvent.dragStart(row('First text'),{dataTransfer});fireEvent.dragOver(row('卡片 1'),{dataTransfer});
 expect(dataTransfer.dropEffect).toBe('none');fireEvent.drop(row('卡片 1'),{dataTransfer});
 expect(commit).not.toHaveBeenCalled();expect(screen.getByRole('alert').textContent).toContain('画布顶层');
 fireEvent.dragStart(row('First text'),{dataTransfer});fireEvent.dragOver(row('Second text'),{dataTransfer});fireEvent.drop(row('Second text'),{dataTransfer});
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'layer-order',instanceId:refs[0].$instance,targetId:refs[1].$instance}]));
});
const Card = defineComponent({
  id: "card",
  parameters: { title: field.text({ label: "标题", default: "Card" }) },
  component: () => null,
});
const Root = defineComponent({
  id: "root",
  parameters: {
    cards: field.componentList({
      label: "卡片",
      component: Card,
      initialItems: [{ title: "A" }, { title: "B" }],
    }),
  },
  component: () => null,
});
const schema = discoverComposition(
  defineComposition({
    id: "project",
    component: Root,
    width: 100,
    height: 100,
    fps: 30,
    duration: 3,
  }),
);

it('shares equal animation snapshots and rebuilds changed same-revision drafts',()=>{
  const document=createCompositionDocument(schema),first=instanceTree(document,schema);
  expect(instanceTree(document,schema)).toBe(first);
  const draft=structuredClone(document);
  const next=instanceTree(draft,schema);
  expect(next).toBe(first);
  expect(next.children.map(node=>node.label)).toEqual(first.children.map(node=>node.label));
  const renamed=structuredClone(document);
  renamed.instances[first.children[0].id].name='自定义名称';
  expect(instanceTree(renamed,schema).children[0].label).toBe('自定义名称');
  expect(instanceTree(document,schema)).toBe(first);
});
it("renders ownership order, toggles selection and duplicates through the atomic data operation", async () => {
  const document = createCompositionDocument(schema),
    tree = instanceTree(document, schema),
    select = vi.fn();
  const commit = vi.fn(async (operations: CompositionOperation[]) => {
    const next = applyCompositionBatch(document, schema, {
      operations,
      expectedRevision: document.revision,
    });
    const children = instanceTree(next, schema).children;
    expect(children).toHaveLength(3);
    expect(children[0].id).toBe(tree.children[0].id);
    expect(children[1].id).not.toBe(tree.children[0].id);
    expect(children[2].id).toBe(tree.children[1].id);
  });
  render(
    <LayerTree
      document={document}
      schema={schema}
      selected={[tree.children[0].id]}
      select={select}
      locked={false}
      commit={commit}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "卡片 2" }), {
    shiftKey: true,
  });
  expect(select).toHaveBeenCalledWith(tree.children.map((child) => child.id));
  fireEvent.click(screen.getByRole("button", { name: "复制卡片 1" }));
  await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
  expect(document.revision).toBe(0);
  expect(instanceTree(document, schema).children).toHaveLength(2);
});
it("keeps selection available during export while disabling structural mutation", () => {
  const document = createCompositionDocument(schema),
    commit = vi.fn(async () => {}),
    select = vi.fn();
  render(
    <LayerTree
      document={document}
      schema={schema}
      selected={[]}
      select={select}
      locked
      commit={commit}
    />,
  );
  const copy = screen.getByRole("button", {
    name: "复制卡片 1",
  }) as HTMLButtonElement;
  expect(copy.disabled).toBe(true);
  fireEvent.click(copy);
  expect(commit).not.toHaveBeenCalled();
});
it("reorders within a list using stable instance IDs and rejects a drag after document changes", async () => {
  const document = createCompositionDocument(schema),
    tree = instanceTree(document, schema),
    commit = vi.fn(async (_operations: CompositionOperation[]) => {});
  const props = {
    document,
    schema,
    selected: [],
    select: vi.fn(),
    locked: false,
    commit,
  };
  const view = render(<LayerTree {...props} />);
  const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
  const source = screen.getByRole("button", { name: "卡片 1" }).parentElement!,
    target = screen.getByRole("button", { name: "卡片 2" }).parentElement!;
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
  expect(commit.mock.calls[0][0][0]).toMatchObject({
    type: "list",
    operation: "move",
    instanceId: tree.children[0].id,
    index: 1,
  });
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "复制卡片 1" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.dragStart(source, { dataTransfer });
  view.rerender(
    <LayerTree
      {...props}
      document={{ ...document, revision: document.revision + 1 }}
    />,
  );
  fireEvent.drop(target, { dataTransfer });
  expect(commit).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("图层已变化");
});
it('supports keyboard tree navigation and independent timeline display checkboxes',()=>{
 const document=createCompositionDocument(schema),tree=instanceTree(document,schema),select=vi.fn(),display=vi.fn();
 render(<LayerTree document={document} schema={schema} selected={[]} select={select} locked={false} commit={async()=>{}} hiddenTimelineInstances={[tree.children[0].id]} onTimelineDisplay={display}/>);
 expect(screen.queryByRole('button',{name:'project'})).toBeNull();fireEvent.keyDown(screen.getByRole('button',{name:'卡片 1'}),{key:'ArrowDown'});expect(select).toHaveBeenLastCalledWith([tree.children[1].id]);
 fireEvent.click(screen.getByRole('checkbox',{name:'在时间线显示卡片 1'}));expect(display).toHaveBeenCalledWith(tree.children[0].id,true);
});

it('shows group sections independently of the tree collapse state and counts the filtered scope', async () => {
  Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{value:vi.fn(),configurable:true});
  const Nested = defineComponent({id:'nested', parameters:{section:field.component({label:'内组',component:Root})},component:()=>null});
  const Grouped = defineComponent({id:'grouped',parameters:{a:field.component({label:'A组',component:Nested}),b:field.component({label:'B组',component:Root})},component:()=>null});
  const groupedSchema=discoverComposition(defineComposition({id:'gallery',component:Grouped,width:100,height:100,fps:30,duration:3}));
  const document=createCompositionDocument(groupedSchema);
  render(<LayerTree document={document} schema={groupedSchema} selected={[]} select={vi.fn()} locked={false} commit={async()=>{}}/>);
  expect(screen.queryByRole('button',{name:'折叠gallery'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'折叠A组'}));
  fireEvent.click(screen.getByRole('button',{name:'预览图显示图层'}));
  const gallery=screen.getByRole('region',{name:'图层预览'});
  expect(gallery.querySelectorAll('.studio-layer-card')).toHaveLength(4);
  expect(screen.getByText('4 个图层 · 3 个组')).toBeTruthy();
  expect(screen.queryByRole('tree')).toBeNull();
  expect(screen.getByRole('button',{name:'选择分组A组 / 内组'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name:'筛选图层'}));
  fireEvent.keyDown(screen.getByRole('combobox',{name:'筛选图层分组'}),{key:'ArrowDown'});
  fireEvent.click(await screen.findByRole('option',{name:'A组'}));
  expect(gallery.querySelectorAll('.studio-layer-card')).toHaveLength(2);
  expect(screen.getAllByText('匹配 4 个图层').length).toBeGreaterThan(0);
  expect(gallery.textContent).toContain('A组 / 内组');
  expect(gallery.textContent).not.toContain('B组');
  fireEvent.click(screen.getByRole('button',{name:'列表显示图层'}));
  expect(screen.getByRole('button',{name:'折叠A组'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'预览图显示图层'}));
  expect(screen.getByRole('region',{name:'图层预览'}).querySelectorAll('.studio-layer-card')).toHaveLength(2);
});

it('selects nested groups from their paths and collapses a section without changing membership or timeline checkboxes',()=>{
 const Nested=defineComponent({id:'section-inner',parameters:{inner:field.component({label:'内组',component:Root})},component:()=>null});
 const Sections=defineComponent({id:'sections',parameters:{before:field.component({label:'开场',component:Card}),group:field.component({label:'卖点',component:Nested}),after:field.component({label:'结尾',component:Card})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'分区工程',component:Sections,width:100,height:100,fps:30,duration:3}));
 const document=createCompositionDocument(schema),before=structuredClone(document),tree=instanceTree(document,schema),group=tree.children[1],inner=group.children[0],select=vi.fn(),display=vi.fn(),commit=vi.fn(async()=>{});
 render(<LayerTree document={document} schema={schema} selected={[]} select={select} locked={false} commit={commit} onTimelineDisplay={display}/>);
 fireEvent.click(screen.getByRole('button',{name:'预览图显示图层'}));
 const gallery=screen.getByRole('region',{name:'图层预览'}),section=screen.getByRole('region',{name:'分组：卖点 / 内组'});
 expect(Array.from(gallery.querySelectorAll('.studio-layer-label')).map(el=>el.textContent)).toEqual(['开场','卡片 1','卡片 2','结尾']);
 fireEvent.click(within(section).getByRole('button',{name:'选择分组卖点 / 内组'}));expect(select).toHaveBeenLastCalledWith([inner.id]);
 fireEvent.click(within(section).getByRole('button',{name:'选择分组卖点'}));expect(select).toHaveBeenLastCalledWith([group.id]);
 fireEvent.click(screen.getByRole('checkbox',{name:'在时间线显示卖点'}));expect(display).toHaveBeenCalledExactlyOnceWith(group.id,false);
 expect(screen.getByRole('checkbox',{name:'在时间线显示卡片 1'}).getAttribute('aria-checked')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'收起分组卖点'}));
 expect(screen.queryByRole('button',{name:'卡片 1'})).toBeNull();expect(screen.getByText('4 个图层 · 2 个组')).toBeTruthy();
 expect(screen.getByRole('button',{name:'开场'})).toBeTruthy();expect(screen.getByRole('button',{name:'结尾'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'列表显示图层'}));fireEvent.click(screen.getByRole('button',{name:'预览图显示图层'}));
 expect(screen.getByRole('button',{name:'展开分组卖点'}).getAttribute('aria-expanded')).toBe('false');
 fireEvent.click(screen.getByRole('button',{name:'展开分组卖点'}));expect(screen.getByRole('button',{name:'卡片 1'})).toBeTruthy();
 expect(document).toEqual(before);expect(commit).not.toHaveBeenCalled();
});

it('preserves gallery selection and timeline display when switching back to the tree', () => {
  const document=createCompositionDocument(schema),tree=instanceTree(document,schema),select=vi.fn(),display=vi.fn();
  const props={document,schema,selected:[tree.children[0].id],select,locked:false,commit:async()=>{},hiddenTimelineInstances:[tree.children[0].id],onTimelineDisplay:display};
  const view=render(<LayerTree {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:'预览图显示图层'}));
  expect(screen.getByRole('button',{name:'卡片 1'}).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('checkbox',{name:'在时间线显示卡片 1'}).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button',{name:'卡片 2'}),{ctrlKey:true});
  expect(select).toHaveBeenLastCalledWith(tree.children.map(child=>child.id));
  view.rerender(<LayerTree {...props} selected={tree.children.map(child=>child.id)}/>);
  fireEvent.click(screen.getByRole('checkbox',{name:'在时间线显示卡片 1'}));
  expect(display).toHaveBeenCalledWith(tree.children[0].id,true);
  fireEvent.click(screen.getByRole('button',{name:'列表显示图层'}));
  expect(screen.getByRole('button',{name:'卡片 2'}).getAttribute('aria-pressed')).toBe('true');
});

it('keeps structural gallery actions in an accessible menu and respects mutation locks', async () => {
  const document=createCompositionDocument(schema), commit=vi.fn(async()=>{});
  const props={document,schema,selected:[],select:vi.fn(),locked:true,commit};
  const view=render(<LayerTree {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:'预览图显示图层'}));
  fireEvent.keyDown(screen.getByRole('button',{name:'卡片 1的更多操作'}),{key:'Enter'});
  expect(screen.getByRole('menuitem',{name:'复制卡片 1'}).getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByRole('menuitem',{name:'复制卡片 1'}));
  expect(commit).not.toHaveBeenCalled();
  view.rerender(<LayerTree {...props} locked={false}/>);
  fireEvent.click(screen.getByRole('menuitem',{name:'复制卡片 1'}));
  await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
});

it('moves and renames the same layer across gallery, list and timeline without swapping content', async () => {
  let saved = createCompositionDocument(schema);
  const original = instanceTree(saved, schema), selected = original.children[1].id;
  function Harness() {
    const [document, setDocument] = useState(saved);
    return <LayerTree document={document} schema={schema} selected={[selected]} select={vi.fn()} locked={false}
      thumbnail={id => <span>{String(document.instances[id].values.title ?? '')}</span>}
      commit={async operations => { saved = applyCompositionBatch(saved, schema, { operations, expectedRevision: saved.revision }); setDocument(saved); }}/>;
  }
  render(<Harness/>);
  fireEvent.click(screen.getByRole('button', { name: '预览图显示图层' }));
  fireEvent.keyDown(screen.getByRole('button', { name: '卡片 2的更多操作' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: '排列前移' }));
  await waitFor(() => expect(instanceTree(saved, schema).children.map(node => node.label)).toEqual(['卡片 2', '卡片 1']));
  expect(screen.getByRole('button', { name: '卡片 2' }).textContent).toBe('B卡片 2');
  expect(screen.getByRole('button', { name: '卡片 2' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.doubleClick(screen.getByRole('button', { name: '卡片 2' }));
  fireEvent.change(screen.getByRole('textbox', { name: '图层名称' }), { target: { value: '自定义卖点' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(saved.instances[selected].name).toBe('自定义卖点');
  expect(screen.getByRole('button', { name: '自定义卖点' }).textContent).toBe('B自定义卖点');
  expect(timelineRows(saved, schema, new Set()).find(row => row.instanceId === selected)?.label).toBe('自定义卖点');
  fireEvent.click(screen.getByRole('button', { name: '列表显示图层' }));
  expect(screen.getByRole('button', { name: '自定义卖点' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '复制自定义卖点' }));
  await waitFor(() => expect(instanceTree(saved, schema).children.map(node => node.label)).toEqual(['自定义卖点', '自定义卖点 副本', '卡片 1']));
});
