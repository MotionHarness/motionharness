import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument, editCompositionParameter, setCompositionKeyframe, evaluateInstanceValues } from '../src/composition/document.js';

const schema = (options = [{label:'Left',value:'left'}, {label:'Right',value:'right'}], value = 'left') => discoverComposition(defineComposition({id:'test',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'choice',parameters:{direction:field.select({label:'Direction',default:value,options,animatable:true})},component:()=>null})}));
it('discovers choices, rejects invalid defaults/duplicates, and constrains saved values and keyframes', () => {
  const contract=schema(); const document=createCompositionDocument(contract), id=document.rootInstanceId;
  expect(contract.components.choice.parameters.direction.options).toHaveLength(2);
  expect(() => schema(undefined,'missing')).toThrow(/Invalid option/);
  expect(() => schema([{label:'A',value:'same'},{label:'B',value:'same'}],'same')).toThrow(/options/);
  expect(() => schema([])).toThrow(/options/);
  expect(() => editCompositionParameter(document,contract,{instanceId:id,parameter:'direction',value:'missing',expectedRevision:0})).toThrow(/Invalid option/);
  let edited=editCompositionParameter(document,contract,{instanceId:id,parameter:'direction',value:'right',expectedRevision:0});
  edited=setCompositionKeyframe(edited,contract,{instanceId:id,parameter:'direction',value:'right',time:0,expectedRevision:edited.revision});
  edited=setCompositionKeyframe(edited,contract,{instanceId:id,parameter:'direction',value:'left',time:1,expectedRevision:edited.revision});
  expect(evaluateInstanceValues(edited.instances[id],contract,.5).direction).toBe('right');
  expect(evaluateInstanceValues(edited.instances[id],contract,1).direction).toBe('left');
  expect(() => setCompositionKeyframe(edited,contract,{instanceId:id,parameter:'direction',value:'missing',time:1,expectedRevision:edited.revision})).toThrow(/Invalid option/);
  expect(document.instances[id].values.direction).toBe('left');
});
