import {FieldMessage} from '@motionharness/ui/field';
import { useStudioI18n } from "../../lib/i18n.js";
import { useId, useRef } from "react";
import { Input } from "@motionharness/ui/input";
import { Button } from "@motionharness/ui/button";
import { RangeInput } from "@motionharness/ui/slider";
import {Dial} from '@motionharness/ui/dial';
import {useEditContext,type EditContextSource} from './edit-context.js';
import { useValueDraft, type ValueEditorProps } from "./useValueDraft.js";
import { useNumericDrag } from './useNumericDrag.js';

export type NumericDialKind='scale'|'rotation';
function NumericDial(props:{
 kind:NumericDialKind;label:string;value:number;min?:number;max?:number;unit?:string;mixed?:boolean;disabled?:boolean;
 contextKey:EditContextSource;resetToken?:string|number;describedBy?:string;
 adjust(value:number,delta:number,fine:boolean):number;
 onBegin():void;onChange(value:number):void;onCommit():void;onCancel():void;
}){
 const {text}=useStudioI18n(),context=useEditContext(props.contextKey);
 const angle=props.kind==='rotation'?((props.value%360)+360)%360:Math.max(-135,Math.min(135,(props.value-100)*1.35));
 return <Dial {...props} data-dial-kind={props.kind} telemetryId="components.parameters.numeric-dial.adjust" angle={angle} label={text('{0}旋钮',[props.label])}
  className="studio-numeric-dial" faceClassName="studio-dial-face" wrapperClassName="studio-dial-wrap"
  valueText={props.mixed?text('多个值'):`${Number(props.value.toFixed(4))}${props.unit??''}`}
  instruction={text('拖动调节，Shift 精细调节；Esc 取消')}
  resetKey={JSON.stringify([context.read(),props.resetToken])} readVersion={context.read} subscribeVersion={context.subscribe}
  onBlur={event=>{if(event.relatedTarget instanceof Element&&event.relatedTarget.closest('.studio-numeric-editor')===event.currentTarget.closest('.studio-numeric-editor'))event.preventDefault();}}/>;
}
export function parseNumericInput(text: string, min?: number, max?: number) {
  if (!text.trim() || !Number.isFinite(Number(text)))
    throw new Error("请输入有效数字");
  const value = Number(text);
  if (min !== undefined && value < min) throw new Error(`数值不能小于 ${min}`);
  if (max !== undefined && value > max) throw new Error(`数值不能大于 ${max}`);
  return value;
}
export function stepNumericValue(
  value: number,
  delta: number,
  step: number,
  min = -Infinity,
  max = Infinity,
) {
  const increment = Number.isFinite(step) && step > 0 ? step : 1,
    candidate = value + delta * increment;
  if (!Number.isFinite(candidate)) return value;
  const [significand, exponent = "0"] = increment.toString().split("e");
  const precision = Math.max(
    0,
    (significand.split(".")[1]?.length ?? 0) - Number(exponent) + 1,
  );
  const rounded =
    precision <= 15 ? Number(candidate.toFixed(precision)) : candidate;
  return Math.max(min, Math.min(max, rounded));
}
export function NumericEditor({
  min,
  max,
  minExclusive = false,
  step: stepOption,
  unit,
  displayPrecision = 4,
  showRange = false,
  restrictInput = false,
  previewValue,
  scrub,
  dial,
  ...props
}: ValueEditorProps<number> & {
  min?: number;
  max?: number;
  minExclusive?: boolean;
  step?: number;
  unit?: string;
  displayPrecision?: number;
  showRange?: boolean;
  restrictInput?: boolean;
  previewValue?: number;
  scrub?: {contextKey:string;change(value:number):void;cancel():void};
  dial?: NumericDialKind;
}) {
  const {text:tr}=useStudioI18n();
  const step =
    stepOption ??
    (min !== undefined && max !== undefined && max > min && max - min <= 1
      ? 0.01
      : 1);
  const parse = (text: string) => {
    const value = parseNumericInput(text, min, max);
    if (minExclusive && min !== undefined && value <= min)
      throw new Error(`数值必须大于 ${min}`);
    return value;
  };
  const editor = useValueDraft({
      ...props,
      format: (value) => String(value),
      parse,
    }),
    id = useId();
  const error = restrictInput ? undefined : editor.error;
  const dragStart = useRef({value:props.value,context:scrub?.contextKey}),
    suppressBlur = useRef(false), suppressClick = useRef(false), dragInput = useRef<HTMLInputElement | null>(null);
  const numericDrag = useNumericDrag({
    contextKey: scrub?.contextKey ?? props.contextKey, resetToken: props.resetToken, disabled: props.disabled || editor.pending,
    axis: 'horizontal',
    onMove: distance => {
      suppressClick.current = true;
      const value=stepNumericValue(dragStart.current.value, distance / 2, step, minExclusive && min !== undefined ? min + step * .1 : min, max);
      if(scrub) scrub.change(value); else editor.change(String(value));
    },
    onEnd: moved => { if (!moved) dragInput.current?.focus(); else if (!scrub) void editor.commit(); },
    onCancel: () => {
      if (!scrub) editor.cancel();
      else if (suppressClick.current && !props.disabled && dragInput.current?.isConnected && scrub.contextKey===dragStart.current.context) scrub.cancel();
    },
  });
  const rangeGesture = useRef<{context:string;cancelled:boolean}|null>(null);
  return (
    <div
      className="studio-numeric-editor"
      data-studio-menu-interactive=""
      data-studio-value-draft={editor.dirty || editor.pending ? 'editing' : 'committed'}
      data-pending={editor.pending || undefined}
      data-has-dial={Boolean(dial) || undefined}
      data-has-range={showRange && min !== undefined && max !== undefined && max > min || undefined}
    >
      {dial && <NumericDial
        kind={dial} label={props.label} unit={unit}
        value={editor.active && editor.text.trim() && Number.isFinite(Number(editor.text)) ? Number(editor.text) : previewValue ?? props.value}
        mixed={props.mixed && !editor.text.trim()} disabled={props.disabled || editor.pending}
        contextKey={props.contextKey} resetToken={props.resetToken}
        min={minExclusive && min !== undefined ? min + step * .1 : min} max={max}
        describedBy={error ? id : undefined}
        adjust={(value, delta, fine) => stepNumericValue(value, delta * (fine ? .1 : 1), step, minExclusive && min !== undefined ? min + step * .1 : min, max)}
        onBegin={editor.begin} onChange={value => editor.change(String(value))}
        onCommit={() => void editor.commit()} onCancel={editor.cancel}
      />}
      <div className="studio-numeric-input">
        <Input
          aria-label={props.label}
          role="spinbutton"
          inputMode="decimal"
          autoComplete="off"
          draggable={false}
          value={
            !editor.active && !props.mixed && displayPrecision !== undefined
              ? String(Number((previewValue ?? props.value).toFixed(displayPrecision)))
              : editor.text
          }
          placeholder={props.mixed ? tr("多个值") : undefined}
          disabled={props.disabled || editor.pending}
          aria-valuenow={
            Number.isFinite(Number(editor.text)) && editor.text !== ""
              ? Number(editor.text)
              : undefined
          }
          aria-valuemin={min}
          aria-valuemax={max}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? id : undefined}
          onFocus={editor.begin}
          onChange={(event) => {
            const value = event.target.value;
            if (restrictInput && !(min !== undefined && min >= 0 ? /^\d*\.?\d*$/ : /^-?\d*\.?\d*$/).test(value)) return;
            editor.change(value);
          }}
          onBlur={(event) => {
            if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.studio-numeric-editor') === event.currentTarget.closest('.studio-numeric-editor')) return;
            if (numericDrag.active()) { numericDrag.cancel(); return; }
            if (suppressBlur.current) {
              suppressBlur.current = false;
              return;
            }
            if (restrictInput) {
              try { parse(editor.text); }
              catch { editor.cancel(); return; }
            }
            void editor.commit();
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              numericDrag.cancel();
              suppressBlur.current = true;
              editor.cancel();
              event.currentTarget.blur();
            } else if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              const value = Number(editor.text);
              editor.change(
                String(
                  stepNumericValue(
                    Number.isFinite(value) && editor.text.trim()
                      ? value
                      : props.value,
                    (event.key === "ArrowUp" ? 1 : -1) *
                      (event.shiftKey ? 0.1 : 1),
                    step,
                    min,
                    max,
                  ),
                ),
              );
            }
          }}
          onPointerDown={(event) => {
            suppressClick.current = false;
            if (
              event.button !== 0 ||
              props.disabled ||
              editor.pending ||
              editor.active ||
              event.currentTarget.ownerDocument.activeElement === event.currentTarget
            )
              return;
            event.preventDefault(); event.stopPropagation();
            const focused = event.currentTarget.ownerDocument.activeElement;
            if (focused instanceof HTMLElement) focused.blur();
            dragInput.current = event.currentTarget;
            dragStart.current = {value:props.value,context:scrub?.contextKey};
            if (scrub) props.onStart?.(); else editor.begin();
            numericDrag.start(event);
          }}
          data-telemetry-id="components.parameters.numeric-editor.value"
          onClick={event => { if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); } }}
        />
        {unit && <span className="studio-field-unit">{unit}</span>}
      </div>
      {showRange && min !== undefined && max !== undefined && max > min && <RangeInput data-telemetry-id="components.parameters.numeric-editor.input.001" appearance="fader"
        aria-label={tr("{0}滑条",[props.label])}
        min={minExclusive ? min + step : min} max={max} step={step}
        value={Math.max(min,Math.min(max,Number.isFinite(Number(editor.text))&&editor.text!==""?Number(editor.text):props.value))}
        disabled={props.disabled || editor.pending}
        onPointerDown={()=>{rangeGesture.current={context:editor.contextKey(),cancelled:false};editor.begin();}}
        onChange={event=>{const active=rangeGesture.current;if(active&&(active.cancelled||active.context!==editor.contextKey())){active.cancelled=true;editor.cancel();return;}editor.change(event.target.value);}}
        onPointerUp={()=>{const active=rangeGesture.current;rangeGesture.current=null;if(!active||!active.cancelled&&active.context===editor.contextKey())void editor.commit();else editor.cancel();}}
        onKeyUp={event=>{if(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End","PageUp","PageDown"].includes(event.key))void editor.commit();}}
        onBlur={()=>void editor.commit()}
        onPointerCancel={()=>{if(rangeGesture.current)rangeGesture.current.cancelled=true;editor.cancel();}}
        onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();if(rangeGesture.current)rangeGesture.current.cancelled=true;editor.cancel();}else rangeGesture.current=null;}}
      />}
      {error && (
        <FieldMessage id={id} className="studio-field-error">
          {tr(error)}
          <Button data-telemetry-id="components.parameters.numeric-editor.button.001" variant="ghost" size="xs" onClick={editor.cancel}>
            {tr("取消修改")}
          </Button>
        </FieldMessage>
      )}
    </div>
  );
}
