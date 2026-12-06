import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import {instanceTree,type InstanceNode} from './instance-tree.js';

/** A selected ancestor owns the operation; descendants must not be edited twice. */
export function selectedInstanceTargets(document:CompositionDocument,schema:CompositionSchema,ids:readonly string[]) {
 const selected=new Set(ids),targets:InstanceNode[]=[];
 const visit=(node:InstanceNode)=>{if(selected.has(node.id)){targets.push(node);return;}node.children.forEach(visit);};
 visit(instanceTree(document,schema));
 const sounds=new Set(Object.values(document.instances).flatMap(instance=>(instance.sounds??[]).map(ref=>ref.$instance)));
 const elements=new Set(Object.values(document.instances).flatMap(instance=>(instance.elements??[]).map(ref=>ref.$instance)));
 const listKey=(node:InstanceNode)=>JSON.stringify([node.list!.ownerId,node.list!.parameter]);
 const counts=new Map<string,number>();
 for(const node of targets)if(!sounds.has(node.id)&&node.list)counts.set(listKey(node),(counts.get(listKey(node))??0)+1);
 return targets.map(node=>({node,sound:sounds.has(node.id),element:elements.has(node.id),count:node.list?counts.get(listKey(node))??0:0}));
}
