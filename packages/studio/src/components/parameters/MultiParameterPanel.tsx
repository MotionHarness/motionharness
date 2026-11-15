import { basicParameterEdits, basicParameterResetTargets } from "../../studio/basic-transform.js";
import { parameterVisible } from "../../studio/parameter-visibility.js";
import { useStudioI18n } from "../../lib/i18n.js";
import type { CompositionOperation } from "@motionharness/core/composition-commands";
import type {
  CompositionSchema,
  ParameterSchema,
  TransformValue,
} from "@motionharness/sdk";
import {
  evaluateInstanceValues,
  instanceLocalTime,
  type CompositionDocument,
} from "@motionharness/core/composition";
import { ParameterField } from "./ParameterField.js";
import { ParameterGroup } from "./ParameterGroup.js";
import {
  parameterContextKey,
  type ParameterDraft,
} from "../../studio/parameter-draft.js";

const scalarKinds = new Set([
  "text",
  "number",
  "boolean",
  "color",
  "select",
  "transform",
]);
/** Only expose a joint editor when every target accepts the same contract. */
export function commonParameters(
  document: CompositionDocument,
  schema: CompositionSchema,
  ids: readonly string[],
) {
  const components = ids.map(
    (id) => schema.components[document.instances[id]?.componentId],
  );
  if (!ids.length || components.some((component) => !component)) return [];
  const signature = (field: ParameterSchema) => {
    const {
      default: _,
      label: _label,
      description: _description,
      ...contract
    } = field;
    return JSON.stringify(contract);
  };
  return Object.entries(components[0].parameters).filter(
    ([name, field]) =>
      scalarKinds.has(field.kind) &&
      components.every((component, index) => {
        if ([component.audio?.hold,component.audio?.holdAt,component.audio?.stream].includes(name)) return false;
        const other = component.parameters[name];
        return (
          other &&
          signature(field) === signature(other) &&
          parameterVisible(other, document.instances[ids[index]].values) &&
          !(
            Object.values(component.outputs ?? {}).some(
              (output) => output.parameter === name,
            ) && !document.instances[ids[index]].drivers?.[name]
          )
        );
      }),
  );
}
export function MultiParameterPanel({
  document,
  previewDocument,
  schema,
  ids,
  time,
  epoch,
  disabled,
  pause,
  preview,
  commit,
}: {
  document: CompositionDocument;
  previewDocument?: CompositionDocument;
  schema: CompositionSchema;
  ids: readonly string[];
  time: number;
  epoch: string;
  disabled?: boolean;
  pause(): void;
  preview(draft: ParameterDraft | null): void;
  commit(operations: CompositionOperation[]): Promise<void>;
}) {
  const {text}=useStudioI18n();
  const fields = commonParameters(document, schema, ids);
  const values = ids.map((id) =>
    evaluateInstanceValues(
      document.instances[id],
      schema,
      instanceLocalTime(document, schema, id, time),
    ),
  );
  const targetKey = JSON.stringify(ids);
  return (
    <ParameterGroup
      label={text("已选 {0} 个对象",[ids.length])}
      instanceId={targetKey}
      disabled={disabled}
      onReset={async () => {
        pause();
        preview(null);
        if (fields.length)
          await commit([
            {
              type: "reset",
              parameters: ids.flatMap((instanceId) =>
                fields.map(([parameter]) => ({ instanceId, parameter })),
              ),
            },
          ]);
      }}
    >
      {!fields.length && (
        <p className="studio-field-description">
          {text("所选对象没有可共同编辑的参数，请单独选择对象。")}
        </p>
      )}
      {fields.flatMap(([name, field]) => {
        const axes =
          field.kind === "transform"
            ? (["x", "y", "scaleX", "scaleY", "rotation"] as const)
            : [undefined];
        const labels = {
          x: "水平位置",
          y: "垂直位置",
          scaleX: "水平缩放",
          scaleY: "垂直缩放",
          rotation: "旋转",
        };
        return axes.map((axis) => {
          const scale = axis === "scaleX" || axis === "scaleY";
          const factor = scale ? 100 : 1;
          const current = values.map((value) =>
            axis ? (value[name] as TransformValue)[axis] * factor : value[name],
          );
          const parameter: ParameterSchema = axis
            ? {
                kind: "number",
                label: `${field.label} · ${text(labels[axis])}`,
                step: axis === "rotation" ? 0.1 : 1,
              }
            : field;
          const contexts = ids.map((id) =>
            parameterContextKey(document, schema, epoch, time, id, name),
          );
          const nextValue = (index: number, value: unknown) =>
            axis
              ? {
                  ...(values[index][name] as TransformValue),
                  [axis]: Number(value) / factor,
                }
              : value;
          return (
            <ParameterField
              key={`${name}:${axis ?? ""}`}
              keyframeTracks={ids.map(instanceId=>({instanceId,parameter:name}))}
              testId={`multi-${name}-${axis ?? ""}`}
              parameter={parameter}
              unit={
                axis
                  ? scale
                    ? "%"
                    : axis === "rotation"
                      ? "°"
                      : "px"
                  : undefined
              }
              value={current[0]}
              previewValue={!axis && previewDocument?.instances[ids[0]] ? evaluateInstanceValues(previewDocument.instances[ids[0]],schema,instanceLocalTime(previewDocument,schema,ids[0],time))[name] : undefined}
              mixed={current.some(
                (value) => JSON.stringify(value) !== JSON.stringify(current[0]),
              )}
              contextKey={JSON.stringify([targetKey, contexts])}
              disabled={disabled}
              onStart={pause}
              onPreview={(value, options) => {
                if (value === undefined) {
                  preview(null);
                  return;
                }
                const drafts = ids.map((instanceId, index) => ({
                  instanceId,
                  parameter: name,
                  scaleLinked: options?.scaleLinked,
                  value: nextValue(index, value),
                  contextKey: contexts[index],
                }));
                preview({ ...drafts[0], additional: drafts.slice(1) });
              }}
              onCommit={async (value, options) =>
                commit(ids.flatMap((instanceId,index)=>basicParameterEdits(document,schema,instanceId,name,nextValue(index,value),time,options?.scaleLinked)))
              }
              onReset={async (options) => {
                pause();
                preview(null);
                if (axis) {
                  await commit(
                    ids.map((instanceId, index) => {
                      const defaults = schema.components[
                        document.instances[instanceId].componentId
                      ].parameters[name].default as TransformValue;
                      return {
                        type: "edit",
                        instanceId,
                        parameter: name,
                        value: nextValue(index, defaults[axis] * factor),
                        time,
                      };
                    }),
                  );
                  return;
                }
                await commit([
                  {
                    type: "reset",
                    parameters: ids.flatMap(instanceId=>basicParameterResetTargets(document,schema,instanceId,name,options?.scaleLinked)),
                  },
                ]);
              }}
            />
          );
        });
      })}
    </ParameterGroup>
  );
}
