// Time projection through the edit kernel. Kept apart from document.ts so timing.ts
// can use it without an import cycle: both load the WASM kernel with top-level await,
// and a cycle between such modules deadlocks bundlers that wrap them (esbuild).
import type { CompositionSchema, InstanceReference } from '@motionharness/sdk';
import { evaluateTimeRemap } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';
import { kernelCall } from './edit-kernel.js';
import { attachedInstanceReferences } from './instance-tree.js';

export interface ProjectTimeInterval { start: number; end: number; startInclusive?:boolean; endInclusive?:boolean }
export function instanceTimeInputRange(document:CompositionDocument,schema:CompositionSchema,instanceId:string):ProjectTimeInterval|null {
  return kernelCall({operation:'timeRemapInputRange',document,schema,instanceId});
}
/** A source instant may have several occurrences or a held interval. */
export function projectTimeIntervals(document: CompositionDocument, schema: CompositionSchema, instanceId: string, start: number, end = start, inputSpace = false, includeInactive=false): ProjectTimeInterval[] {
  return kernelCall({ operation: 'projectTimeIntervals', document, schema, instanceId, start, end, inputSpace, includeInactive });
}
/** Stateless projections in request order, sharing one parse and owner index. */
export function projectTimeIntervalsBatch(document: CompositionDocument, schema: CompositionSchema, requests: readonly {
  instanceId: string; start: number; end?: number; inputSpace?: boolean; includeInactive?: boolean;
}[]): ProjectTimeInterval[][] {
  return kernelCall({ operation: 'projectTimeIntervalsBatch', document, schema, requests: requests.map(request => ({ ...request, end: request.end ?? request.start })) });
}

export function instanceLocalTime(document: CompositionDocument, schema: CompositionSchema, instanceId: string, projectTime: number): number {
  if (!Number.isFinite(projectTime)) throw new Error("Project time must be finite");
  function visit(id: string, parentTime: number): number | undefined {
    const instance = document.instances[id], time = evaluateTimeRemap(parentTime - instance.timing.start + (instance.timing.offset ?? 0), instance.timeRemap);
    if (id === instanceId) return time;
    for(const reference of attachedInstanceReferences(instance)){const found=visit(reference.$instance,time);if(found!==undefined)return found;}
    for (const [name, parameter] of Object.entries(schema.components[instance.componentId].parameters)) {
      const references = parameter.kind === "component" ? [instance.values[name] as InstanceReference] : parameter.kind === "component-list" ? instance.values[name] as InstanceReference[] : [];
      for (const reference of references) {
        const found = visit(reference.$instance, time);
        if (found !== undefined) return found;
      }
    }
  }
  if(instanceId===document.cameraInstanceId)return evaluateTimeRemap(projectTime,document.instances[instanceId].timeRemap);
  const result = visit(document.rootInstanceId, projectTime);
  if (result === undefined) throw new Error(`Unknown instance: ${instanceId}`);
  return result;
}
