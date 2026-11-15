import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionParameter} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {createMarkerDragModel,movedMarkerSelection} from '../src/studio/marker-drag.js';
const composition=defineComposition({id:'marker-drag',component:defineComponent({id:'root',parameters:{},component:()=>null}),width:100,height:100,duration:5,fps:30});
const schema=discoverComposition(composition);
function fixture(){return editCompositionMarkers(createCompositionDocument(schema),schema,{operation:'upsert',expectedRevision:0,markers:[{id:'a',timeSpace:'project',start:1,label:'A',notes:'keep'},{id:'b',timeSpace:'project',start:2,end:3,label:'B'}]});}
it('resizes only the right edge, clamps at the left edge and project end, and preserves the start and note',()=>{
 const document=fixture(),model=createMarkerDragModel(document,schema,[{id:'b',occurrenceTime:2}],undefined,'end');
 expect(model.move(1).updates).toEqual([{id:'b',end:4}]);
 expect(model.move(10)).toEqual({delta:2,updates:[{id:'b',end:5}]});
 expect(model.move(-10)).toEqual({delta:-1,updates:[{id:'b',end:null}]});
 const next=editCompositionMarkers(document,schema,{operation:'upsert',markers:model.move(.5).updates,expectedRevision:document.revision});
 expect(next.timeMarkers!.b).toMatchObject({start:2,end:3.5,label:'B'});
 expect(document.timeMarkers!.b.end).toBe(3);
});

it('converts right-edge resizing through a source clock and stops at the source boundary',()=>{
 let document=fixture();const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:document.rootInstanceId,asset,duration:5,expectedRevision:document.revision});
 const instanceId=document.instances[document.rootInstanceId].sounds![0].$instance;
 document=editCompositionParameter(document,schema,{instanceId,parameter:'playbackRate',value:2,expectedRevision:document.revision});
 document=editCompositionMarkers(document,schema,{operation:'upsert',markers:[{id:'source',timeSpace:'source',start:1,end:2,label:'Source',origin:'agent',source:{instanceId,asset,stream:0,duration:5}}],expectedRevision:document.revision});
 const marker=listCompositionMarkers(document,schema).find(marker=>marker.id==='source')!;
 const model=createMarkerDragModel(document,schema,[{id:'source',occurrenceTime:marker.occurrences[0].start}],composition,'end');
 expect(model.move(.25).updates).toEqual([{id:'source',end:2.5,origin:'user'}]);
 expect(model.move(0).updates).toEqual([{id:'source',end:2}]);
 const clamped=model.move(10);expect(clamped.updates[0].end).toBeCloseTo(5);
});

