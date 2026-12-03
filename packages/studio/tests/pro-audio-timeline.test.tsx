// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,defineMediaComponent,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {compositionTimeRanges,createCompositionDocument,editCompositionAudio} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {ProAudioTimeline} from '../src/components/timeline/ProAudioTimeline.js';
import {createProAudioLayout} from '../src/studio/pro-audio-layout.js';
import {StudioFeaturesProvider,studioFeatures} from '../src/studio/studio-features.js';

const intervals=vi.hoisted(()=>new Map<string,{start:number;end:number}[]|Error>());
vi.mock('../src/studio/audio-waveform-cache.js',()=>({audioWaveformCache:()=>({ranges:({instanceId}:{instanceId:string})=>({
 read:()=>{const value=intervals.get(instanceId);return value instanceof Error?{status:'error',error:value.message}:{status:'ready',intervals:value??[{start:0,end:2}]};},subscribe:()=>()=>{},
})})}));
afterEach(()=>intervals.clear());
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('mounts individual visible lanes within a large group, retains scroll extent and expands without editing',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));
 vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 const sound=defineAudioComponent({id:'lane-sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'hit.wav'}});
 const root=defineComponent({id:'lane-root',parameters:{sound:field.component({label:'Sound',component:sound})},component:()=>null});
 const composition=defineComposition({id:'lanes',component:root,width:100,height:100,fps:30,duration:4}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const owner=document.instances[document.rootInstanceId],original=document.instances[(owner.values.sound as {$instance:string}).$instance];
 owner.sounds=Array.from({length:99},(_,index)=>{const id=`extra-${index}`;document.instances[id]=structuredClone(original);return {$instance:id};});
 const before=structuredClone(document),commit=vi.fn(),renderAudio=vi.fn((_id:string)=>null),handlers=()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),geometry={width:400,scroll:0,pixelsPerSecond:100};
 let scroll=0;
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const top=this.hasAttribute('data-pro-audio')?-scroll:0,height=this.hasAttribute('data-pro-audio')?4769:200;
  return {top,bottom:top+height,height,left:0,right:400,width:400,x:0,y:top,toJSON(){}};
 });
 const ui=render(<div data-scroll-host="" style={{overflowY:'auto',height:200}}><ProAudioTimeline {...{document,schema,composition,geometry,handlers,commit,renderAudio}} resources={{} as CompositionResources} grid={100} ranges={compositionTimeRanges(document,schema)} dragging={false} locked={false} time={0} selected={[]} renderDetails={()=>null}/></div>);
 await waitFor(()=>expect(ui.container.querySelectorAll('.studio-pro-audio-row').length).toBeLessThan(8));
 expect(ui.container.querySelectorAll('[data-audio-clip-id]').length).toBeGreaterThan(0);
 expect(new Set(renderAudio.mock.calls.map(call=>call[0])).size).toBeLessThan(8);
 // The group's heading spans every lane, so the group row carries the full extent.
 expect((ui.container.querySelector('.studio-pro-audio-group-row') as HTMLElement).style.height).toBe('4700px');
 scroll=2400;fireEvent.scroll(ui.container.querySelector('[data-scroll-host]')!);
 await waitFor(()=>expect(ui.container.querySelector('[data-audio-lane="0"]')).toBeNull());
 expect(ui.container.querySelector('[data-audio-lane="50"]')).toBeTruthy();
 expect(ui.container.querySelectorAll('.studio-pro-audio-row').length).toBeLessThan(12);
 fireEvent.click(ui.container.querySelector('[data-audio-owner]>button')!);
 expect(ui.container.querySelectorAll('.studio-pro-audio-row')).toHaveLength(0);
 expect(document).toEqual(before);expect(commit).not.toHaveBeenCalled();
});

