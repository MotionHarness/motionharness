import {FieldGroup} from '@motionharness/ui/field';
import { TransformFields } from "./TransformFields.js";
import { useStudioI18n } from "../../lib/i18n.js";
import { Children, isValidElement, createContext, useState, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@motionharness/ui/button";
export const ParameterGroupContext = createContext({
  resetToken: 0,
  pending: false,
  scaleLinked: true,
});
export function ParameterGroup({
  label,
  kindLabel = "COMP",
  instanceId,
  disabled,
  onReset,
  onResetParameters,
  children,
  transformControls,
  timeControls,
  supplementaryControls,
  sectionLabel = "内容与外观",
}: {
  label: string;
  kindLabel?:string;
  instanceId: string;
  disabled?: boolean;
  onReset(): Promise<void>;
  onResetParameters?(names:string[]):Promise<void>;
  children: ReactNode;
  transformControls?:ReactNode;
  timeControls?:ReactNode;
  supplementaryControls?:ReactNode;
  sectionLabel?: string;
}) {
  const {text:tr}=useStudioI18n();
  const [scaleLinked, setScaleLinked] = useState(true);
  const [open, setOpen] = useState(true), [geometryOpen,setGeometryOpen]=useState(true);
  const elements=Children.toArray(children);
  const isGeometry=(child:ReactNode)=>isValidElement<{parameter?:{kind:string;basicProperty?:string};parameterName?:string}>(child)&&(["transform","geometry"].includes(child.props.parameter?.kind??"")||Boolean(child.props.parameter?.basicProperty));
  const geometry=elements.filter(isGeometry), content=elements.filter(child=>!isGeometry(child));
  const [resetToken, setResetToken] = useState(0),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string>();
  const reset = async (names?:string[]) => {
    if (disabled || pending) return;
    setResetToken((value) => value + 1);
    setPending(true);
    setError(undefined);
    try {
      if(names&&onResetParameters)await onResetParameters(names);else await onReset();
    } catch (cause) {
      setOpen(true);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <ParameterGroupContext.Provider value={{ resetToken, pending, scaleLinked }}>
      <FieldGroup asChild><fieldset
        className="studio-parameter-group"
        data-instance-id={instanceId}
        disabled={disabled || pending}
      >
        <legend><small>{kindLabel}</small><b>{label}</b></legend>
        {error && <p className="studio-field-error" role="alert">{tr(error)}</p>}
        <details
          className="studio-parameter-section"
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary>
          <span>{tr(sectionLabel)}</span>
            <Button data-telemetry-id="components.parameters.parameter-group.button.001"
              variant="ghost"
              size="icon-xs"
              aria-label={tr("重置{0}可编辑参数",[label])}
              title={tr("恢复此组件可编辑参数的默认值")}
              disabled={disabled || pending}
              onPointerDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void reset(onResetParameters?content.flatMap(child=>isValidElement<{parameterName?:string}>(child)&&child.props.parameterName?[child.props.parameterName]:[]):undefined);
              }}
            >
              <RotateCcw size={13} />
            </Button>
            <span aria-hidden="true">{open ? "−" : "＋"}</span>
          </summary>
          <div>
            {content}
            {/* Extension components may render null; show this only when no controls render. */}
            <p className="studio-parameter-empty">{tr(sectionLabel === "内容与外观" ? "暂无可调整的内容与外观参数。" : "暂无可调整的参数。")}</p>
          </div>
        </details>
        {supplementaryControls}
        {geometry.length>0&&<details className="studio-parameter-section" open={geometryOpen} onToggle={event=>setGeometryOpen(event.currentTarget.open)}>
          <summary><span>{tr("位置与变换")}</span>{onResetParameters&&<Button data-telemetry-id="components.parameters.parameter-group.button.002" variant="ghost" size="icon-xs" aria-label={tr("重置位置与变换")} disabled={disabled||pending} onPointerDown={event=>event.preventDefault()} onClick={event=>{event.preventDefault();event.stopPropagation();void reset(geometry.flatMap(child=>isValidElement<{parameterName?:string}>(child)&&child.props.parameterName?[child.props.parameterName]:[]));}}><RotateCcw size={13}/></Button>}<span aria-hidden="true">{geometryOpen?"−":"＋"}</span></summary>
          <div><TransformFields anchorPresets={transformControls} scaleLinked={scaleLinked} onScaleLinkChange={setScaleLinked}>{geometry}</TransformFields></div>
        </details>}
        {timeControls}
      </fieldset></FieldGroup>
    </ParameterGroupContext.Provider>
  );
}
