import { InspectorSection } from "../common/InspectorSection.js";
import { useStudioI18n } from "../../lib/i18n.js";
import { useState } from "react";
import type { CompositionSchema, CameraValue } from "@motionharness/sdk";
import {
  evaluateInstanceValues,
  type CompositionDocument,
} from "@motionharness/core/composition";
import { Button } from "@motionharness/ui/button";
import { ParameterField } from "../parameters/ParameterField.js";
import { ParameterGroup } from "../parameters/ParameterGroup.js";
import { parameterContextKey } from "../../studio/parameter-draft.js";
export function CameraPanel({
  document,
  schema,
  time,
  epoch,
  locked,
  pause,
  command,
  preview,
}: {
  document: CompositionDocument;
  schema: CompositionSchema;
  time: number;
  epoch: string;
  locked: boolean;
  pause(): void;
  command(route: string, body: Record<string, unknown>): Promise<void>;
  preview(
    instanceId: string,
    parameter: string,
    value: unknown | undefined,
  ): void;
}) {
  const {text:tr}=useStudioI18n();
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const run = async (operation: "add" | "remove") => {
    if (locked || pending) return;
    pause();
    setPending(true);
    setError("");
    try {
      await command("camera", { operation });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  if (!schema.cameraComponentId)
    return (
      <InspectorSection title={tr("镜头控制")}><p className="studio-field-description">
        {tr("此工程的 SDK 尚未提供作品镜头能力，请更新工程 SDK。")}
      </p></InspectorSection>
    );
  const id = document.cameraInstanceId,
    instance = id ? document.instances[id] : undefined;
  return (
    <section data-keyframe-interaction="" className="studio-camera-panel" aria-label={tr("作品摄像机")}>
      <InspectorSection title={tr("镜头控制")}>
        <p className="studio-field-description">{tr("镜头影响作品预览与导出；查看视口的缩放不改变镜头。")}</p>
        {!instance || !id ? <>
          <p className="studio-inspector-note">{tr("添加后可以制作推拉和移动镜头。")}</p>
          <div className="studio-inspector-actions"><Button data-telemetry-id="components.camera.camera-panel.button.001" size="sm" disabled={locked || pending} onClick={() => void run("add")}>{tr("添加摄影机")}</Button></div>
        </> : <div className="studio-inspector-actions"><Button data-telemetry-id="components.camera.camera-panel.button.002" variant="outline" size="sm" disabled={locked || pending} onClick={() => void run("remove")}>{tr("移除摄影机")}</Button></div>}
        {error && <p role="alert" className="studio-field-error">{tr(error)}</p>}
      </InspectorSection>
      {instance && id && (
          <div className="studio-parameter-panel">
            <ParameterGroup
              label={tr("摄影机")}
              sectionLabel={tr("镜头变换")}
              instanceId={id}
              disabled={locked || pending}
              onReset={async () => {
                pause();
                await command("camera", { operation: "reset" });
              }}
            >
              {Object.entries(
                schema.components[schema.cameraComponentId].parameters,
              ).map(([name, parameter]) => (
                <ParameterField
                  key={name}
                  keyframeTracks={[{instanceId:id,parameter:name}]}
                  parameter={{...parameter,label:tr(parameter.label)}}
                  value={evaluateInstanceValues(instance, schema, time)[name]}
                  testId={`camera-${name}`}
                  contextKey={parameterContextKey(
                    document,
                    schema,
                    epoch,
                    time,
                    id,
                    name,
                  )}
                  unit={
                    name === "zoom" ? "×" : name === "rotation" ? "°" : "px"
                  }
                  disabled={locked || pending}
                  onStart={pause}
                  onPreview={(value) => preview(id, name, value)}
                  onCommit={(value) =>
                    command("camera", {
                      operation: "set",
                      parameter: name as keyof CameraValue,
                      value,
                      time,
                    })
                  }
                  onReset={async () => {
                    pause();
                    await command("reset", {
                      parameters: [{ instanceId: id, parameter: name }],
                    });
                  }}
                  animated={Boolean(instance.tracks[name])}
                  onKeyframe={async () => {
                    pause();
                    await command("keyframe/set", {
                      instanceId: id,
                      parameter: name,
                      time,
                    });
                  }}
                />
              ))}
            </ParameterGroup>
          </div>
      )}
    </section>
  );
}
