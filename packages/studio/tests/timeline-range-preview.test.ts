import { expect, it } from 'vitest';
import { defineAudioComponent, defineComponent, defineComposition, defineMediaComponent, discoverComposition, field, type InstanceReference } from '@motionharness/sdk';
import { changeCompositionTimeRange, compositionTimeRanges, createCompositionDocument, editCompositionAudio } from '@motionharness/core/composition';
import { prepareTimelineRangeMove, timelineWaveformShift } from '../src/studio/timeline-range-preview.js';

function fixture() {
  const leaf = defineComponent({id:'move-leaf',parameters:{},component:()=>null});
  const audio = defineAudioComponent({id:'move-audio',asset:{$asset:'a'.repeat(64),kind:'audio',name:'sound.wav'}});
  const group = defineComponent({id:'move-group',parameters:{
    leaf:field.component({label:'Leaf',component:leaf,timing:{start:-2,duration:6,offset:1}}),
    tail:field.component({label:'Tail',component:leaf,timing:{start:3}}),
    sound:field.component({label:'Sound',component:audio,timing:{start:1,duration:1}}),
  },component:()=>null});
  const outer = defineComponent({id:'move-outer',parameters:{group:field.component({label:'Group',component:group,timing:{start:1,duration:6,offset:.5}})},component:()=>null});
  const root = defineComponent({id:'move-root',parameters:{
    outer:field.component({label:'Outer',component:outer,timing:{start:2,duration:5,offset:1}}),
    sibling:field.component({label:'Sibling',component:leaf,timing:{start:0,duration:5}}),
  },component:()=>null});
  const schema = discoverComposition(defineComposition({id:'range-preview',component:root,width:100,height:100,duration:10,fps:30}));
  const document = createCompositionDocument(schema);
  const child = (id:string,field:string) => (document.instances[id].values[field] as InstanceReference).$instance;
  const outerId=child(document.rootInstanceId,'outer'), id=child(outerId,'group'), sound=child(id,'sound');
  return {document,schema,id,outerId,sound,leaf:child(id,'leaf'),tail:child(id,'tail'),sibling:child(document.rootInstanceId,'sibling')};
}

it('matches normal range calculation across parent/project clipping, offsets and inherited durations', () => {
  const {document,schema,id,sibling}=fixture(), before=JSON.stringify(document), ranges=compositionTimeRanges(document,schema);
  const prepare=prepareTimelineRangeMove(document,schema,id,ranges)!;
  expect(prepare).toBeTypeOf('function');
  for(const delta of [-10,-3,-.5,0,.25,3,10]) {
    const timing=changeCompositionTimeRange(document,schema,id,'move',ranges.get(id)!.start+delta,undefined,ranges.get(id));
    const next={...document,instances:{...document.instances,[id]:{...document.instances[id],timing}}};
    const preview=prepare(delta);
    expect(preview.ranges).toEqual(compositionTimeRanges(next,schema));
    expect(preview.ranges.get(sibling)).toBe(ranges.get(sibling));
  }
  expect(JSON.stringify(document)).toBe(before);
});

it.each(['outerId','id','leaf'] as const)('uses normal projection when a %s clock is mapped', target => {
  const f=fixture();f.document.version=2;
  f.document.instances[f[target]].timeRemap={keyframes:[{id:'a',time:0,value:10,easing:'linear'},{id:'b',time:10,value:0,easing:'linear'}]};
  expect(prepareTimelineRangeMove(f.document,f.schema,f.id,compositionTimeRanges(f.document,f.schema))).toBeUndefined();
});

it('keeps unrelated mapped clocks outside the move and reuses their ranges', () => {
  const {document,schema,id,sibling}=fixture();document.version=2;
  document.instances[sibling].timeRemap={keyframes:[{id:'hold',time:0,value:0,easing:'linear'}]};
  const ranges=compositionTimeRanges(document,schema), move=prepareTimelineRangeMove(document,schema,id,ranges)!(1);
  expect(move.instances.has(sibling)).toBe(false);
  expect(move.ranges.get(sibling)).toBe(ranges.get(sibling));
});

it('translates waveform data only when the same audible content remains visible', () => {
  const {document,schema,id,sound,sibling}=fixture(), ranges=compositionTimeRanges(document,schema);
  const prepare=prepareTimelineRangeMove(document,schema,id,ranges)!;
  expect(timelineWaveformShift(prepare(.5),sound)).toBe(.5);
  expect(timelineWaveformShift(prepare(.5),sibling)).toBe(0);
  expect(timelineWaveformShift(prepare(-2),sound)).toBeUndefined();
  expect(timelineWaveformShift(prepare(5),sound)).toBeUndefined();
});

it('keeps a linked video sound aligned with its moved and clipped parent',()=>{
 const video=defineMediaComponent({id:'moving-video',asset:{$asset:'b'.repeat(64),kind:'video',name:'video.mp4'}});
 const root=defineComponent({id:'moving-video-root',parameters:{clip:field.component({label:'Clip',component:video,timing:{start:1,duration:3,offset:.5}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'moving-video',component:root,width:100,height:100,duration:5,fps:30}));
 let document=createCompositionDocument(schema);
 const id=(document.instances[document.rootInstanceId].values.clip as InstanceReference).$instance;
 document=editCompositionAudio(document,schema,{operation:'link-video',instanceId:id,expectedRevision:document.revision});
 const sound=document.instances[id].sounds![0].$instance,ranges=compositionTimeRanges(document,schema);
 const move=prepareTimelineRangeMove(document,schema,id,ranges)!(2);
 const next={...document,instances:{...document.instances,[id]:{...document.instances[id],timing:{...document.instances[id].timing,start:3}}}};
 expect(move.ranges).toEqual(compositionTimeRanges(next,schema));
 expect(move.ranges.get(sound)).toEqual({...move.ranges.get(id),editable:false});
 expect(timelineWaveformShift(move,sound)).toBeUndefined();
});