it('keeps the remaining clips on their rows after a sound is deleted',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));
 vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:4000,width:4000,x:0,y:0,toJSON(){}}));
 const sound=defineAudioComponent({id:'kept-sound',asset:{$asset:'b'.repeat(64),kind:'audio',name:'cue.wav'}});
 const root=defineComponent({id:'kept-root',parameters:{sound:field.component({label:'Sound',component:sound})},component:()=>null});
 const composition=defineComposition({id:'kept',component:root,width:100,height:100,fps:30,duration:30}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const owner=document.instances[document.rootInstanceId],declared=(owner.values.sound as {$instance:string}).$instance,original=document.instances[declared];
 intervals.set(declared,[]);
 const clips={musicA:[0,10],voice1:[1,4],hit:[2,2.5],musicB:[10,20],voice2:[11,14],whoosh:[12,12.5],musicC:[20,30],voice3:[21,24]} as const;
 owner.sounds=Object.entries(clips).map(([id,[start,end]])=>{
  document.instances[id]={...structuredClone(original),timing:{start,duration:end-start}};intervals.set(id,[{start,end}]);return {$instance:id};
 });
 const props={schema,composition,geometry:{width:4000,scroll:0,pixelsPerSecond:100},handlers:()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),resources:{} as CompositionResources,grid:100,dragging:false,locked:false,time:0,selected:[],renderDetails:()=>null};
 const rowsOf=(container:HTMLElement)=>Object.fromEntries([...container.querySelectorAll<HTMLElement>('[data-audio-clip-id]')].map(clip=>[clip.dataset.audioClipId!,clip.closest<HTMLElement>('[data-audio-lane]')!.dataset.audioLane]));
 const audioLayout=createProAudioLayout();
 const ui=render(<ProAudioTimeline {...props} audioLayout={audioLayout} document={document} ranges={compositionTimeRanges(document,schema)}/>);
 await waitFor(()=>expect(ui.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(8));
 const before=rowsOf(ui.container);
 const next=structuredClone(document);next.revision++;
 next.instances[next.rootInstanceId].sounds=next.instances[next.rootInstanceId].sounds!.filter(ref=>ref.$instance!=='musicA');delete next.instances.musicA;
 ui.rerender(<ProAudioTimeline {...props} audioLayout={audioLayout} document={next} ranges={compositionTimeRanges(next,schema)}/>);
 await waitFor(()=>expect(ui.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(7));
 const {musicA:_removed,...expected}=before;
 expect(rowsOf(ui.container)).toEqual(expected);
 // Arrange audio forgets remembered rows and lays the sounds out afresh.
 act(()=>audioLayout.setRows(new Map([[`${next.rootInstanceId}/voice3`,6]])));
 await waitFor(()=>expect(rowsOf(ui.container).voice3).toBe('6'));
 fireEvent.click(ui.getByRole('button',{name:'整理音频'}));
 await waitFor(()=>expect(rowsOf(ui.container).voice3).not.toBe('6'));
 const fresh=render(<ProAudioTimeline {...props} document={next} ranges={compositionTimeRanges(next,schema)}/>);
 await waitFor(()=>expect(fresh.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(7));
 expect(rowsOf(ui.container)).toEqual(rowsOf(fresh.container));
});

function linkedVideo(editableTiming=true){
 const Video=defineMediaComponent({id:'bound-video',asset:{$asset:'d'.repeat(64),kind:'video',name:'founder.mp4'}});
 const Scene=defineComponent({id:'bound-scene',parameters:{clip:field.component({label:'Founder',component:Video,timing:{start:1,duration:4},editableTiming})},component:()=>null});
 const composition=defineComposition({id:'bound',component:Scene,width:100,height:100,fps:30,duration:10}),schema=discoverComposition(composition);
 let document=createCompositionDocument(schema);const video=(document.instances[document.rootInstanceId].values.clip as InstanceReference).$instance;
 document=editCompositionAudio(document,schema,{operation:'link-video',instanceId:video,stream:1,expectedRevision:document.revision});
 const sound=document.instances[video].sounds![0].$instance;intervals.set(sound,[{start:1,end:4}]);
 return {composition,schema,document,video,sound};
}
function renderLinked(editableTiming:boolean){
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId=1;pointerType='mouse';});
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),0));
 vi.stubGlobal('cancelAnimationFrame',clearTimeout);
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:1000,width:1000,x:0,y:0,toJSON(){}}));
 const fixture=linkedVideo(editableTiming),handlers=vi.fn((_id:string,_mode:string,_range?:unknown,_select?:string)=>({onPointerDown(){},onClick(){},onKeyDown(){}})),linkVideo=vi.fn(),select=vi.fn();
 const ui=render(<ProAudioTimeline document={fixture.document} schema={fixture.schema} composition={fixture.composition} geometry={{width:1000,scroll:0,pixelsPerSecond:100}} handlers={handlers} linkVideo={linkVideo} select={select}
  resources={{} as CompositionResources} grid={100} ranges={compositionTimeRanges(fixture.document,fixture.schema)} dragging={false} locked={false} time={0} selected={[]} renderDetails={()=>null}/>);
 return {...fixture,ui,handlers,linkVideo};
}

