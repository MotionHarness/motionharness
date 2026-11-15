import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {createPlaybackController} from '../src/studio/playback.js';
import {createStudioSession} from '../src/studio/session.js';
const definition=defineComponent({id:'root',parameters:{gain:field.number({label:'Gain',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}]}})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'test',component:definition,width:100,height:100,duration:2,fps:30}));
it('controls transient state without modifying work and checks identity/revision',()=>{
 const doc=createCompositionDocument(schema),before=JSON.stringify(doc),playback=createPlaybackController({duration:2}),session=createStudioSession(doc,schema,'one',playback);
 session.dispatch({type:'playback',operation:{type:'play'}});session.dispatch({type:'playback',operation:{type:'seek',time:.5}});
 expect(session.read().playback.playing).toBe(false);session.dispatch({type:'timeline',operation:{type:'step',direction:1}});expect(session.read().playback.time).toBeCloseTo(16/30);
 session.dispatch({type:'viewport',operation:{type:'zoom',scale:2,anchor:{x:0,y:0}}});expect(session.read().viewport.scale).toBe(2);
 const key=doc.instances[doc.rootInstanceId].tracks.gain.keyframes[0];session.dispatch({type:'select',instances:[doc.rootInstanceId],keyframes:{keys:[{instanceId:doc.rootInstanceId,parameter:'gain',keyframeId:key.id}]}});expect(session.read().selection.keys).toHaveLength(1);
 const snapshot=session.read();expect(()=>session.dispatch({type:'select',instances:['missing']})).toThrow();expect(session.read()).toBe(snapshot);
 expect(()=>session.dispatch({type:'playback',operation:{type:'pause'}},0)).toThrow(/changed/);expect(JSON.stringify(doc)).toBe(before);
 const next=structuredClone(doc);next.revision++;delete next.instances[next.rootInstanceId].tracks.gain;session.sync(next,schema,'two');expect(session.read().selection.keys).toEqual([]);expect(session.read().buildId).toBe('two');
 session.dispose();expect(()=>session.dispatch({type:'select'})).toThrow(/closed/);
});
it('timeline membership is a per-session display choice, not visibility or keyframe mutation',()=>{
 const doc=createCompositionDocument(schema),before=JSON.stringify(doc),playback=createPlaybackController({duration:2}),session=createStudioSession(doc,schema,'one',playback);
 session.dispatch({type:'layer-display',instanceId:doc.rootInstanceId,visible:false});expect(session.read().hiddenTimelineInstances).toEqual([doc.rootInstanceId]);expect(JSON.stringify(doc)).toBe(before);
 session.dispatch({type:'layer-display',instanceId:doc.rootInstanceId,visible:true});expect(session.read().hiddenTimelineInstances).toEqual([]);expect(()=>session.dispatch({type:'layer-display',instanceId:'missing',visible:false})).toThrow();session.dispose();
});
it('requires explicit key selections and rejects legacy grouping without changing session state',()=>{
 const doc=createCompositionDocument(schema),before=structuredClone(doc),session=createStudioSession(doc,schema,'one',createPlaybackController({duration:2}));
 const keys=doc.instances[doc.rootInstanceId].tracks.gain.keyframes.map(key=>({instanceId:doc.rootInstanceId,parameter:'gain',keyframeId:key.id}));
 session.dispatch({type:'select',keyframes:{keys}});
 expect(session.read().selection.keys).toHaveLength(2);
 const snapshot=session.read();
 for(const keyframes of [{groupIds:['old']},{keys,groupIds:['old']},{},{keys:null},{keys:''},null]){
  expect(()=>session.dispatch({type:'select',keyframes} as Parameters<typeof session.dispatch>[0])).toThrow(/selection field|keys must be an array/);
  expect(session.read()).toBe(snapshot);
 }
 session.dispatch({type:'select',keyframes:{keys:[]}});expect(session.read().selection.keys).toEqual([]);
 expect(doc).toEqual(before);session.dispose();
});
it('isolates scrolling and zooming from editor snapshots while control revisions stay current',()=>{
 const doc=createCompositionDocument(schema),playback=createPlaybackController({duration:2}),session=createStudioSession(doc,schema,'one',playback);
 const editor=session.readEditor(),revision=session.read().revision;
 session.dispatch({type:'timeline',operation:{type:'zoom',pixelsPerSecond:200,anchorPixel:0}});
 session.dispatch({type:'timeline',operation:{type:'scroll',delta:50}});
 expect(session.readEditor()).toBe(editor);expect(session.read().timeline.scroll).toBe(50);
 expect(session.read().revision).toBe(revision+2);
 expect(()=>session.dispatch({type:'select'},revision)).toThrow(/changed/);
 session.dispatch({type:'select',instances:[doc.rootInstanceId]});
 expect(session.readEditor()).toBe(session.read());expect(session.readEditor().timeline.scroll).toBe(50);
 playback.dispatch({type:'seek',time:1});expect(session.readEditor().playback.time).toBe(1);
 session.dispose();
});
it('retains the chosen occurrence through consecutive moves, branch crossing and undo',async()=>{
 const {editCompositionTimeRemap}=await import('@motionharness/core/composition');const {editCompositionWithReceipt}=await import('@motionharness/core/composition-keyframes');
 let doc=createCompositionDocument(schema);doc.settings.duration=4;doc.instances[doc.rootInstanceId].tracks.gain.keyframes=[{id:'key',time:.5,value:1,easing:'linear'}];doc=editCompositionTimeRemap(doc,schema,{instanceId:doc.rootInstanceId,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:2,value:2},{time:4,value:0}]}});
 const playback=createPlaybackController({duration:4}),session=createStudioSession(doc,schema,'one',playback),ref={instanceId:doc.rootInstanceId,parameter:'gain',keyframeId:'key',occurrenceTime:3.5};session.dispatch({type:'select',keyframes:{keys:[ref]}});
 const move=(delta:number,late=false)=>{const body={operation:'move' as const,keys:session.read().selection.keys,delta,expectedRevision:doc.revision},receipt=editCompositionWithReceipt(doc,schema,'keyframes/selection',body),next=receipt.document;if(!late)session.acceptEdit(next.revision,{route:'keyframes/selection',body,keyframeOccurrences:receipt.keyframeOccurrences});session.sync(next,structuredClone(schema),'one');if(late)session.acceptEdit(next.revision,{route:'keyframes/selection',body,keyframeOccurrences:receipt.keyframeOccurrences});doc=next;};
 move(.1);expect(session.read().selection.keys[0].occurrenceTime).toBeCloseTo(3.6);move(.1,true);expect(session.read().selection.keys[0].occurrenceTime).toBeCloseTo(3.7);
 const before=doc;move(-2.2);expect(session.read().selection.keys[0].occurrenceTime).toBeCloseTo(1.5);session.sync({...before,revision:doc.revision+1},schema,'one');expect(session.read().selection.keys[0].occurrenceTime).toBeCloseTo(3.7);session.dispose();
});
it('publishes marker selection with its occurrence, retaining targets and pruning deleted/stale occurrences',async()=>{
 const {editCompositionMarkers}=await import('@motionharness/core/composition-markers');
 let doc=createCompositionDocument(schema);doc=editCompositionMarkers(doc,schema,{operation:'upsert',markers:[{id:'cut',timeSpace:'project',start:.5,end:1,label:'切换'}],expectedRevision:doc.revision});
 const playback=createPlaybackController({duration:2}),session=createStudioSession(doc,schema,'one',playback);
 session.dispatch({type:'select',instances:[doc.rootInstanceId],markers:[{id:'cut',occurrenceTime:.75}]});expect(session.read().selection).toMatchObject({instances:[doc.rootInstanceId],markers:[{id:'cut',occurrenceTime:.75}]});
 expect(()=>session.dispatch({type:'select',markers:[{id:'cut',occurrenceTime:1.5}]})).toThrow(/occurrence/);
 const moved=editCompositionMarkers(doc,schema,{operation:'upsert',markers:[{id:'cut',start:1,end:1.5}],expectedRevision:doc.revision});session.sync(moved,schema,'one');expect(session.read().selection.markers).toEqual([{id:'cut'}]);
 const removed=editCompositionMarkers(moved,schema,{operation:'remove',ids:['cut'],expectedRevision:moved.revision});session.sync(removed,schema,'one');expect(session.read().selection.markers).toEqual([]);session.dispose();
});

