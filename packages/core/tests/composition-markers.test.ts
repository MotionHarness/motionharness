import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionTimeRemap,editCompositionParameter,setCompositionKeyframe,editCompositionTiming} from '../src/composition/document.js';
import {editCompositionMarkers,listCompositionMarkers,listCompositionMarkerTypes} from '../src/composition/markers.js';
import {compositionAssetUsages,editCompositionAssetLibrary} from '../src/composition/asset-library.js';
import {listCompositionKeyframes,editCompositionKeyframeSelection} from '../src/composition/keyframe-selection.js';
function fixture(){
 const Scene=defineComponent({id:'scene',parameters:{x:field.number({label:'X',default:0,animatable:true})},component:()=>null}),schema=discoverComposition(defineComposition({id:'markers',component:Scene,width:100,height:100,fps:30,duration:4}));
 let document=createCompositionDocument(schema);const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:document.rootInstanceId,asset,duration:3,expectedRevision:document.revision});
 const id=document.instances[document.rootInstanceId].sounds![0].$instance;
 const source={instanceId:id,asset,stream:0,duration:3};
 return {document,schema,id,asset,source};
}
it('keeps source identity, repeated points, held intervals and incremental manual labels',()=>{
 const f=fixture();let doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,expectedRevision:f.document.revision,remap:{keyframes:[{time:0,value:0},{time:1,value:2},{time:2,value:2},{time:4,value:0}]}});
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'word',timeSpace:'source',source:f.source,start:1,label:'A word'},{id:'hold',timeSpace:'source',source:f.source,start:2,label:'Hold'}],expectedRevision:doc.revision});
 const [word,held]=listCompositionMarkers(doc,f.schema);expect(word.occurrences.map(hit=>hit.start)).toEqual([.5,3]);expect(held.occurrences).toMatchObject([{start:1,end:2}]);
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'word',start:.9}],expectedRevision:doc.revision});expect(doc.timeMarkers!.word.label).toBe('A word');expect(doc.timeMarkers!.hold).toBeDefined();
});
it('retains old source originals as stale after replacement and copies attached marker identities when duplicating and trimming',()=>{
 const f=fixture();let doc=editCompositionMarkers(f.document,f.schema,{operation:'upsert',markers:[{id:'phrase',timeSpace:'source',source:f.source,start:.2,end:2.5,label:'Phrase'}],expectedRevision:f.document.revision});
 let split=editCompositionAudio(doc,f.schema,{operation:'duplicate',instanceId:f.id,expectedRevision:doc.revision});
 const copy=split.instances[split.rootInstanceId].sounds![1].$instance;
 split=editCompositionTiming(split,f.schema,{instanceId:f.id,timing:{start:0,duration:1},expectedRevision:split.revision});
 split=editCompositionTiming(split,f.schema,{instanceId:copy,timing:{start:1,offset:1,duration:2},expectedRevision:split.revision});const markers=listCompositionMarkers(split,f.schema);
 expect(markers).toHaveLength(2);expect(markers[1].id).not.toBe('phrase');expect(markers[1].lineageId).toBe('phrase');expect(markers.flatMap(m=>m.occurrences)).toMatchObject([{start:.2,end:1},{start:1,end:2.5}]);
 doc=editCompositionAssetLibrary(doc,f.schema,{operation:'put',reference:f.asset,expectedRevision:doc.revision});doc=editCompositionParameter(doc,f.schema,{instanceId:f.id,parameter:'asset',value:{...f.asset,$asset:'b'.repeat(64)},expectedRevision:doc.revision});
 const marker=listCompositionMarkers(doc,f.schema)[0];expect(marker.stale).toBe(true);expect(marker.occurrences).toEqual([]);expect(compositionAssetUsages(doc,f.schema).some(use=>use.kind==='marker'&&use.reference.$asset===f.asset.$asset)).toBe(true);
 expect(()=>editCompositionAssetLibrary(doc,f.schema,{operation:'remove',assetId:f.asset.$asset,expectedRevision:doc.revision})).toThrow(/referenced/);
});
it('lets ordinary keyframe edits move a selected project occurrence without using a fixed local-time delta',()=>{
 const f=fixture();let doc=setCompositionKeyframe(f.document,f.schema,{instanceId:f.document.rootInstanceId,parameter:'x',time:1,value:10,expectedRevision:f.document.revision});
 doc=editCompositionTimeRemap(doc,f.schema,{instanceId:doc.rootInstanceId,expectedRevision:doc.revision,remap:{keyframes:[{time:0,value:0},{time:2,value:2},{time:4,value:0}]}});
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'beat',timeSpace:'project',start:3.5,label:'Beat'}],expectedRevision:doc.revision});
 const key=listCompositionKeyframes(doc,f.schema).find(key=>key.parameter==='x')!;
 const aligned=editCompositionKeyframeSelection(doc,f.schema,{operation:'move',delta:.5,keys:[{instanceId:doc.rootInstanceId,parameter:'x',keyframeId:key.keyframeId,occurrenceTime:3}],expectedRevision:doc.revision});
 expect(aligned.instances[doc.rootInstanceId].tracks.x.keyframes[0].time).toBe(.5);
 expect(listCompositionMarkers(aligned,f.schema)[0].start).toBe(3.5);
});
it('projects explicit source looping and removes only a deleted clip’s attached markers',()=>{
 const f=fixture();let doc=editCompositionParameter(f.document,f.schema,{instanceId:f.id,parameter:'loop',value:true,expectedRevision:f.document.revision});
 doc.instances[f.id].timing.duration=4;
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'loop-beat',timeSpace:'source',source:{...f.source,duration:1},start:.5,label:'Beat'},{id:'project',timeSpace:'project',start:2,label:'Cut'}],expectedRevision:doc.revision});
 expect(listCompositionMarkers(doc,f.schema)[0].occurrences.map(hit=>hit.start)).toEqual([.5,1.5,2.5,3.5]);
 const deleted=editCompositionAudio(doc,f.schema,{operation:'remove',instanceId:f.id,expectedRevision:doc.revision});expect(Object.keys(deleted.timeMarkers!)).toEqual(['project']);
});