it('drags a sound bound to a video by editing that video, and says so',async()=>{
 const {ui,handlers,linkVideo,video,sound}=renderLinked(true);
 await waitFor(()=>expect(ui.container.querySelector(`[data-audio-clip-id="${sound}"]`)).toBeTruthy());
 // The video is edited from its own edges; the pressed sound stays selected.
 for(const mode of ['move','start','end'])expect(handlers).toHaveBeenCalledWith(video,mode,undefined,sound);
 expect(handlers.mock.calls.some(call=>call[0]===sound)).toBe(false);
 const clip=ui.container.querySelector<HTMLElement>(`[data-audio-clip-id="${sound}"]`)!;
 expect(clip.dataset.linkedVideo).toBe(video);
 expect(clip.querySelector('[title]')?.getAttribute('title')).toContain('拖动会同步调整这段视频的时间');
 expect((ui.getByRole('button',{name:'调整视频Founder结束时间'}) as HTMLButtonElement).disabled).toBe(false);
 fireEvent.pointerOver(clip);expect(linkVideo).toHaveBeenLastCalledWith(sound);
 fireEvent.pointerDown(clip,{button:0});expect(linkVideo).toHaveBeenLastCalledWith(sound,true);
 fireEvent.pointerOut(clip);expect(linkVideo).toHaveBeenLastCalledWith(undefined);
});

it('explains a bound sound whose video timing is fixed by code instead of silently ignoring drags',async()=>{
 const {ui,linkVideo,sound}=renderLinked(false);
 await waitFor(()=>expect(ui.container.querySelector(`[data-audio-clip-id="${sound}"]`)).toBeTruthy());
 const clip=ui.container.querySelector<HTMLElement>(`[data-audio-clip-id="${sound}"]`)!;
 expect(clip.querySelector('[title]')?.getAttribute('title')).toContain('这段视频的时间由创作代码固定');
 expect((ui.getByRole('button',{name:'调整视频Founder结束时间'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.pointerOver(clip);expect(linkVideo).not.toHaveBeenCalled();
});

it('shows why a sound could not be read, instead of a generic notice',async()=>{
 const {ui,sound}=(()=>{const fixture=linkedVideo(true);intervals.set(fixture.sound,new Error('Audio stream 1 is unavailable'));
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:1000,width:1000,x:0,y:0,toJSON(){}}));
  const ui=render(<ProAudioTimeline document={fixture.document} schema={fixture.schema} composition={fixture.composition} geometry={{width:1000,scroll:0,pixelsPerSecond:100}} handlers={()=>({onPointerDown(){},onClick(){},onKeyDown(){}})}
   resources={{} as CompositionResources} grid={100} ranges={compositionTimeRanges(fixture.document,fixture.schema)} dragging={false} locked={false} time={0} selected={[]} renderDetails={()=>null}/>);
  return {ui,sound:fixture.sound};})();
 await waitFor(()=>expect(ui.container.textContent).toContain('读取失败：Audio stream 1 is unavailable'));
 expect(ui.container.querySelector(`[data-audio-clip-id="${sound}"]`)).toBeNull();
});

it('heads each audio group with one heading spanning its lanes, marked while one of its sounds is selected',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:1000,width:1000,x:0,y:0,toJSON(){}}));
 const fixture=linkedVideo(true),props={document:fixture.document,schema:fixture.schema,composition:fixture.composition,geometry:{width:1000,scroll:0,pixelsPerSecond:100},handlers:()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),
  resources:{} as CompositionResources,grid:100,ranges:compositionTimeRanges(fixture.document,fixture.schema),dragging:false,locked:false,time:0,renderDetails:()=>null};
 const ui=render(<ProAudioTimeline {...props} selected={[]}/>);
 await waitFor(()=>expect(ui.container.querySelector(`[data-audio-clip-id="${fixture.sound}"]`)).toBeTruthy());
 const heading=ui.container.querySelector<HTMLElement>(`[data-audio-owner="${fixture.video}"]`)!;
 // No separate title bar: the group's name sits in the heading column beside its lane.
 expect(heading.closest('.studio-pro-audio-group-row')?.querySelector('[data-audio-lane="0"]')).toBeTruthy();
 expect(heading.textContent).toContain('Founder');expect(heading.textContent).toContain('1 段声音');
 expect(ui.container.querySelectorAll('.studio-pro-audio-row .studio-timeline-heading')).toHaveLength(0);
 expect(heading.hasAttribute('data-selected')).toBe(false);
 ui.rerender(<ProAudioTimeline {...props} selected={[fixture.sound]}/>);
 expect(heading.hasAttribute('data-selected')).toBe(true);
 expect(ui.container.querySelector(`[data-audio-clip-id="${fixture.sound}"] [data-slot="audio-clip"]`)?.hasAttribute('data-selected')).toBe(true);
 // Expanding never hides sounds: the group becomes an overview strip and each
 // sound gets its own row, with its clip beside its name.
 fireEvent.click(heading.querySelector('.studio-pro-audio-toggle')!);
 expect((heading.closest('.studio-pro-audio-group-row') as HTMLElement).style.height).toBe('30px');
 expect(ui.container.querySelector('.studio-pro-audio-summary>span')).toBeNull();
 const row=ui.container.querySelector<HTMLElement>(`[data-audio-sound="${fixture.sound}"]`)!;
 expect(row.querySelector(`[data-audio-clip-id="${fixture.sound}"]`)).toBeTruthy();
 expect(row.querySelector('.studio-pro-audio-sound-name')?.textContent).toContain('founder.mp4');
 expect(row.querySelector('.studio-pro-audio-sound-heading')?.hasAttribute('data-selected')).toBe(true);
 // As with layers, only a sound with keyframe tracks can open them; they sit beneath its row.
 expect(row.querySelector('button.studio-pro-audio-toggle')).toBeNull();
 ui.rerender(<ProAudioTimeline {...props} selected={[fixture.sound]} keyframed={new Set([fixture.sound])} renderDetails={id=><div data-testid="tracks">{id}</div>}/>);
 fireEvent.click(row.querySelector('button.studio-pro-audio-toggle')!);
 expect(row.nextElementSibling?.matches(`[data-audio-details="${fixture.sound}"]`)).toBe(true);
 expect(row.nextElementSibling?.textContent).toBe(fixture.sound);
});

