// @vitest-environment jsdom
import {useState,useSyncExternalStore} from 'react';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers} from '@motionharness/core/composition-markers';
import {createStudioSession,type StudioOperation} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';
import {useTimeMarkers} from '../src/studio/useTimeMarkers.js';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';
import {TimeEditingToolbar} from '../src/components/timeline/TimeEditingToolbar.js';

afterEach(cleanup);
const Child=defineComponent({id:'child',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}]}})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'marker-focus',width:100,height:100,duration:3,fps:30,
 component:defineComponent({id:'root',parameters:{child:field.component({label:'Child',component:Child})},component:()=>null})}));
function fixture(){
 const document=createCompositionDocument(schema),playback=createPlaybackController({duration:3}),session=createStudioSession(document,schema,'build',playback);
 const id=Object.keys(document.instances).find(id=>id!==document.rootInstanceId)!;
 return {document,playback,session,id};
}

it.each<StudioOperation>([
 {type:'playback',operation:{type:'seek',time:0}},
 {type:'playback',operation:{type:'seek',time:1}},
 {type:'playback',operation:{type:'play'}},
 {type:'playback',operation:{type:'pause'}},
 {type:'timeline',operation:{type:'step',direction:1}},
 {type:'timeline',operation:{type:'seek',time:2}},
])('moves marker intent to the timeline for $type $operation.type without dropping layer selection',operation=>{
 const {session,id}=fixture();session.dispatch({type:'select',instances:[id]});
 expect(session.read().markerInstanceId).toBe(id);
 session.dispatch(operation);
 expect(session.read().markerInstanceId).toBeUndefined();expect(session.readEditor().markerInstanceId).toBeUndefined();
 expect(session.read().selection.instances).toEqual([id]);
 session.dispatch({type:'select',instances:[id]});expect(session.read().markerInstanceId).toBe(id);
 session.dispose();
});

it('preserves intent through internal playback, zoom and document updates, and resets it for multiple owners or a new build',()=>{
 const {document,playback,session,id}=fixture(),before=JSON.stringify(document);
 session.dispatch({type:'select',instances:[id]});
 playback.dispatch({type:'seek',time:1});playback.dispatch({type:'pause'});
 session.dispatch({type:'timeline',operation:{type:'zoom',pixelsPerSecond:100,anchorPixel:0}});
 session.dispatch({type:'layer-display',instanceId:id,visible:false});
 session.sync({...document,revision:1},schema,'build');
 expect(session.read().markerInstanceId).toBe(id);expect(JSON.stringify(document)).toBe(before);
 session.dispatch({type:'select',instances:[id,document.rootInstanceId]});expect(session.read().markerInstanceId).toBeUndefined();
 session.dispatch({type:'marker-focus',instanceId:id});expect(session.read().selection.instances).toHaveLength(2);
 session.sync({...document,revision:2},schema,'new-build');expect(session.read().markerInstanceId).toBeUndefined();
 session.dispose();
});

it('targets the keyframe owner without requiring a selected layer and clears intent on an empty selection',()=>{
 const {document,session,id}=fixture(),key=document.instances[id].tracks.x.keyframes[0];
 session.dispatch({type:'select',keyframes:{keys:[{instanceId:id,parameter:'x',keyframeId:key.id}]}});
 expect(session.read().markerInstanceId).toBe(id);expect(session.read().selection.instances).toEqual([]);
 const before=session.read();expect(()=>session.dispatch({type:'marker-focus',instanceId:'missing'})).toThrow();expect(session.read()).toBe(before);
 session.dispatch({type:'select'});expect(session.read().markerInstanceId).toBeUndefined();session.dispose();
});

it('creates layer or timeline markers from the toolbar and M using current intent, and preserves comment focus',async()=>{
 const f=fixture(),{session,id}=f;let document=f.document;
 const command=vi.fn(),error=vi.fn();
 function App(){
  const [doc,setDoc]=useState(document),view=useSyncExternalStore(session.subscribe,session.read,session.read);
  const markers=useTimeMarkers({document:doc,schema,session,selected:view.selection.markers,locked:false,label:'AI 标记',pause:()=>f.playback.dispatch({type:'pause'}),seek:time=>f.playback.dispatch({type:'seek',time}),error,
   command:async body=>{command(body);document=editCompositionMarkers(document,schema,{...body,expectedRevision:document.revision} as any);session.sync(document,schema,'build');setDoc(document);return {document};}});
  useStudioShortcuts({locked:false,addMarker:()=>void markers.addFocusedMarker(),toggle:()=>session.dispatch({type:'playback',operation:{type:session.read().playback.playing?'pause':'play'}}),step:direction=>session.dispatch({type:'timeline',operation:{type:'step',direction}})});
  return <UiProvider><div tabIndex={0} data-testid="canvas"/><TimeEditingToolbar markerLayerName={view.markerInstanceId?'Child':undefined} locked={false} addingMarker={markers.addingMarker} creationColor={markers.creationColor} pointActive={false} onPointActiveChange={()=>{}} retimeOpen={false} hasRetimeTarget={false} addMarker={()=>void markers.addFocusedMarker()} openMarkerSettings={()=>{}} closeRetime={()=>{}} addSpeedPoint={()=>{}}/><output>{markers.markerEditor?.focusNotes?'notes':''}</output></UiProvider>;
 }
 const ui=render(<App/>),button=ui.getByRole('button',{name:'AI 标记'}),canvas=ui.getByTestId('canvas');
 act(()=>{session.dispatch({type:'playback',operation:{type:'seek',time:.8}});session.dispatch({type:'select',instances:[id]});});
 expect(button.title).toContain('Child');fireEvent.click(button);
 await waitFor(()=>expect(command).toHaveBeenCalledTimes(1));
 expect(command.mock.calls[0][0].markers[0]).toMatchObject({target:{kind:'instance',instanceId:id},start:.8,timeSpace:'project'});
 expect(ui.getByText('notes')).toBeTruthy();
 act(()=>session.dispatch({type:'playback',operation:{type:'seek',time:1.2}}));
 expect(button.title).toContain('时间线');expect(session.read().selection.instances).toEqual([id]);
 fireEvent.keyDown(canvas,{key:'m'});await waitFor(()=>expect(command).toHaveBeenCalledTimes(2));
 expect(command.mock.calls[1][0].markers[0].target).toBeUndefined();expect(command.mock.calls[1][0].markers[0].start).toBe(1.2);
 act(()=>session.dispatch({type:'select',instances:[id]}));
 fireEvent.keyDown(canvas,{key:' ',code:'Space'});fireEvent.keyDown(canvas,{key:' ',code:'Space'});
 expect(button.title).toContain('时间线');fireEvent.click(button);await waitFor(()=>expect(command).toHaveBeenCalledTimes(3));
 expect(command.mock.calls[2][0].markers[0].target).toBeUndefined();
 act(()=>session.dispatch({type:'marker-focus',instanceId:id}));fireEvent.keyDown(canvas,{key:'m'});
 await waitFor(()=>expect(command).toHaveBeenCalledTimes(4));expect(command.mock.calls[3][0].markers[0].target.instanceId).toBe(id);
 expect(error.mock.calls.every(([message])=>message==='')).toBe(true);
 ui.unmount();session.dispose();
});
