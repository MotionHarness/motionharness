import type { CompositionSchema } from '@motionharness/sdk';
import {compositionInstanceOwners,type CompositionDocument} from '@motionharness/core/composition';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
import {selectedInstanceTargets} from './selected-instance-targets.js';
import {pendingLayerDeletions} from './pending-deletion.js';
export function deleteSelectedInstances(document:CompositionDocument,schema:CompositionSchema,ids:readonly string[]):CompositionOperation[]{
 const targets=selectedInstanceTargets(document,schema,ids);
 if(targets.some(({node})=>node.id===document.rootInstanceId||node.id===document.cameraInstanceId))throw new Error('工程根容器和摄影机不能删除。');
 const pending=pendingLayerDeletions(document,compositionInstanceOwners(document,schema));
 const instanceIds=targets.map(({node})=>node.id).filter(id=>!pending.has(id));
 return instanceIds.length?[{type:'instances/delete',instanceIds}]:[];
}