it('selects, mutes and solos a whole group from its heading',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:1000,width:1000,x:0,y:0,toJSON(){}}));
 const sound=defineAudioComponent({id:'group-sound',asset:{$asset:'e'.repeat(64),kind:'audio',name:'cue.wav'}});
 const root=defineComponent({id:'group-root',parameters:{sound:field.component({label:'Sound',component:sound})},component:()=>null});
 const composition=defineComposition({id:'group',component:root,width:100,height:100,fps:30,duration:10}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const owner=document.instances[document.rootInstanceId],declared=(owner.values.sound as {$instance:string}).$instance;
 owner.sounds=['a','b','c'].map((id,index)=>{document.instances[id]={...structuredClone(document.instances[declared]),timing:{start:index*3,duration:2}};intervals.set(id,[{start:index*3,end:index*3+2}]);return {$instance:id};});
 intervals.set(declared,[{start:9,end:10}]);
 document.instances.b.values.muted=true;
 const selectMany=vi.fn(),commit=vi.fn(async()=>{}),toggleSolo=vi.fn();
 const props={schema,composition,geometry:{width:1000,scroll:0,pixelsPerSecond:100},handlers:()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),resources:{} as CompositionResources,grid:100,dragging:false,locked:false,time:0,renderDetails:()=>null,selectMany,commit,toggleSolo,toggleMuted:vi.fn()};
 const ui=render(<ProAudioTimeline {...props} document={document} ranges={compositionTimeRanges(document,schema)} selected={[]} soloIds={new Set(['a'])}/>);
 await waitFor(()=>expect(ui.container.querySelectorAll('[data-audio-clip-id]')).toHaveLength(4));
 const ids=[declared,'a','b','c'].sort();
 fireEvent.click(ui.getByRole('button',{name:'选中整组：工程音频'}));
 expect([...selectMany.mock.calls[0][0]].sort()).toEqual(ids);
 // One muted of four: partial. Pressing mutes the rest in one saved edit.
 const mute=ui.getByRole('button',{name:'作品静音整组：工程音频'});
 expect(mute.getAttribute('aria-pressed')).toBe('mixed');
 fireEvent.click(mute);
 await waitFor(()=>expect(commit).toHaveBeenCalledOnce());
 const [operations,revision]=commit.mock.calls[0] as unknown as [{type:string;instanceId:string;parameter:string;value:unknown}[],number];
 expect(revision).toBe(document.revision);
 expect(operations.map(item=>item.instanceId).sort()).toEqual(ids.filter(id=>id!=='b'));
 expect(operations.every(item=>item.type==='edit'&&item.parameter==='muted'&&item.value===true)).toBe(true);
 // Solo adds the sounds not yet soloed; it stays a preview-only session change.
 const solo=ui.getByRole('button',{name:'临时独奏整组：工程音频'});
 expect(solo.getAttribute('aria-pressed')).toBe('mixed');
 fireEvent.click(solo);
 expect(toggleSolo.mock.calls.map(call=>call[0]).sort()).toEqual(ids.filter(id=>id!=='a'));
 // With every sound selected the heading carries the selection marks.
 ui.rerender(<ProAudioTimeline {...props} document={document} ranges={compositionTimeRanges(document,schema)} selected={ids} soloIds={new Set(ids)}/>);
 expect(ui.container.querySelector(`[data-audio-owner="${document.rootInstanceId}"]`)?.hasAttribute('data-selected')).toBe(true);
 expect(ui.getByRole('button',{name:'临时独奏整组：工程音频'}).getAttribute('aria-pressed')).toBe('true');
});