it('uses the applied batch receipt after duration changes and a later move crosses occurrences',async()=>{
 const {editCompositionTimeRemap}=await import('@motionharness/core/composition');
 const {editCompositionWithReceipt}=await import('@motionharness/core/composition-keyframes');
 let doc=createCompositionDocument(schema);doc.settings.duration=4;
 doc.instances[doc.rootInstanceId].tracks.gain.keyframes=[{id:'key',time:.5,value:1,easing:'linear'}];
 doc=editCompositionTimeRemap(doc,schema,{instanceId:doc.rootInstanceId,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:2,value:2},{time:4,value:0}]}});
 const session=createStudioSession(doc,schema,'one',createPlaybackController({duration:4}));
 const ref={instanceId:doc.rootInstanceId,parameter:'gain',keyframeId:'key',occurrenceTime:3.5};
 session.dispatch({type:'select',keyframes:{keys:[ref]}});
 const body={expectedRevision:doc.revision,operations:[
  {type:'settings',settings:{duration:3.75}},
  {type:'keyframes/selection',operation:'move',keys:[ref],delta:1},
  {type:'keyframes/selection',operation:'move',keys:[{...ref,occurrenceTime:3.75}],delta:-2.25},
 ]};
 const receipt=editCompositionWithReceipt(doc,schema,'batch',body);
 expect(receipt.keyframeOccurrences.map(key=>key.occurrenceTime)).toEqual([3.75,1.5]);
 expect(receipt.document).not.toHaveProperty('keyframeOccurrences');
 session.acceptEdit(receipt.document.revision,{route:'batch',body,keyframeOccurrences:receipt.keyframeOccurrences});
 session.sync(receipt.document,schema,'one');
 expect(session.read().selection.keys[0].occurrenceTime).toBe(1.5);
 expect(receipt.document.instances[doc.rootInstanceId].tracks.gain.keyframes[0].time).toBe(1.5);
 session.dispose();
});