it('keeps the loop-end boundary open through a frozen parent clock',()=>{
 const f=fixture();let doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,expectedRevision:f.document.revision,remap:{keyframes:[{time:0,value:0},{time:1,value:1},{time:2,value:1},{time:4,value:2}]}});
 doc.instances[f.id].values.loop=true;
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'tail',timeSpace:'source',source:{...f.source,duration:1},start:.5,end:1,label:'Tail'}],expectedRevision:doc.revision});
 expect(listCompositionMarkers(doc,f.schema)[0].occurrences).toMatchObject([{start:.5,end:1,endInclusive:false},{start:3,end:4,endInclusive:false}]);
});
it('places a clip through ordinary timing at the destination project edge after changing playback direction',()=>{
 const f=fixture();let doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,expectedRevision:f.document.revision,remap:{keyframes:[{time:0,value:0},{time:2,value:2},{time:4,value:0}]}});
 doc.instances[f.id].timing={start:.5,duration:.5};
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'beat',timeSpace:'project',start:1.5,label:'Beat'}],expectedRevision:doc.revision});
 const aligned=editCompositionTiming(doc,f.schema,{instanceId:f.id,time:1.5,timeSpace:'project',edge:'start',expectedRevision:doc.revision});
 expect(aligned.instances[f.id].timing.start).toBe(1.5);
});
it('rejects an impossible project edge inside a hold but can bring an inactive clip back in parent time',()=>{
 const f=fixture();let doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,expectedRevision:f.document.revision,remap:{keyframes:[{time:0,value:0},{time:1,value:1},{time:2,value:1},{time:4,value:3}]}});
 doc.instances[f.id].timing={start:.2,duration:.5};doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'beat',timeSpace:'project',start:1.5,label:'Beat'}],expectedRevision:doc.revision});
 expect(()=>editCompositionTiming(doc,f.schema,{instanceId:f.id,time:1.5,timeSpace:'project',edge:'start',expectedRevision:doc.revision})).toThrow(/cannot place/);
 doc.instances[f.id].timing={start:10,duration:1};
 const aligned=editCompositionTiming(doc,f.schema,{instanceId:f.id,time:1,timeSpace:'parent',edge:'start',expectedRevision:doc.revision});expect(aligned.instances[f.id].timing.start).toBe(1);
});

