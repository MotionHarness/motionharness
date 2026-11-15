import { useEffect, useRef, type CSSProperties } from "react";
import { useNumericDrag } from './useNumericDrag.js';

/** An incremental encoder, sharing the numeric field's draft and commit path.
 * Rotation can exceed a turn and scale can exceed 100%; the face never clamps data. */
export function Dial(props: {
  angle?: number;
  telemetryId?: string;
  "data-dial-kind"?: string;
  className?: string;
  faceClassName?: string;
  wrapperClassName?: string;
  valueText?: string;
  instruction?: string;
  onBlur?: import("react").FocusEventHandler<HTMLButtonElement>;
  label: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  mixed?: boolean;
  disabled?: boolean;
  readVersion?(): string;
  subscribeVersion?(listener:()=>void):()=>void;
  resetKey?: string | number;
  describedBy?: string;
  adjust(value: number, delta: number, fine: boolean): number;
  onBegin(): void;
  onChange(value: number): void;
  onCommit(): void;
  onCancel(): void;
}) {
  const contextKey = () => props.readVersion?.() ?? '';
  const current = useRef(props);
  current.current = props;
  const gesture = useRef<{
    value: number;
    context: string; reset: string | number | undefined;
  } | null>(null);
  const pointerStart = useRef(props.value);
  const numericDrag = useNumericDrag({
    readVersion: () => JSON.stringify([contextKey(),props.resetKey]), subscribeVersion:props.subscribeVersion, disabled: props.disabled, axis: 'diagonal',
    onMove: distance => props.onChange(props.adjust(pointerStart.current, distance / 2, false)),
    onEnd: () => props.onCommit(), onCancel: props.onCancel,
  });
  useEffect(() => numericDrag.cancel, [props.resetKey,props.disabled]);
  const cancel = () => { numericDrag.cancel(); gesture.current = null; current.current.onCancel(); };
  const valid = () => {
    const active = gesture.current;
    return active && !props.disabled && active.context === contextKey() && active.reset === props.resetKey ? active : null;
  };
  const finish = () => {
    const active = valid();
    gesture.current = null;
    if (active) props.onCommit();
    else props.onCancel();
  };
  useEffect(() => {
    if (gesture.current) { gesture.current = null; current.current.onCancel(); }
  }, [props.resetKey, props.disabled]);
  useEffect(() => props.subscribeVersion?.(() => {
    if (gesture.current && gesture.current.context !== contextKey()) {
      gesture.current = null; current.current.onCancel();
    }
  }), [props.subscribeVersion]);
  useEffect(() => {
    const loseWindow = () => { if (gesture.current) cancel(); };
    window.addEventListener("blur", loseWindow);
    return () => window.removeEventListener("blur", loseWindow);
  }, []);
  const angle = props.angle ?? (props.min !== undefined && props.max !== undefined && props.max > props.min ? -135 + (props.value-props.min)/(props.max-props.min)*270 : props.value);
  return <div data-slot="dial-wrap" className={props.wrapperClassName}>
    <button
      type="button"
      data-slot="dial" className={props.className}
      data-telemetry-id={props.telemetryId} data-dial-kind={props["data-dial-kind"]}
      data-mixed={props.mixed || undefined}
      role="spinbutton"
      aria-label={props.label}
      aria-valuenow={props.mixed ? undefined : props.value}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuetext={props.valueText ?? `${Number(props.value.toFixed(4))}${props.unit ?? ""}`}
      aria-describedby={props.describedBy}
      title={props.instruction}
      disabled={props.disabled}
      style={{ "--mh-ui-dial-angle": `${angle}deg` } as CSSProperties}
      onPointerDown={event => {
        if (event.button !== 0 || props.disabled || numericDrag.active()) return;
        event.preventDefault();
        gesture.current = null;
        props.onBegin();
        event.currentTarget.focus();
        pointerStart.current = props.value;
        numericDrag.start(event);
      }}
      onBlur={event => {
        props.onBlur?.(event);
        if(event.defaultPrevented){numericDrag.cancel();gesture.current=null;return;}
        if (numericDrag.active()) cancel();
        else if (gesture.current) finish();
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || props.disabled) return;
        if (event.key === "Escape") {
          event.preventDefault(); event.stopPropagation(); cancel(); return;
        }
        const delta = ({ ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 } as Record<string, number>)[event.key];
        const endpoint = event.key === "Home" ? props.min : event.key === "End" ? props.max : undefined;
        if (delta === undefined && endpoint === undefined) return;
        event.preventDefault(); event.stopPropagation();
        if (numericDrag.active()) return;
        if (!valid()) {
          props.onBegin();
          gesture.current = { value: props.value, context: contextKey(), reset: props.resetKey };
        }
        const active = gesture.current!;
        active.value = endpoint ?? props.adjust(active.value, delta, event.shiftKey);
        props.onChange(active.value);
      }}
      onKeyUp={event => {
        if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"].includes(event.key)) {
          event.stopPropagation();
          if (gesture.current && !numericDrag.active()) finish();
        }
      }}
    ><span data-slot="dial-face" className={props.faceClassName} aria-hidden="true"><i /></span></button>
  </div>;
}

export {useNumericDrag} from "./useNumericDrag.js";
