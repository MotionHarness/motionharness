import { expect,it } from 'vitest';
import { defineComponent,defineComposition,discoverComposition,field,mapAnimationTime } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { applyCompositionBatch } from '@motionharness/core/composition-commands';
import { cubicBezier,evaluateEasing } from '@motionharness/sdk/easing';
import { valueCurves,graphValue,graphKeyOperations,graphEasingOperation,graphBezier,graphRange } from '../src/studio/value-graph.js';
const transform={x:0,y:20,scaleX:1,scaleY:1,rotation:0};
const schema=discoverComposition(defineComposition({id:'graph',width:100,height:100,duration:4,fps:30,component:defineComponent({id:'root',parameters:{
 progress:field.number({label:'Progress',default:0,min:0,max:1,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1,easing:'ease-in'},{time:3,value:.5,easing:'ease-out'}]}}),
 position:field.transform({label:'Position',default:transform,animatable:true,defaultAnimation:{keyframes:[{time:0,value:transform},{time:2,value:{...transform,x:100,y:50}}]}}),
 text:field.text({label:'Text',default:'hello'}),
 },component:()=>null})}));
it('draws complete scalar/component tracks using the outgoing-key easing',()=>{
 const document=createCompositionDocument(schema),before=JSON.stringify(document),curves=valueCurves(document,schema),progress=curves.find(c=>c.label==='Progress')!;
 expect(curves).toHaveLength(6);expect(graphValue(progress,.5)).toBe(.5);expect(graphValue(progress,2)).toBeCloseTo(1-.5*evaluateEasing('ease-in',.5));expect(graphValue(progress,4)).toBe(.5);
 expect(curves.filter(c=>c.axis).map(c=>c.axis)).toEqual(['x','y','scaleX','scaleY','rotation']);expect(JSON.stringify(document)).toBe(before);
});
it('edits one component value and time without moving other tracks',()=>{
 const document=createCompositionDocument(schema);
 const curve=valueCurves(document,schema).find(c=>c.axis==='x')!,key=curve.keys[0];
 const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:graphKeyOperations(curve,key,.2,12)});
 expect(next.instances[next.rootInstanceId].tracks.position.keyframes[0].value).toEqual({...transform,x:12});
 expect(next.instances[next.rootInstanceId].tracks.progress.keyframes[0].time).toBe(0);
 expect(Object.keys(next)).toEqual(Object.keys(document));expect(document.instances[document.rootInstanceId].tracks.position.keyframes[0].time).toBe(0);
});
it('writes existing cubic-bezier easing on a single segment and preserves sibling segments',()=>{
 const document=createCompositionDocument(schema),curve=valueCurves(document,schema).find(c=>c.label==='Progress')!,easing=cubicBezier(.2,-.4,.8,1.4);
 const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[graphEasingOperation(curve.keys[0],easing)]});
 const changed=valueCurves(next,schema).find(c=>c.label==='Progress')!;
 expect(changed.keys[0].easing).toEqual(easing);expect(changed.keys[2].easing).toEqual(curve.keys[2].easing);
 expect(graphValue(changed,.4)).toBeCloseTo(evaluateEasing(easing,.4));expect(graphRange([changed],4).min).toBeLessThan(-.4);
});
it('uses the original loop mapping and keeps constant-valued segments flat',()=>{
 const curve=valueCurves(createCompositionDocument(schema),schema).find(c=>c.label==='Progress')!;
 const loop={start:0,end:1,mode:'ping-pong' as const};const looped={...curve,keys:curve.keys.map(k=>({...k,loop,time:k.time+2}))};
 for(const time of [2,2.5,3,3.25,4,4.75])expect(graphValue(looped,time)).toBeCloseTo(graphValue(curve,mapAnimationTime(time-2,loop)));
 const flat={...curve,keys:curve.keys.map(k=>({...k,scalar:7}))};expect(graphValue(flat,.4)).toBe(7);expect(graphRange([flat],4).max).toBeGreaterThan(7);
});
it('maps the common named easings to equivalent Bezier controls',()=>{
 for(const name of ['linear','ease','quad-in','quad-out','ease-in','ease-out','ease-in-out','smooth'] as const)for(const t of [.1,.25,.5,.8])expect(evaluateEasing(graphBezier(name),t)).toBeCloseTo(evaluateEasing(name,t),5);
});
it('fits other continuous named easings without treating the fit as exact',()=>{
 for(const name of ['sine-in-out','power2-in-out','power4-in','power4-out','power4-in-out','expo-in-out'] as const){
  const fit=graphBezier(name);
  for(let index=0;index<=128;index++)expect(Math.abs(evaluateEasing(fit,index/128)-evaluateEasing(name,index/128))).toBeLessThan(.04);
 }
});

it('uses pixel anchor values directly and permits geometry pivots outside the box',()=>{
 const base={...transform,width:100,height:40,anchorX:50,anchorY:20,unit:'px' as const,aspectLocked:false};
 const pixelSchema=discoverComposition(defineComposition({id:'pixel-graph',width:400,height:200,duration:2,fps:30,component:defineComponent({id:'root',parameters:{
  anchor:field.number({label:'Anchor X',basicProperty:'anchorX',default:50,animatable:true,defaultAnimation:{keyframes:[{time:0,value:50},{time:1,value:150}]}}),
  box:field.geometry({label:'Box',default:base,animatable:true,defaultAnimation:{keyframes:[{time:0,value:base},{time:1,value:{...base,anchorX:150}}]}}),
 },component:()=>null})}));
 const document=createCompositionDocument(pixelSchema),curves=valueCurves(document,pixelSchema);
 expect(curves.find(c=>c.label==='Anchor X')!.keys.map(k=>k.scalar)).toEqual([50,150]);
 const curve=curves.find(c=>c.axis==='anchorX')!;
 const next=applyCompositionBatch(document,pixelSchema,{expectedRevision:0,operations:graphKeyOperations(curve,curve.keys[0],0,-25)});
 expect((next.instances[next.rootInstanceId].tracks.box.keyframes[0].value as typeof base).anchorX).toBe(-25);
});

it('applies ping-pong direction and component units to rate curves',()=>{
 const doc=createCompositionDocument(schema);
 doc.instances[doc.rootInstanceId].tracks.position.loop={start:0,end:2,mode:'ping-pong'};
 const curves=valueCurves(doc,schema),x=curves.find(c=>c.axis==='x')!;
 expect(x.unit).toBe('px');expect(x.rates!([0.1,1,2.5,3.8])).toEqual([50,50,-50,-50]);
 expect(curves.find(c=>c.axis==='rotation')?.unit).toBe('°');
});
