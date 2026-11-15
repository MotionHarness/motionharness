import {graphReference,projectKeyframeMoveOperations} from '../../studio/value-graph.js';
import { studioKeyframes,sameKeyframe,selectedKeyframeOccurrence } from "../../studio/keyframe-index.js";
import { easingLabels } from './easing-presets.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { ParameterField } from "../parameters/ParameterField.js";
import {
  effectParameter,
  type EffectInstance,
} from "@motionharness/sdk/effects";
import type { ParameterSchema } from "@motionharness/sdk";
import { BezierEditor } from "./BezierEditor.js";
import { cubicBezier, evaluateEasing } from "@motionharness/sdk/easing";
import { useState } from "react";
import type { CompositionSchema, ParameterEasing } from "@motionharness/sdk";
import { NAMED_EASINGS } from "@motionharness/sdk/easing";
import {compositionRetimeModel,type CompositionDocument} from "@motionharness/core/composition";
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {
  listCompositionKeyframes,
  type KeyframeReference,
} from "@motionharness/core/composition-keyframes";
import { Trash2 } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@motionharness/ui/select";
import { NumericEditor } from "../parameters/NumericEditor.js";
export type KeyframeAction = {
  operation: "remove" | "move" | "easing";
  delta?: number;
  easing?: ParameterEasing;
};
export function KeyframeSelectionPanel({
  document,
  schema,
  selection,
  locked,
  commit,
  commitOperations,
  preview,
  editContext,
  commitValue,
  previewValue,
  navigate,
  compact = false,
  hideEasing = false,
}: {
  compact?: boolean;
  hideEasing?: boolean;
  navigate?(key: KeyframeReference, time: number): void;
  editContext?: string;
  commitValue?(key: KeyframeReference, value: unknown): Promise<void>;
  previewValue?(key: KeyframeReference, value: unknown | undefined): void;
  preview?(easing: ParameterEasing | undefined): void;
  document: CompositionDocument;
  schema: CompositionSchema;
  selection: readonly KeyframeReference[];
  locked: boolean;
  commit(action: KeyframeAction): Promise<void>;
  commitOperations?(operations:CompositionOperation[]):Promise<void>;
}) {
  const {text:tr}=useStudioI18n();
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const all = selection.length ? studioKeyframes(document, schema) : [],
    keys = selection.flatMap(reference=>{const key=selectedKeyframeOccurrence(all,reference);return key?[key]:[];});
  const sourceKeys=selection.length?listCompositionKeyframes(document,schema):[];
  if (keys.length!==selection.length) return <div><p>{tr('请选择关键帧在工程时间线上的一次出现。')}</p>{navigate&&all.filter(key=>selection.some(reference=>sameKeyframe(key,reference))).map(key=><Button data-telemetry-id="keyframe.select-occurrence" key={key.occurrenceId} type="button" variant="outline" size="sm" disabled={locked} onClick={()=>navigate(graphReference(key),key.time)}>{Number(key.time.toFixed(3))} s</Button>)}</div>;
  if (!keys.length) return null;
  const native=keys.some(key=>key.channel==='time-remap');
  const canMoveTime=!native||Boolean(commitOperations)&&keys.every(key=>key.channel==='time-remap'&&compositionRetimeModel(document,schema,key.instanceId).points.some(point=>point.keyId===key.keyframeId&&point.movable));
  const first = Math.min(...keys.map((key) => key.time));
  const outgoing = keys.some((key) =>
    sourceKeys.some(
      (other) =>
        other.instanceId === key.instanceId &&
        other.channel === key.channel && other.parameter === key.parameter &&
        other.effectId === key.effectId &&
        other.name === key.name &&
        other.localTime > key.localTime,
    ),
  );
  const sliced=keys.some(key=>key.curveSlice);
  const easing = !sliced&&keys.every(
    (key) => JSON.stringify(key.easing) === JSON.stringify(keys[0].easing),
  )
    ? keys[0].easing
    : undefined;
  const run = async (action: KeyframeAction) => {
    if (pending || locked) return;
    setPending(true);
    setError("");
    try {
      await commit(action);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <section data-keyframe-interaction="" className="studio-keyframe-inspector" aria-label={tr("关键帧检查器")}>
      {!compact && <header>
        <strong>{tr("关键帧")}</strong>
        <span>{tr("已选 {0} 个",[keys.length])}</span>
      </header>}
      {(!compact || keys.length > 1) && <div className="studio-keyframe-actions">
        <Button data-telemetry-id="components.timeline.keyframe-selection-panel.button.003"
          size="icon-sm"
          variant="ghost"
          aria-label={tr("删除选中关键帧")}
          disabled={locked || pending}
          onClick={() => void run({ operation: "remove" })}
        >
          <Trash2 size={14} />
        </Button>
      </div>}
      <label className="studio-keyframe-time">
        {tr("时间")}
        <NumericEditor
          label={tr("选中关键帧起始时间")}
          value={first}
          contextKey={
            editContext ?? JSON.stringify([document.revision, selection])
          }
          min={0}
          max={native?undefined:document.settings.duration}
          unit="s"
          displayPrecision={3}
          disabled={locked || pending || !canMoveTime}
          onCommit={async (value) => {
            if(commitOperations)await commitOperations(projectKeyframeMoveOperations(document,schema,keys.map(graphReference),value-first));
            else if(!native)await commit({ operation: "move", delta: value - first });
          }}
        />
      </label>
      {(!compact || hideEasing) && commitValue &&
        keys.map((key) => {
          let parameter: ParameterSchema =
            key.channel==='time-remap'?{kind:'number',label:tr('时间映射 (s)')}:schema.components[document.instances[key.instanceId].componentId]
              .parameters[key.parameter];
          if (key.effectId) {
            const effect = (
              document.instances[key.instanceId].values[
                key.parameter
              ] as EffectInstance[]
            ).find((effect) => effect.id === key.effectId)!;
            const field = effectParameter(effect.type, key.name!);
            parameter = {
              kind: field.kind,
              label: `${parameter.label} · ${key.name}`,
              min: field.min,
              max: field.max,
              options: field.options?.map((value) => ({ value, label: value })),
            };
          }
          return (
            <ParameterField
              key={key.keyframeId}
              testId={`key-value-${key.keyframeId}`}
              parameter={{
                ...parameter,
                label:
                  parameter.label +
                  (keys.length > 1 ? ` · ${key.time.toFixed(3)}s` : ""),
              }}
              value={key.value}
              geometryReference={document.settings}
              contextKey={
                editContext ?? JSON.stringify([document.revision, selection])
              }
              disabled={locked || pending}
              onPreview={(value) => previewValue?.(graphReference(key), value)}
              onCommit={(value) => commitValue(graphReference(key), value)}
            />
          );
        })}
      {!hideEasing && <>
      <label>
        {tr("缓动")}
        <Select
          disabled={locked || pending || !outgoing}
          value={typeof easing === "string" ? easing : easing ? "custom" : ""}
          onValueChange={(value) =>
            void run({
              operation: "easing",
              easing:
                value === "custom"
                  ? cubicBezier(0.25, 0.1, 0.25, 1)
                  : (value as ParameterEasing),
            })
          }
        >
          <SelectTrigger data-telemetry-id="components.timeline.keyframe-selection-panel.selecttrigger.001" aria-label={tr("关键帧缓动")}>
            <SelectValue placeholder={tr(sliced?"自定义曲线":"多个值")} />
          </SelectTrigger>
          <SelectContent>
            {NAMED_EASINGS.map((name) => (
              <SelectItem data-telemetry-id={`keyframe.easing.${name}`} key={name} value={name}>
                {tr(easingLabels[name])}
              </SelectItem>
            ))}
            <SelectItem data-telemetry-id="components.timeline.keyframe-selection-panel.selectitem.002" value="custom">{tr("自定义贝塞尔")}</SelectItem>
          </SelectContent>
        </Select>
      </label>
      {outgoing && typeof easing === "string" && <svg className="studio-easing-preview" viewBox="0 0 240 150" role="img" aria-label={tr("缓动曲线")}>
        {[0,0.25,0.5,0.75,1].map(value=><g key={value}><path className="studio-easing-grid" d={`M ${20+value*200} 10 V 130 M 20 ${130-value*120} H 220`}/></g>)}
        <path className="studio-easing-line" d={Array.from({length:101},(_,index)=>`${index?'L':'M'} ${20+index*2} ${130-evaluateEasing(easing,index/100)*120}`).join(' ')}/>
        <text x="18" y="145">0</text><text x="215" y="145">1</text>
      </svg>}
      {outgoing && typeof easing === "object" && (
        <BezierEditor
          value={easing}
          contextKey={JSON.stringify([document.revision, selection])}
          disabled={locked || pending}
          onPreview={preview}
          onCommit={(curve) => commit({ operation: "easing", easing: curve })}
        />
      )}
      {!outgoing&&<p className="studio-field-description">{tr("最后一个关键帧没有后一段动画。")}</p>}
      </>}
      {error && (
        <p role="alert" className="studio-field-error">
          {tr(error)}
        </p>
      )}
    </section>
  );
}
