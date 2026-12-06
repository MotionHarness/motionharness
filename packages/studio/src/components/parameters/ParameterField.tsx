import {Field,FieldHeader,FieldLabel,FieldActions,FieldControl,FieldDescription,FieldMessage} from '@motionharness/ui/field';
import { ParameterKeyframeNavigation, type KeyframeTrackReference } from './ParameterKeyframeNavigation.js';
import {parameterPresentation} from "../../lib/parameter-labels.js";
import { useStudioI18n } from "../../lib/i18n.js";
import {
  GeometryControls,
  type GeometrySettingsEdit,
} from "./GeometryControls.js";
import type {
  GeometryValue,
  GeometryReference,
} from "@motionharness/sdk/geometry";
import { ParameterGroupContext } from "./ParameterGroup.js";
import {AiMarkerTarget} from '../timeline/AiMarkerTarget.js';
import { useState, useRef, useContext, type ReactNode } from "react";
import type { ParameterSchema, TransformValue,MarkerTarget } from "@motionharness/sdk";
import { Diamond, RotateCcw } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import { Checkbox } from "@motionharness/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@motionharness/ui/select";
import { NumericEditor } from "./NumericEditor.js";
import { TextEditor } from "./TextEditor.js";
import { ColorEditor } from "./ColorEditor.js";
import type {EditContextSource} from './edit-context.js';
const axes = [
  ["x", "水平位置", "px"],
  ["y", "垂直位置", "px"],
  ["scaleX", "水平缩放", "%"],
  ["scaleY", "垂直缩放", "%"],
  ["rotation", "旋转", "°"],
] as const;
export function ParameterField({
  parameter: sourceParameter,
  density = "compact",
  value,
  previewValue,
  contextKey,
  disabled,
  mixed,
  animated,
  onStart,
  onPreview,
  onCommit,
  onReset,
  resetDescription = "恢复当前源码默认值",
  onKeyframe,
  keyframeTracks,
  assetEditor,
  children,
  testId,
  unit,
  geometryReference,
  onGeometrySettings,
  minExclusive,
  compactLabel,
  markerTarget,
}: {
  parameter: ParameterSchema;
  density?:"compact"|"comfortable";
  parameterName?: string;
  value: unknown;
  previewValue?: unknown;
  contextKey: EditContextSource;
  disabled?: boolean;
  mixed?: boolean;
  animated?: boolean;
  onStart?(): void;
  onPreview?(value: unknown | undefined, options?: {scaleLinked:boolean}): void;
  onCommit(value: unknown, options?: {scaleLinked:boolean}): Promise<void>;
  onReset?(options?: {scaleLinked:boolean}): Promise<void>;
  resetDescription?: string;
  onKeyframe?(): Promise<void>;
  keyframeTracks?: readonly KeyframeTrackReference[];
  assetEditor?: ReactNode;
  children?: ReactNode;
  testId: string;
  unit?: string;
  geometryReference?: GeometryReference;
  onGeometrySettings?(edit: GeometrySettingsEdit): Promise<void>;
  minExclusive?: boolean;
  compactLabel?: string;
  markerTarget?:MarkerTarget;
}) {
  const group = useContext(ParameterGroupContext);
  const {text:tr,locale}=useStudioI18n();
  const parameter=parameterPresentation(sourceParameter,locale);
  const basic = parameter.basicProperty;
  const [resetToken, setResetToken] = useState(0);
  const [error, setError] = useState<string>(),
    [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const commit = async (action: () => Promise<void>) => {
    if (disabled || pendingRef.current || group.pending)
      throw new Error("请等待当前修改完成");
    pendingRef.current = true;
    setPending(true);
    try {
      await action();
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const run = async (action: () => Promise<void>) => {
    if (disabled || pendingRef.current || group.pending) return;
    setError(undefined);
    try {
      await commit(action);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const common = {
    contextKey,
    resetToken: `${group.resetToken}:${resetToken}`,
    disabled: disabled || pending || group.pending,
    mixed,
    label: parameter.label,
    onStart,
    onPreview,
    onCommit,
  };
  const percent=basic&&['scaleX','scaleY','opacity'].includes(basic),factor=percent?100:1;
  const displayUnit=unit??(percent?'%':basic==='rotation'||basic==='skew'?'°':basic?'px':undefined);
  let control: ReactNode;
  if (parameter.kind === "number")
    control = (
      <NumericEditor
        {...common}
        value={factor === 1 ? value as number : Number(((value as number)*factor).toPrecision(14))}
        previewValue={typeof previewValue==='number'?previewValue*factor:undefined}
        onPreview={next=>{const converted=next===undefined?undefined:next/factor;if(basic==='scaleX'||basic==='scaleY')onPreview?.(converted,{scaleLinked:group.scaleLinked});else onPreview?.(converted);}}
        onCommit={next=>basic==='scaleX'||basic==='scaleY'?onCommit(next/factor,{scaleLinked:group.scaleLinked}):onCommit(next/factor)}
        min={parameter.min===undefined?undefined:parameter.min*factor}
        max={parameter.max===undefined?undefined:parameter.max*factor}
        step={parameter.step===undefined?undefined:parameter.step*factor}
        unit={displayUnit}
        minExclusive={minExclusive}
        dial={basic === 'rotation' || basic === 'skew' ? 'rotation' : basic === 'scaleX' || basic === 'scaleY' ? 'scale' : undefined}
        showRange={compactLabel === undefined || basic === 'opacity'}
      />
    );
  else if (parameter.kind === "geometry" && geometryReference)
    control = (
      <GeometryControls
        {...common}
        value={value as GeometryValue}
        reference={geometryReference}
        onSettings={onGeometrySettings}
      />
    );
  else if (parameter.kind === "text")
    control = (
      <TextEditor
        {...common}
        value={value as string}
        multiline={parameter.multiline || String(value).includes("\n")}
      />
    );
  else if (parameter.kind === "color")
    control = <ColorEditor {...common} value={value as string} />;
  else if (parameter.kind === "boolean")
    control = (
      <Checkbox data-telemetry-id="components.parameters.parameter-field.checkbox.001"
        aria-label={parameter.label}
        disabled={common.disabled}
        checked={mixed ? "indeterminate" : Boolean(value)}
        onCheckedChange={(next) => {
          onStart?.();
          void run(() => onCommit(next === true));
        }}
      />
    );
  else if (parameter.kind === "select")
    control =
      parameter.presentation === "buttons" ? (
        <div
          className="studio-option-buttons"
          role="group"
          aria-label={parameter.label}
        >
          {parameter.options?.map((option) => (
            <Button data-telemetry-id="components.parameters.parameter-field.button.001"
              key={option.value}
              variant="outline"
              size="sm"
              disabled={common.disabled}
              aria-pressed={!mixed && value === option.value}
              onClick={() => {
                onStart?.();
                void run(() => onCommit(option.value));
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : (
        <Select
          disabled={common.disabled}
          value={mixed ? "" : String(value)}
          onValueChange={(next) => {
            onStart?.();
            void run(() => onCommit(next));
          }}
        >
          <SelectTrigger data-telemetry-id="components.parameters.parameter-field.selecttrigger.002" aria-label={parameter.label}>
            <SelectValue placeholder={tr("多个值")} />
          </SelectTrigger>
          <SelectContent>
            {parameter.options?.map((option) => (
              <SelectItem data-telemetry-id="components.parameters.parameter-field.selectitem.003" key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
  else if (parameter.kind === "transform") {
    const transform = value as TransformValue;
    control = (
      <div className="studio-transform-fields">
        {axes.map(([axis, label, unit]) => {
          const scale = axis === "scaleX" || axis === "scaleY";
          return (
            <label key={axis}>
              <span>{label}</span>
              <NumericEditor
                {...common}
                label={`${parameter.label} ${label}`}
                value={transform[axis] * (scale ? 100 : 1)}
                step={scale ? 1 : axis === "rotation" ? 0.1 : 1}
                unit={unit}
                dial={scale ? 'scale' : axis === 'rotation' ? 'rotation' : undefined}
                onPreview={(next) =>
                  onPreview?.(
                    next === undefined
                      ? undefined
                      : { ...transform, [axis]: next / (scale ? 100 : 1) },
                  )
                }
                onCommit={(next) =>
                  commit(() => onCommit({ ...transform, [axis]: next / (scale ? 100 : 1) }))
                }
              />
            </label>
          );
        })}
      </div>
    );
  } else control = assetEditor;
  return (
    <AiMarkerTarget target={markerTarget??(keyframeTracks?.length===1&&keyframeTracks[0].parameter?{kind:'parameter',instanceId:keyframeTracks[0].instanceId,parameter:keyframeTracks[0].parameter,...(keyframeTracks[0].effectId?{effectId:keyframeTracks[0].effectId,name:keyframeTracks[0].name}: {})}:undefined)}>
    <Field density={density} layout={parameter.kind==="boolean"?"inline":compactLabel!==undefined?"stacked":"responsive"}
      data-keyframe-interaction="" className="studio-parameter-field"
      data-compact={compactLabel !== undefined || undefined}
      data-basic-property={parameter.basicProperty}
      data-testid={testId}
      aria-label={parameter.label}
    >
      <FieldHeader>
        <FieldLabel title={parameter.description ?? parameter.label}>{compactLabel === undefined ? parameter.label : tr(compactLabel)}</FieldLabel>
        <FieldActions>
          {onKeyframe && (
            <ParameterKeyframeNavigation tracks={keyframeTracks} label={parameter.label} disabled={common.disabled}><Button data-telemetry-id="components.parameters.parameter-field.button.004"
              variant="ghost"
              size="icon-xs"
              data-animated={animated || undefined}
              aria-label={
                animated
                  ? tr("为{0}添加关键帧",[parameter.label])
                  : tr("启用{0}关键帧",[parameter.label])
              }
              title={tr(animated ? "在当前时间添加关键帧" : "启用关键帧")}
              disabled={common.disabled}
              onClick={() => void run(onKeyframe)}
            >
              <Diamond size={13} />
            </Button></ParameterKeyframeNavigation>
          )}
          {onReset && (
            <Button data-telemetry-id="components.parameters.parameter-field.button.005"
              variant="ghost"
              size="icon-xs"
              aria-label={tr("重置{0}",[parameter.label])}
              title={tr(resetDescription)}
              disabled={common.disabled}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                setResetToken((value) => value + 1);
                void run(() => basic==='scaleX'||basic==='scaleY'?onReset({scaleLinked:group.scaleLinked}):onReset());
              }}
            >
              <RotateCcw size={13} />
            </Button>
          )}
        </FieldActions>
      </FieldHeader>
      <FieldControl>{control}</FieldControl>
      {parameter.description && compactLabel === undefined && (
        <FieldDescription className="studio-field-description">
          {parameter.description}
        </FieldDescription>
      )}
      {error && (
        <FieldMessage className="studio-field-error">
          {tr(error)}
        </FieldMessage>
      )}
      {children}
    </Field>
    </AiMarkerTarget>
  );
}