it('shares color/type names, retains notes across partial updates, and never moves animations',()=>{
 const f=fixture();let doc=editCompositionMarkers(f.document,f.schema,{operation:'upsert',types:{'#CF7772':'切换'},markers:[{id:'a',timeSpace:'project',start:.5,label:'第一处',notes:'标题出现',color:'#cf7772'},{id:'b',timeSpace:'project',start:1.5,label:'第二处',color:'#cf7772'}],expectedRevision:f.document.revision});
 expect(listCompositionMarkers(doc,f.schema).map(m=>m.kind)).toEqual(['切换','切换']);expect(doc.markerTypes).toEqual({'#cf7772':'切换'});
 const instances=structuredClone(doc.instances);
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',types:{'#cf7772':'强调'},markers:[{id:'a',start:.8}],expectedRevision:doc.revision});
 expect(listCompositionMarkers(doc,f.schema).map(m=>m.kind)).toEqual(['强调','强调']);expect(doc.timeMarkers!.a.notes).toBe('标题出现');expect(doc.instances).toEqual(instances);
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',types:{'#cf7772':null},markers:[{id:'a',notes:null}],expectedRevision:doc.revision});expect(doc.timeMarkers!.a.notes).toBeUndefined();expect(listCompositionMarkers(doc,f.schema).every(m=>m.kind==='')).toBe(true);
});
it('rejects per-marker kind input and keeps palette changes explicit',()=>{
 const f=fixture();
 expect(()=>editCompositionMarkers(f.document,f.schema,{operation:'upsert',markers:[{id:'a',timeSpace:'project',start:0,label:'',kind:'phrase'}],expectedRevision:f.document.revision} as any)).toThrow(/kind.*input/);
 const doc=editCompositionMarkers(f.document,f.schema,{operation:'upsert',types:{'#ff0000':'phrase','#00ff00':'beat'},markers:[{id:'a',timeSpace:'project',start:0,label:'',color:'#ff0000'},{id:'b',timeSpace:'project',start:1,label:'',color:'#00ff00'}],expectedRevision:f.document.revision});
 expect(listCompositionMarkers(doc,f.schema).map(m=>m.kind)).toEqual(['phrase','beat']);
 expect(listCompositionMarkerTypes(doc,f.schema)).toEqual({'#ff0000':'phrase','#00ff00':'beat'});
 expect(doc.timeMarkers!.a).not.toHaveProperty('kind');
});
it('uses the updated parent clock in an atomic timing batch and rolls back impossible targets',async()=>{
 const {applyCompositionBatch}=await import('../src/composition/batch.js');const f=fixture();
 let doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.document.rootInstanceId,expectedRevision:f.document.revision,remap:{keyframes:[{time:0,value:0},{time:4,value:8}]}});
 const operations=[{type:'time-remap' as const,instanceId:doc.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:4,value:4}]}},{type:'timing' as const,instanceId:f.id,time:2,edge:'start' as const,timeSpace:'project' as const}];
 const moved=applyCompositionBatch(doc,f.schema,{expectedRevision:doc.revision,operations});expect(moved.instances[f.id].timing.start).toBe(2);expect(moved.instances[f.id].tracks).toEqual(doc.instances[f.id].tracks);
 const before=structuredClone(doc);expect(()=>applyCompositionBatch(doc,f.schema,{expectedRevision:doc.revision,operations:[...operations,{type:'timing',instanceId:f.id,time:10,edge:'start',timeSpace:'project'}]})).toThrow();expect(doc).toEqual(before);
 expect(()=>editCompositionTiming(doc,f.schema,{instanceId:f.id,timing:{start:0},time:1,edge:'start',timeSpace:'project',expectedRevision:doc.revision} as any)).toThrow(/not both/);
});
it('moving a legacy cut sound preserves inherited windows and fade envelopes, including a frozen parent',()=>{
 const f=fixture();let doc=structuredClone(f.document);delete doc.instances[f.id].timing.duration;doc.instances[f.id].values.fadeIn=2;
 doc.instances[f.id].timing={start:1,offset:1};doc.instances[f.id].fadeWindow={start:-1};const right=f.id;
 const before=doc.instances[right];const moved=editCompositionTiming(doc,f.schema,{instanceId:right,time:1,edge:'start',timeSpace:'parent',expectedRevision:doc.revision});expect(moved.instances[right]).toEqual(before);
 let frozen=editCompositionTimeRemap(doc,f.schema,{instanceId:doc.rootInstanceId,expectedRevision:doc.revision,remap:{keyframes:[{time:0,value:1},{time:4,value:1}]}});
 expect(editCompositionTiming(frozen,f.schema,{instanceId:right,time:1,edge:'start',timeSpace:'parent',expectedRevision:frozen.revision}).instances[right]).toEqual(before);
});
it('keeps an unnamed used color unclassified when adding a new palette type',()=>{
 const f=fixture();let doc=editCompositionMarkers(f.document,f.schema,{operation:'upsert',markers:[{id:'manual',timeSpace:'project',start:0,label:'Manual'}],expectedRevision:f.document.revision});
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',types:{'#ff0000':'beat'},markers:[{id:'beat',timeSpace:'project',start:1,label:'Beat',color:'#ff0000'}],expectedRevision:doc.revision});
 const [manual,beat]=listCompositionMarkers(doc,f.schema);expect(manual.kind??'').toBe('');expect(beat.kind).toBe('beat');expect(beat.color).not.toBe(manual.color);
});

