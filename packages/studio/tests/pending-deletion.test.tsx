// @vitest-environment jsdom
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {compositionInstanceOwners,createCompositionDocument,editCompositionVisibility} from '@motionharness/core/composition';
import {deleteCompositionInstances} from '@motionharness/core/composition-commands';
import {listCompositionMarkers} from '@motionharness/core/composition-markers';
import {CompositionTimeline} from '../src/studio/CompositionTimeline.js';
import {pendingLayerDeletions} from '../src/studio/pending-deletion.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {MarkerDetails} from '../src/components/timeline/MarkerDetails.js';

beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId=1;});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function fixture(){
 const Leaf=defineComponent({id:'leaf',parameters:{},component:()=>null});
 const Group=defineComponent({id:'group',parameters:{leaf:field.component({label:'组内图层',component:Leaf})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{group:field.component({label:'品牌角标',component:Group})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'deletion',component:Root,width:200,height:100,fps:30,duration:5}));
 const initial=createCompositionDocument(schema),id=(initial.instances[initial.rootInstanceId].values.group as InstanceReference).$instance;
 const leaf=(initial.instances[id].values.leaf as InstanceReference).$instance;
 const document=deleteCompositionInstances(initial,schema,{instanceIds:[id],expectedRevision:0});
 return {schema,initial,document,id,leaf};
}
it('retains a pending row and inherited child state, explains it on hover and allows showing the group',async()=>{
 const {schema,document,id,leaf}=fixture(),setVisible=vi.fn(async()=>{});
 const ui=render(<CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} setVisible={setVisible}/>,{wrapper:StudioThemeProvider});
 const row=ui.container.querySelector<HTMLElement>(`[data-timeline-instance="${id}"]`)!;
 expect(row.dataset.pendingDeletion).toBe('true');
 expect(ui.container.querySelector<HTMLElement>(`[data-timeline-instance="${leaf}"]`)!.dataset.pendingDeletion).toBe('true');
 expect((ui.getByRole('button',{name:'显示组内图层'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.pointerEnter(row);
 expect(await ui.findByText('Agent 将在下轮删除')).toBeTruthy();
 fireEvent.focus(ui.getByRole('button',{name:'为什么需要下一轮删除？'}));
 await waitFor(()=>expect(ui.getAllByText('此图层的结构由组件代码定义，已先从画面和声音中隐藏。Agent 需要调整代码并验证工程，才能完成删除。').length).toBeGreaterThan(0));
 fireEvent.click(ui.getByRole('button',{name:'显示品牌角标'}));
 expect(setVisible).toHaveBeenCalledWith(id,true,document.revision);
 const restored=editCompositionVisibility(document,schema,{instanceId:id,visible:true,expectedRevision:document.revision});
 expect(pendingLayerDeletions(restored,compositionInstanceOwners(restored,schema)).size).toBe(0);
});
it('deletion details fix the target/policy and expose cancellation instead of ordinary marker removal',async()=>{
 const {schema,document,id}=fixture(),command=vi.fn(async()=>({}));
 const marker=listCompositionMarkers(document,schema)[0];
 const ui=render(<MarkerDetails document={document} schema={schema} marker={marker} types={{}} revision={document.revision} locked={false} select={()=>{}} close={()=>{}} command={command}/>,{wrapper:StudioThemeProvider});
 expect((ui.getByRole('button',{name:'重新关联目标'}) as HTMLButtonElement).disabled).toBe(true);
 expect((ui.getByRole('checkbox',{name:'保留'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(ui.getByRole('button',{name:'取消删除'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('markers',{operation:'remove',ids:[marker.id],expectedRevision:document.revision}));
 expect(document.instances[id].visible).toBe(false);
});
