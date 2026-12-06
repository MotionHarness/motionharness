import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {selectedInstanceTargets} from './selected-instance-targets.js';
export function duplicateSelectedInstances(document:CompositionDocument,schema:CompositionSchema,ids:readonly string[]):CompositionOperation[]{
 const targets=selectedInstanceTargets(document,schema,ids);
 for(const {node,sound,element,count} of targets){
  if(sound||element)continue;
  if(!node.list)throw new Error('此元素不是可复制的列表项，请让 Agent 调整组件结构。');
  if(node.list.length+count>node.list.max)throw new Error('复制后数量超过组件上限，未复制任何元素。');
 }
 return targets.map(({node,sound,element})=>element?{type:'elements',operation:'duplicate',instanceId:node.id}:sound?{type:'audio',operation:'duplicate',instanceId:node.id}:{type:'list',operation:'duplicate',instanceId:node.id,ownerId:node.list!.ownerId,parameter:node.list!.parameter});
}