it('keeps the visible left edge fixed when resizing a reversed source interval',()=>{
 let document=fixture();const asset={$asset:'b'.repeat(64),kind:'audio' as const,name:'reverse.wav'};
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:document.rootInstanceId,asset,duration:5,expectedRevision:document.revision});
 const instanceId=document.instances[document.rootInstanceId].sounds![0].$instance;
 for(const [parameter,value] of [['playbackRate',-1],['startFrom',5]] as const)document=editCompositionParameter(document,schema,{instanceId,parameter,value,expectedRevision:document.revision});
 document=editCompositionMarkers(document,schema,{operation:'upsert',markers:[{id:'reverse',timeSpace:'source',start:1,end:2,label:'Reverse',source:{instanceId,asset,stream:0,duration:5}}],expectedRevision:document.revision});
 const before=listCompositionMarkers(document,schema).find(marker=>marker.id==='reverse')!;
 const plan=createMarkerDragModel(document,schema,[{id:'reverse',occurrenceTime:before.occurrences[0].start}],composition,'end').move(.5);
 const saved=editCompositionMarkers(document,schema,{operation:'upsert',markers:plan.updates,expectedRevision:document.revision});
 const after=listCompositionMarkers(saved,schema).find(marker=>marker.id==='reverse')!;
 expect(after.occurrences[0].start).toBe(before.occurrences[0].start);
 expect(after.occurrences[0].end).toBeCloseTo(before.occurrences[0].end+.5);
});
it('moves a selection by one shared delta and clamps it as a group, preserving intervals and notes',()=>{
 const document=fixture(),model=createMarkerDragModel(document,schema,[{id:'a',occurrenceTime:1},{id:'b',occurrenceTime:2}]);
 expect(model.move(-4)).toEqual({delta:-1,updates:[{id:'a',start:0},{id:'b',start:1,end:2}]});
 const plan=model.move(4);expect(plan.delta).toBe(2);expect(plan.updates).toEqual([{id:'a',start:3},{id:'b',start:4,end:5}]);
 const next=editCompositionMarkers(document,schema,{operation:'upsert',markers:plan.updates,expectedRevision:document.revision});
 expect(next.timeMarkers!.a.notes).toBe('keep');expect(document.timeMarkers!.a.start).toBe(1);
 expect(movedMarkerSelection(listCompositionMarkers(next,schema),model.selection,plan.delta)).toEqual([{id:'a',occurrenceTime:3},{id:'b',occurrenceTime:4}]);
});
it('does not normalize an existing partially clipped interval when starting a gesture',()=>{
 const original=fixture(),document=editCompositionMarkers(original,schema,{operation:'upsert',markers:[{id:'a',start:-1,end:1}],expectedRevision:original.revision});
 const model=createMarkerDragModel(document,schema,[{id:'a',occurrenceTime:0}]);expect(model.move(0)).toEqual({delta:0,updates:[{id:'a',start:-1,end:1}]});expect(model.move(.5).updates).toEqual([{id:'a',start:-.5,end:1.5}]);
});
it('adopts only Agent markers that actually move, preserving provenance when movement is clamped',()=>{
 const initial=fixture(),document=editCompositionMarkers(initial,schema,{operation:'upsert',markers:[{id:'a',origin:'agent'}],expectedRevision:initial.revision});
 const model=createMarkerDragModel(document,schema,[{id:'a',occurrenceTime:1},{id:'b',occurrenceTime:2}]);
 expect(model.move(0).updates.find(update=>update.id==='a')!.origin).toBeUndefined();
 const plan=model.move(.5),next=editCompositionMarkers(document,schema,{operation:'upsert',markers:plan.updates,expectedRevision:document.revision});
 expect(next.timeMarkers!.a.origin).toBe('user');expect(next.timeMarkers!.b.origin).toBeUndefined();
 expect(document.timeMarkers!.a.origin).toBe('agent');expect(next.timeMarkers!.a.notes).toBe(document.timeMarkers!.a.notes);
 const boundary=editCompositionMarkers(document,schema,{operation:'upsert',markers:[{id:'a',start:0,end:null}],expectedRevision:document.revision});
 const clamped=createMarkerDragModel(boundary,schema,[{id:'a',occurrenceTime:0}]).move(-1);
 expect(Math.abs(clamped.delta)).toBe(0);expect(clamped.updates[0].origin).toBeUndefined();
});
it('converts a project drag through the audio source clock and updates each marker only once',()=>{
 let document=fixture();const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:document.rootInstanceId,asset,duration:5,expectedRevision:document.revision});
 const instanceId=document.instances[document.rootInstanceId].sounds![0].$instance;
 document=editCompositionParameter(document,schema,{instanceId,parameter:'playbackRate',value:2,expectedRevision:document.revision});
 document=editCompositionMarkers(document,schema,{operation:'upsert',markers:[{id:'source',timeSpace:'source',start:1,end:1.4,label:'Source',origin:'agent',source:{instanceId,asset,stream:0,duration:5}}],expectedRevision:document.revision});
 const marker=listCompositionMarkers(document,schema).find(marker=>marker.id==='source')!;
 const model=createMarkerDragModel(document,schema,[{id:'a',occurrenceTime:1},{id:'source',occurrenceTime:marker.occurrences[0].start},{id:'source',occurrenceTime:marker.occurrences[0].start}],composition);
 const plan=model.move(.25);expect(plan.updates).toEqual([{id:'a',start:1.25},{id:'source',start:1.5,end:1.9,origin:'user'}]);
 const next=editCompositionMarkers(document,schema,{operation:'upsert',markers:plan.updates,expectedRevision:document.revision});
 expect(listCompositionMarkers(next,schema).find(marker=>marker.id==='source')!.occurrences[0].start).toBeCloseTo(marker.occurrences[0].start+.25);
});