it('changing a marker color only reclassifies that marker',()=>{
 const f=fixture();let doc=editCompositionMarkers(f.document,f.schema,{operation:'upsert',types:{'#ff0000':'beat'},markers:[{id:'a',timeSpace:'project',start:0,label:'',color:'#ff0000'},{id:'b',timeSpace:'project',start:1,label:'',color:'#ff0000'}],expectedRevision:f.document.revision});
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'a',color:null}],expectedRevision:doc.revision});const [a,b]=listCompositionMarkers(doc,f.schema);expect(a.kind??'').toBe('');expect(b.kind).toBe('beat');expect(a.color).not.toBe(b.color);
});

it('resolves known asset hashes for audio and source markers without guessing missing metadata',()=>{
 const f=fixture();
 let doc=editCompositionAudio(f.document,f.schema,{operation:'add',ownerId:f.document.rootInstanceId,asset:f.asset.$asset,expectedRevision:f.document.revision});
 const added=doc.instances[doc.rootInstanceId].sounds![1].$instance;
 expect(doc.instances[added].values.asset).toEqual(f.asset);
 doc=editCompositionMarkers(doc,f.schema,{operation:'upsert',markers:[{id:'hash',timeSpace:'source',start:.2,label:'Hash source',source:{...f.source,asset:f.asset.$asset}}],expectedRevision:doc.revision});
 expect(doc.timeMarkers!.hash.source?.asset).toEqual(f.asset);
 expect(()=>editCompositionAudio(doc,f.schema,{operation:'add',ownerId:doc.rootInstanceId,asset:'f'.repeat(64),expectedRevision:doc.revision})).toThrow(/asset/);
});
