import {expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import * as markers from '@motionharness/core/composition-markers';
import * as keyframes from '@motionharness/core/composition-keyframes';
import {studioMarkerData} from '../src/studio/marker-data.js';
import {createStudioSession} from '../src/studio/session.js';
import {createPlaybackController} from '../src/studio/playback.js';
import {studioKeyframeIndex} from '../src/studio/keyframe-index.js';

const definition=defineComponent({id:'root',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:10}]}})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'markers',component:definition,width:100,height:100,duration:2,fps:30}));
it('shares marker projection across views while drafts, undo and schemas remain distinct',()=>{
 const list=vi.spyOn(markers,'listCompositionMarkerData');
 try{
  const original=createCompositionDocument(schema);
  const document=markers.editCompositionMarkers(original,schema,{expectedRevision:0,operation:'upsert',markers:[{id:'a',timeSpace:'project',start:.5,label:'A',color:'#169cff'}],types:{'#169cff':'修改'}});
  const data=studioMarkerData(document,schema);
  expect(studioMarkerData(document,schema)).toBe(data);
  expect(data.types['#169cff']).toBe('修改');expect(list).toHaveBeenCalledTimes(1);
  const draft=structuredClone(document);draft.timeMarkers!.a.start=1;
  expect(studioMarkerData(draft,schema).markers[0].occurrences[0].start).toBe(1);
  expect(studioMarkerData({...original,revision:2},schema).markers).toEqual([]);
  expect(studioMarkerData(document,structuredClone(schema))).not.toBe(data);
  document.revision++;document.timeMarkers!.a.label='Renamed';
  expect(studioMarkerData(document,schema).markers[0].label).toBe('Renamed');
 }finally{list.mockRestore();}
});
it('adding a marker does not rebuild animation indexes, with or without a selected keyframe',()=>{
 const document=createCompositionDocument(schema),session=createStudioSession(document,schema,'one',createPlaybackController({duration:2}));
 studioKeyframeIndex(document,schema);
 const list=vi.spyOn(keyframes,'listCompositionKeyframeData');
 try{
  const first=markers.editCompositionMarkers(document,schema,{expectedRevision:0,operation:'upsert',markers:[{id:'a',timeSpace:'project',start:.5,label:'A'}]});
  session.sync(first,schema,'one');
  const key=document.instances[document.rootInstanceId].tracks.x.keyframes[0];
  session.dispatch({type:'select',keyframes:{keys:[{instanceId:document.rootInstanceId,parameter:'x',keyframeId:key.id,occurrenceTime:0}]}});
  const second=markers.editCompositionMarkers(first,schema,{expectedRevision:1,operation:'upsert',markers:[{id:'a',notes:'请修改这里'}]});
  session.sync(second,schema,'one');
  expect(session.read().selection.keys[0]).toMatchObject({keyframeId:key.id,occurrenceTime:0});
  expect(list).not.toHaveBeenCalled();
 }finally{list.mockRestore();session.dispose();}
});
