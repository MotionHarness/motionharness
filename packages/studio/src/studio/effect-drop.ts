import { EFFECT_DEFINITIONS, type EffectType } from "@motionharness/sdk/effects";
import type { CompositionSchema } from "@motionharness/sdk";
import type { CompositionDocument } from "@motionharness/core/composition";
export const effectDragType = "application/x-mh-effect";
export interface EffectDrop {
  type: EffectType;
  expectedRevision: number;
  expectedBuildId: string;
}
export function effectDropTarget(document: CompositionDocument, schema: CompositionSchema, instanceId: string, raw: string, buildId: string) {
  let payload: EffectDrop;
  try { payload = JSON.parse(raw); } catch { throw new Error("无法识别拖入的效果。"); }
  if (!payload || !Object.hasOwn(EFFECT_DEFINITIONS, payload.type) || !Number.isSafeInteger(payload.expectedRevision) || typeof payload.expectedBuildId !== "string") throw new Error("无法识别拖入的效果。");
  if (payload.expectedRevision !== document.revision || payload.expectedBuildId !== buildId) throw new Error("工程已变化，请重新拖入效果。");
  const instance = document.instances[instanceId];
  const fields = instance ? Object.entries(schema.components[instance.componentId].parameters).filter(([,field]) => field.kind === "effects") : [];
  if (!fields.length) throw new Error("目标元素未开放效果编辑。建议 prompt：为这个元素开放可编辑效果栈。");
  if (fields.length !== 1) throw new Error("目标元素有多个效果栈，请选中元素后，在对应效果栈中添加。");
  return { instanceId, parameter: fields[0][0], operation: "add" as const, effect: { type: payload.type }, expectedRevision: payload.expectedRevision, expectedBuildId: payload.expectedBuildId };
}
