// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {useState,useSyncExternalStore} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers} from '@motionharness/core/composition-markers';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {createMarkerCreation} from '../src/studio/marker-creation.js';
import {createStudioSession} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';
import {TimeMarkerEditor} from '../src/components/timeline/TimeMarkerEditor.js';

const root=defineComponent({id:'root',parameters:{},component:()=>null});
const composition=defineComposition({id:'creation',component:root,width:100,height:100,duration:4,fps:30});
const schema=discoverComposition(composition);
beforeEach(()=>vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function deferred(){let resolve!:()=>void,reject!:(error:Error)=>void;const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture(wait:()=>Promise<void>){
 let saved=createCompositionDocument(schema);
 const session=createStudioSession(saved,schema,'one',createPlaybackController({duration:4}));
 const submitted=vi.fn(),reveal=vi.fn();
 let prepareArchive!:()=>Promise<boolean>;
 function Harness(){
  const [document,setDocument]=useState(saved),view=useSyncExternalStore(session.subscribe,session.read,session.read);
  const command=async(body:Record<string,unknown>)=>{
   submitted(body);if(submitted.mock.calls.length===1)await wait();
   saved=editCompositionMarkers(saved,schema,{...body,expectedRevision:body.expectedRevision??saved.revision} as any);
   session.sync(saved,schema,'one');setDocument(saved);return {document:saved};
  };
  const markers=useTimeMarkers({document,schema,session,selected:view.selection.markers,locked:false,label:'AI 标记',pause:()=>{},seek:()=>{},error:()=>{},command});
  prepareArchive=()=>markers.saveDetailsForArchive(reveal);
  return <UiProvider><button onClick={()=>void markers.addTimelineMarker(1)}>Add</button><button onClick={()=>void markers.addMarker({target:{kind:'instance',instanceId:document.rootInstanceId}})}>Add object</button><button onClick={()=>markers.setMarkerEditor({view:'manager'})}>Manager</button>
   {markers.renderProjectMarkers?.({width:400,pixelsPerSecond:100,scroll:0})}
   {markers.markerEditor&&<TimeMarkerEditor key={markers.markerEditor.id??markers.markerEditor.view} target={markers.markerEditor} creation={markers.markerCreation} onAddProjectMarker={markers.addTimelineMarker} document={document} schema={schema} composition={composition} time={1} locked={false} resources={{} as any} preview={vi.fn()} select={markers.selectMarker} close={markers.closeMarkerEditor} navigate={markers.setMarkerEditor} registerSave={markers.registerMarkerSave} command={(_,body)=>command(body)}/>}
  </UiProvider>;
 }
 const ui=render(<Harness/>);
 return {ui,submitted,reveal,prepareArchive:()=>prepareArchive(),read:()=>saved,close(){ui.unmount();session.dispose();}};
}
it('shows and focuses an editable marker before its save returns, then preserves typing and identity',async()=>{
 const gate=deferred(),f=fixture(()=>gate.promise);
 fireEvent.click(f.ui.getByText('Add'));
 const notes=f.ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement;
 expect(f.ui.getByRole('button',{name:'复制读取提示词'})).toBeTruthy();
 expect(notes.disabled).toBe(false);expect(document.activeElement).toBe(notes);
 expect(f.ui.getByRole('button',{name:'AI 标记 · 1 s'}).getAttribute('aria-pressed')).toBe('true');
 expect(f.read().timeMarkers).toBeUndefined();
 fireEvent.change(notes,{target:{value:'Typed while saving'}});
 await act(async()=>gate.resolve());
 expect(notes.value).toBe('Typed while saving');expect(document.activeElement).toBe(notes);
 expect(f.ui.getByRole('button',{name:'复制读取提示词'})).toBeTruthy();
 expect(f.ui.getAllByRole('button',{name:'AI 标记 · 1 s'})).toHaveLength(1);
 fireEvent.click(f.ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(f.ui.queryByRole('dialog')).toBeNull());
 expect(Object.values(f.read().timeMarkers!)).toHaveLength(1);
 expect(Object.values(f.read().timeMarkers!)[0]).toMatchObject({notes:'Typed while saving',origin:'user'});
 f.close();
});
it('queues Done behind creation and saves notes against the acknowledged revision',async()=>{
 const gate=deferred(),f=fixture(()=>gate.promise);
 fireEvent.click(f.ui.getByText('Add'));
 fireEvent.change(f.ui.getByLabelText('AI 标记评论'),{target:{value:'Finish before reply'}});
 fireEvent.click(f.ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(f.submitted).toHaveBeenCalledTimes(1));
 expect(f.ui.getByRole('dialog')).toBeTruthy();
 await act(async()=>gate.resolve());
 await waitFor(()=>expect(f.ui.queryByRole('dialog')).toBeNull());
 expect(f.submitted.mock.calls[1][0].expectedRevision).toBe(1);
 expect(Object.values(f.read().timeMarkers!)[0].notes).toBe('Finish before reply');
 f.close();
});
it('creates layer annotations at the current playhead and preserves typing while saving',async()=>{
 const gate=deferred(),f=fixture(()=>gate.promise);
 fireEvent.click(f.ui.getByText('Add object'));
 const notes=f.ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement;
 expect(document.activeElement).toBe(notes);expect((f.ui.getByLabelText('AI 标记时间') as HTMLInputElement).value).toBe('0');
 expect(f.ui.getByRole('button',{name:'复制读取提示词'})).toBeTruthy();
 fireEvent.change(notes,{target:{value:'Keep this object instruction'}});
 fireEvent.click(f.ui.getByRole('button',{name:'保存'}));
 await act(async()=>gate.resolve());
 await waitFor(()=>expect(f.ui.queryByRole('dialog')).toBeNull());
 const saved=Object.values(f.read().timeMarkers!)[0];
 expect(saved).toMatchObject({timeSpace:'project',start:0,target:{kind:'instance',instanceId:f.read().rootInstanceId},notes:'Keep this object instruction'});
 expect(saved.context?.name).toBeTruthy();
 f.close();
});
it('retains the marker and input on failure and retries with the same ID',async()=>{
 const gate=deferred(),f=fixture(()=>gate.promise);
 fireEvent.click(f.ui.getByText('Add'));
 fireEvent.change(f.ui.getByLabelText('AI 标记评论'),{target:{value:'Keep after failure'}});
 await act(async()=>gate.reject(new Error('Offline')));
 expect(f.ui.getByText('AI 标记尚未保存，输入内容已保留。')).toBeTruthy();
 expect((f.ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('Keep after failure');
 expect(f.ui.getByRole('button',{name:'AI 标记 · 1 s'})).toBeTruthy();
 await act(async()=>{await expect(f.prepareArchive()).rejects.toThrow('AI 标记尚未保存');});
 expect(f.submitted).toHaveBeenCalledTimes(1);
 expect(f.reveal).toHaveBeenCalledWith(f.submitted.mock.calls[0][0].markers[0].id);
 fireEvent.click(f.ui.getByRole('button',{name:'重试保存'}));
 await waitFor(()=>expect(Object.values(f.read().timeMarkers??{})[0]?.notes).toBe('Keep after failure'));
 expect(f.submitted.mock.calls[0][0].markers[0].id).toBe(f.submitted.mock.calls[1][0].markers[0].id);
 expect(Object.values(f.read().timeMarkers!)).toHaveLength(1);
 f.close();
});
it('uses the same optimistic flow when adding a project marker from management',async()=>{
 const gate=deferred(),f=fixture(()=>gate.promise);
 fireEvent.click(f.ui.getByText('Manager'));
 fireEvent.click(f.ui.getByRole('button',{name:'在播放头添加 AI 标记'}));
 await waitFor(()=>expect(f.ui.getByLabelText('AI 标记评论')).toBeTruthy());
 expect(f.ui.getByRole('button',{name:'复制读取提示词'})).toBeTruthy();
 expect(f.read().timeMarkers).toBeUndefined();
 await act(async()=>gate.resolve());f.close();
});
it('recognizes a saved marker after a lost response and never retries into another build',async()=>{
 let document=createCompositionDocument(schema),buildId='one';
 const marker={id:'a',timeSpace:'project' as const,start:1,label:'AI 标记',stale:false,occurrences:[{start:1,end:1}]};
 const submit=vi.fn(async()=>{throw new Error('Lost reply');});
 const creation=createMarkerCreation(marker,{read:()=>({document,buildId}),submit,changed:()=>{}});
 await expect(creation.save()).rejects.toThrow('Lost reply');
 document=editCompositionMarkers(document,schema,{expectedRevision:0,operation:'upsert',markers:[{id:'a',start:1,label:'AI 标记'}]});
 expect(await creation.save()).toBe(document);expect(submit).toHaveBeenCalledTimes(1);
 buildId='two';await expect(creation.save()).rejects.toThrow('Source changed');expect(submit).toHaveBeenCalledTimes(1);
});
it('starts every layer request with retention off and saves each switch independently',async()=>{
 const f=fixture(async()=>{});
 fireEvent.click(f.ui.getByText('Add'));
 await waitFor(()=>expect(Object.values(f.read().timeMarkers??{})).toHaveLength(1));
 const first=Object.values(f.read().timeMarkers!)[0];
 expect(first.onResolve).toBe('delete');
 const keep=f.ui.getByRole('checkbox',{name:'保留'});expect(keep.getAttribute('aria-checked')).toBe('false');fireEvent.click(keep);
 fireEvent.click(f.ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(f.ui.queryByRole('dialog')).toBeNull());
 expect(f.read().timeMarkers![first.id].onResolve).toBe('keep');
 fireEvent.click(f.ui.getByText('Add object'));
 await waitFor(()=>expect(Object.values(f.read().timeMarkers!)).toHaveLength(2));
 const second=Object.values(f.read().timeMarkers!).find(marker=>marker.id!==first.id)!;
 expect(second.onResolve).toBe('delete');expect(f.ui.getByRole('checkbox',{name:'保留'}).getAttribute('aria-checked')).toBe('false');
 fireEvent.click(f.ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(f.ui.queryByRole('dialog')).toBeNull());
 expect(f.read().timeMarkers![second.id].onResolve).toBe('delete');expect(f.read().timeMarkers![first.id].onResolve).toBe('keep');f.close();
});
