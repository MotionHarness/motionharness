import { useStudioI18n } from "../../lib/i18n.js";
import { useRef, useState } from "react";
import {
  changeGeometryAnchor,
  convertGeometryUnit,
  resizeGeometry,
  type GeometryValue,
  type GeometryReference,
} from "@motionharness/sdk/geometry";
import { NumericEditor } from "./NumericEditor.js";
import type { ValueEditorProps } from "./useValueDraft.js";
import { Button } from "@motionharness/ui/button";
import { Checkbox } from "@motionharness/ui/checkbox";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@motionharness/ui/select";
const ANCHOR_PRESETS=[['左上',0,0],['上中',.5,0],['右上',1,0],['左中',0,.5],['中心',.5,.5],['右中',1,.5],['左下',0,1],['下中',.5,1],['右下',1,1]] as const;
export function AnchorPresets({disabled,selected,change}:{disabled:boolean;selected?:{x:number;y:number};change(anchor:{x:number;y:number}):Promise<void>}){
  const {text}=useStudioI18n(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  return <div className="studio-anchor-presets"><div role="group" aria-label={text('锚点定位')}>{ANCHOR_PRESETS.map(([label,x,y])=><Button data-telemetry-id="components.parameters.anchor-presets.button.001" key={label} size="icon-xs" variant="outline" disabled={disabled||busy} aria-label={text('锚点：{0}',[text(label)])} aria-pressed={selected?selected.x===x&&selected.y===y:undefined} title={text(label)} onClick={()=>{setBusy(true);setError('');void change({x,y}).catch(cause=>setError(String(cause))).finally(()=>setBusy(false));}}>·</Button>)}</div>{error&&<p role="alert">{text(error)}</p>}</div>;
}
export type GeometrySettingsEdit =
  | { operation: "unit"; unit: GeometryValue["unit"] }
  | { operation: "aspect-lock"; enabled: boolean };
export function GeometryControls({
  reference,
  onSettings,
  ...props
}: ValueEditorProps<GeometryValue> & {
  reference: GeometryReference;
  onSettings?(edit: GeometrySettingsEdit): Promise<void>;
}) {
  const {text}=useStudioI18n();
  const pixels=convertGeometryUnit(props.value,'px',reference);
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const pendingRef = useRef(false);
  const commit = async (work: () => Promise<void>) => {
    if (pendingRef.current || props.disabled)
      throw new Error("请等待当前修改完成");
    pendingRef.current = true;
    setPending(true);
    try {
      await work();
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const apply = async (work: () => Promise<void>) => {
    if (pendingRef.current || props.disabled) return;
    setError("");
    props.onStart?.();
    props.onPreview?.(undefined);
    try {
      await commit(work);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const fields = [
    ["x", "水平位置"],
    ["y", "垂直位置"],
    ["width", "宽度"],
    ["height", "高度"],
    ["scaleX", "水平缩放"],
    ["scaleY", "垂直缩放"],
    ["rotation", "旋转"],
    ["anchorX", "水平锚点"],
    ["anchorY", "垂直锚点"],
  ] as const;
  return (
    <div className="studio-geometry-controls">
      <div className="studio-transform-fields">
        {fields.map(([axis, label]) => {
          const scale = axis === "scaleX" || axis === "scaleY",
            size = axis === "width" || axis === "height",
            factor = scale ? 100 : 1;
          const value = (next: number) =>
            size
              ? resizeGeometry(props.value, { [axis]: next }, reference)
              : { ...props.value, [axis]: next / factor };
          return (
            <label key={axis}>
              <span>{text(label)}</span>
              <NumericEditor
                {...props}
                disabled={props.disabled || pending}
                label={`${props.label} ${text(label)}`}
                value={props.value[axis] * factor}
                min={size ? 0 : undefined}
                minExclusive={size}
                step={axis === "rotation" ? 0.1 : 1}
                unit={
                  scale
                    ? "%"
                    : axis === "rotation"
                      ? "°"
                      : axis === 'anchorX' || axis === 'anchorY' ? 'px' : props.value.unit === "composition-percent"
                        ? "%"
                        : "px"
                }
                onPreview={(next) => {
                  try {
                    props.onPreview?.(
                      next === undefined ? undefined : value(next),
                    );
                  } catch {
                    props.onPreview?.(undefined);
                  }
                }}
                onCommit={(next) => commit(() => props.onCommit(value(next)))}
              />
            </label>
          );
        })}
      </div>
      <div className="studio-geometry-settings">
        <label>
          <Checkbox data-telemetry-id="components.parameters.geometry-controls.checkbox.001"
            aria-label={text("{0}锁定宽高比",[props.label])}
            checked={props.value.aspectLocked}
            disabled={props.disabled || pending || !onSettings}
            onCheckedChange={(enabled) =>
              void apply(() =>
                onSettings!({
                  operation: "aspect-lock",
                  enabled: enabled === true,
                }),
              )
            }
          />
          {text("锁定宽高比")}
        </label>
        <Select
          value={props.value.unit}
          disabled={props.disabled || pending || !onSettings}
          onValueChange={(unit) =>
            void apply(() =>
              onSettings!({
                operation: "unit",
                unit: unit as GeometryValue["unit"],
              }),
            )
          }
        >
          <SelectTrigger data-telemetry-id="components.parameters.geometry-controls.selecttrigger.001" aria-label={text("{0}尺寸单位",[props.label])}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem data-telemetry-id="components.parameters.geometry-controls.selectitem.002" value="px">{text("像素 px")}</SelectItem>
            <SelectItem data-telemetry-id="components.parameters.geometry-controls.selectitem.003" value="composition-percent">{text("画布百分比 %")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <fieldset className="studio-anchor-control">
        <legend>{text("锚点")}</legend>
        <AnchorPresets disabled={Boolean(props.disabled || pending)}
          selected={{x:props.value.anchorX/pixels.width,y:props.value.anchorY/pixels.height}}
          change={anchor=>apply(()=>props.onCommit(changeGeometryAnchor(props.value,{x:anchor.x*pixels.width,y:anchor.y*pixels.height},reference)))}/>
        <small>{text("改变锚点时保持画面位置")}</small>
      </fieldset>
      {error && (
        <p role="alert" className="studio-field-error">
          {text(error)}
        </p>
      )}
    </div>
  );
}
