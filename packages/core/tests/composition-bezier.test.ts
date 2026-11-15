import { expect, it } from 'vitest';
import { cubicBezier, defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument, editCompositionKeyframe, evaluateInstanceValues, validateCompositionDocument } from '../src/composition/document.js';
const schema=discoverComposition(defineComposition({id:'test',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'test',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}]}}),color:field.color({label:'Color',default:'#000000',animatable:true,defaultAnimation:{keyframes:[{time:0,value:'#000000',easing:cubicBezier(.2,2,.8,2)},{time:1,value:'#ffffff'}]}})},component:()=>null})}));
it('curve edits keep key identity and are shared by saved and rendered numerical evaluation',()=>{
 const initial=createCompositionDocument(schema),id=initial.rootInstanceId,key=initial.instances[id].tracks.x.keyframes[0].id;
 const easing={...cubicBezier(1/3,0,2/3,0)};
 const edited=editCompositionKeyframe(initial,schema,{instanceId:id,parameter:'x',keyframeId:key,easing,expectedRevision:0});
 easing.y1=9;
 expect(edited.instances[id].tracks.x.keyframes[0].id).toBe(key);
 expect(evaluateInstanceValues(edited.instances[id],schema,.5).x).toBeCloseTo(12.5,5);
 expect(evaluateInstanceValues(initial.instances[id],schema,.5).x).toBe(50);
 validateCompositionDocument(JSON.parse(JSON.stringify(edited)),schema);
 expect(()=>editCompositionKeyframe(edited,schema,{instanceId:id,parameter:'x',keyframeId:key,easing:{...easing,x1:2},expectedRevision:1})).toThrow(/Invalid keyframe/);
});
it('overshooting curves keep interpolated colors valid',()=>{
 const doc=createCompositionDocument(schema);expect(evaluateInstanceValues(doc.instances[doc.rootInstanceId],schema,.6).color).toBe('#ffffffff');
});
