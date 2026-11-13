import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,instanceLocalTime} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {constantTimeSpeed,timeSpeedOperations,canAdjustTimeSpeed} from '../src/studio/time-speed.js';
const Item=defineComponent({id:'item',parameters:{},component:()=>null}),Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{}]})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'time-speed',component:Root,width:100,height:100,fps:30,duration:4}));
const fixture=()=>createCompositionDocument(schema);
it('sets absolute percentages and restores root duration without cumulative stretching',()=>{
 const doc=fixture(),id=doc.rootInstanceId;
 const slow=applyCompositionBatch(doc,schema,{operations:timeSpeedOperations(doc,schema,id,50),expectedRevision:0});
 expect(slow.settings.duration).toBe(8);expect(instanceLocalTime(slow,schema,id,8)).toBe(4);expect(constantTimeSpeed(slow,schema,id)).toBe(.5);
 expect(timeSpeedOperations(slow,schema,id,50)).toEqual([]);
 const restored=applyCompositionBatch(slow,schema,{operations:timeSpeedOperations(slow,schema,id,100),expectedRevision:slow.revision});
 expect(restored.settings.duration).toBe(4);expect(instanceLocalTime(restored,schema,id,4)).toBe(4);
});
it('preserves trimmed content offsets and direction while resizing a child window',()=>{
 const doc=fixture(),id=(doc.instances[doc.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 doc.instances[id].timing={start:1,duration:2,offset:3};
 const slow=applyCompositionBatch(doc,schema,{operations:timeSpeedOperations(doc,schema,id,50),expectedRevision:0});
 expect(slow.settings.duration).toBe(4);expect(slow.instances[id].timing).toEqual({start:1,duration:4,offset:3});expect(instanceLocalTime(slow,schema,id,1)).toBe(3);
 const reverse=applyCompositionBatch(slow,schema,{operations:timeSpeedOperations(slow,schema,id,-100),expectedRevision:slow.revision});
 expect(reverse.instances[id].timing.duration).toBe(2);expect(instanceLocalTime(reverse,schema,id,1)).toBe(5);expect(instanceLocalTime(reverse,schema,id,3)).toBe(3);
});
it('does not flatten variable curves, hold tails, or freeze clocks into a percentage',()=>{
 const doc=fixture(),id=doc.rootInstanceId;
 doc.instances[id].timeRemap={keyframes:[{id:'a',time:0,value:0,easing:'linear'},{id:'b',time:2,value:2,easing:'linear'}]};
 expect(constantTimeSpeed(doc,schema,id)).toBeUndefined();expect(()=>timeSpeedOperations(doc,schema,id,50)).toThrow(/曲线/);
 doc.instances[id].timeRemap={keyframes:[{id:'a',time:0,value:0,easing:'ease-in'},{id:'b',time:4,value:4,easing:'linear'}]};expect(constantTimeSpeed(doc,schema,id)).toBeUndefined();
 doc.instances[id].timeRemap={keyframes:[{id:'a',time:0,value:2,easing:'linear'}]};expect(constantTimeSpeed(doc,schema,id)).toBe(0);expect(()=>timeSpeedOperations(doc,schema,id,50)).toThrow(/定格/);
 const fresh=fixture();expect(()=>timeSpeedOperations(fresh,schema,fresh.rootInstanceId,0)).toThrow(/非零/);
});

it('uses explicit root clip bounds when reversing, even if the project lasts longer',()=>{
 const doc=fixture(),id=doc.rootInstanceId;doc.instances[id].timing.duration=2;
 const next=applyCompositionBatch(doc,schema,{operations:timeSpeedOperations(doc,schema,id,-100),expectedRevision:0});
 expect([0,1,2].map(time=>instanceLocalTime(next,schema,id,time))).toEqual([2,1,0]);expect(constantTimeSpeed(next,schema,id)).toBe(-1);
});
it('disables percentage duration editing when the author locks clip timing',()=>{
 const doc=fixture(),id=(doc.instances[doc.rootInstanceId].values.items as InstanceReference[])[0].$instance,lockedSchema=structuredClone(schema);
 lockedSchema.components.root.parameters.items.editableTiming=false;
 expect(canAdjustTimeSpeed(doc,lockedSchema,id)).toBe(false);expect(()=>timeSpeedOperations(doc,lockedSchema,id,50)).toThrow(/组件固定/);

});
it('keeps percentages round-trippable for an explicit root longer than the project',()=>{
 const doc=fixture(),id=doc.rootInstanceId;doc.instances[id].timing.duration=8;
 const slow=applyCompositionBatch(doc,schema,{operations:timeSpeedOperations(doc,schema,id,50),expectedRevision:0});
 expect(constantTimeSpeed(slow,schema,id)).toBe(.5);expect(slow.instances[id].timing.duration).toBe(16);
 const normal=applyCompositionBatch(slow,schema,{operations:timeSpeedOperations(slow,schema,id,100),expectedRevision:slow.revision});
 expect(normal.settings.duration).toBe(4);expect(normal.instances[id].timing.duration).toBe(8);expect(constantTimeSpeed(normal,schema,id)).toBe(1);
});
it('keeps the full clock when initializing forward or reverse speed on a trimmed clip',()=>{
 const doc=fixture(),id=(doc.instances[doc.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 doc.instances[id].timing={start:0,duration:1};
 const slow=applyCompositionBatch(doc,schema,{operations:timeSpeedOperations(doc,schema,id,50),expectedRevision:0});expect(instanceLocalTime(slow,schema,id,4)).toBe(2);
 doc.instances[id].timing={start:2,duration:1};
 const reverse=applyCompositionBatch(doc,schema,{operations:timeSpeedOperations(doc,schema,id,-100),expectedRevision:0});expect(instanceLocalTime(reverse,schema,id,1)).toBe(2);expect(instanceLocalTime(reverse,schema,id,2)).toBe(1);expect(instanceLocalTime(reverse,schema,id,3)).toBe(0);
});

it('uses kernel clock restrictions for linked sounds, camera and unknown instances',()=>{
 const doc=fixture(),id=(doc.instances[doc.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 expect(canAdjustTimeSpeed(doc,schema,id)).toBe(true);
 doc.instances[id].linkedVideo=true;
 expect(canAdjustTimeSpeed(doc,schema,id)).toBe(false);
 delete doc.instances[id].linkedVideo;
 doc.cameraInstanceId=id;
 expect(canAdjustTimeSpeed(doc,schema,id)).toBe(false);
 expect(canAdjustTimeSpeed(doc,schema,'missing')).toBe(false);
 expect(canAdjustTimeSpeed(doc,schema,doc.rootInstanceId)).toBe(true);
});