it('shows each sound’s keyframes on its own clips, collapsed or expanded, like layer bars',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:0,bottom:1000,height:1000,left:0,right:1000,width:1000,x:0,y:0,toJSON(){}}));
 const fixture=linkedVideo(true),renderKeys=vi.fn((id:string,within?:readonly {start:number;end:number}[])=><i data-keys={id} data-within={JSON.stringify(within?.map(span=>[span.start,span.end])??null)}/>);
 const props={document:fixture.document,schema:fixture.schema,composition:fixture.composition,geometry:{width:1000,scroll:0,pixelsPerSecond:100},handlers:()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),
  resources:{} as CompositionResources,grid:100,ranges:compositionTimeRanges(fixture.document,fixture.schema),dragging:false,locked:false,time:0,selected:[],keyframed:new Set([fixture.sound]),renderKeys,renderDetails:()=><div/>};
 const ui=render(<ProAudioTimeline {...props}/>);
 await waitFor(()=>expect(ui.container.querySelector(`[data-keys="${fixture.sound}"]`)).toBeTruthy());
 // Collapsed: on the shared lane, limited to this sound's clip.
 const keys=()=>ui.container.querySelector<HTMLElement>(`[data-keys="${fixture.sound}"]`);
 expect(keys()!.closest('[data-audio-lane]')).toBeTruthy();expect(keys()!.dataset.within).toBe('[[1,4]]');
 // Expanded: on the sound's own row; hidden while its tracks are open, as on a layer.
 fireEvent.click(ui.container.querySelector(`[data-audio-owner="${fixture.video}"] .studio-pro-audio-toggle`)!);
 expect(keys()!.closest(`[data-audio-sound="${fixture.sound}"]`)).toBeTruthy();expect(keys()!.dataset.within).toBe('null');
 fireEvent.click(ui.container.querySelector(`[data-audio-sound="${fixture.sound}"] button.studio-pro-audio-toggle`)!);
 expect(keys()).toBeNull();
});

it('renders a silent audio lane matching Standard when the project has no audio',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 const root=defineComponent({id:'silent-root',parameters:{},component:()=>null});
 const composition=defineComposition({id:'silent',component:root,width:100,height:100,fps:30,duration:4}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const handlers=()=>({onPointerDown(){},onClick(){},onKeyDown(){}}),geometry={width:400,scroll:20,pixelsPerSecond:100};
 const common={document,schema,resources:{} as CompositionResources,composition:undefined,geometry,grid:100,ranges:new Map(),handlers:handlers as never,dragging:false,locked:false,time:0,selected:[] as const,renderDetails:()=>null};

 const withAgent=render(<StudioFeaturesProvider value={studioFeatures()}><ProAudioTimeline {...common}/></StudioFeaturesProvider>);
 expect(withAgent.container.querySelector('.studio-pro-audio-empty-heading')?.textContent).toContain('无音轨');
 const silence=withAgent.container.querySelector<HTMLElement>('.studio-pro-audio-silence');
 expect(silence?.style.left).toBe('-20px');
 expect(silence?.style.width).toBe('400px');
 expect(silence?.textContent).toContain('需要配乐或音效时');
 cleanup();

 const withoutAgent=render(<StudioFeaturesProvider value={studioFeatures({agent:false})}><ProAudioTimeline {...common}/></StudioFeaturesProvider>);
 expect(withoutAgent.container.querySelector('.studio-pro-audio-empty-heading')?.textContent).toContain('无音轨');
 expect(withoutAgent.container.querySelector('.studio-pro-audio-silence .studio-standard-silence-label')).toBeNull();
});
