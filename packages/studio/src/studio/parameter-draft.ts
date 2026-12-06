import { applyCompositionBatch } from '@motionharness/core/composition-commands';
import { basicParameterEdits } from './basic-transform.js';
import type { CompositionSchema, EditableValue } from "@motionharness/sdk";
import {
  instanceLocalTime,
  type CompositionDocument,
} from "@motionharness/core/composition";
export interface ParameterDraft {
  instanceId: string;
  parameter: string;
  value: unknown;
  contextKey: string;
  additional?: ParameterDraft[];
  scaleLinked?: boolean;
  /** Native fields inside scoped author controls commit exactly one parameter. */
  singleParameter?: boolean;
}
export function isParameterDraftCurrent(
  document: CompositionDocument,
  schema: CompositionSchema,
  buildId: string,
  time: number,
  draft: ParameterDraft,
): boolean {
  return (
    draft.contextKey ===
      parameterContextKey(
        document,
        schema,
        buildId,
        time,
        draft.instanceId,
        draft.parameter,
      ) &&
    (draft.additional ?? []).every((item) =>
      isParameterDraftCurrent(document, schema, buildId, time, item),
    )
  );
}
export function parameterContextKey(
  document: CompositionDocument,
  schema: CompositionSchema,
  buildId: string,
  time: number,
  instanceId: string,
  parameter: string,
) {
  const instance = document.instances[instanceId];
  const fields=instance?schema.components[instance.componentId].parameters:{};
  const axis=fields[parameter]?.basicProperty;
  const companion=axis==='scaleX'||axis==='scaleY'?Object.entries(fields).find(([,field])=>field.basicProperty===(axis==='scaleX'?'scaleY':'scaleX'))?.[0]:undefined;
  return JSON.stringify([
    companion ? [instance?.values[companion],instance?.tracks[companion],instance?.drivers?.[companion]] : null,
    buildId,
    time,
    instance ? instanceLocalTime(document, schema, instanceId, time) : null,
    instanceId,
    parameter,
    instance?.values[parameter],
    instance?.tracks[parameter],
    instance?.drivers?.[parameter],
  ]);
}
export function resolveParameterDraft(
  document: CompositionDocument,
  schema: CompositionSchema,
  buildId: string,
  time: number,
  draft: ParameterDraft | null,
) {
  if (
    !draft ||
    !isParameterDraftCurrent(document, schema, buildId, time, draft)
  )
    return undefined;
  try {
    const flatten=(item:ParameterDraft):ParameterDraft[]=>[item,...(item.additional??[]).flatMap(flatten)];
    // All fields belong to one captured snapshot. Applying one field must not
    // invalidate another selected field's context (for example linked scales).
    const candidate = applyCompositionBatch(document,schema,{
      expectedRevision:document.revision,
      operations:flatten(draft).flatMap(item=>item.singleParameter
        ?[{type:'edit' as const,instanceId:item.instanceId,parameter:item.parameter,value:item.value as EditableValue,time}]
        :basicParameterEdits(document,schema,item.instanceId,item.parameter,item.value,time,item.scaleLinked)),
    });
    candidate.revision = document.revision + 1;
    return candidate;
  } catch {
    return undefined;
  }
}
