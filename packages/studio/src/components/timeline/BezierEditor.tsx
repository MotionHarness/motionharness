import { useStudioScope, inStudioScope } from '../../studio/scope.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "react";
import type { CubicBezierEasing } from "@motionharness/sdk";
import { cubicBezier } from "@motionharness/sdk/easing";
import { NumericEditor } from "../parameters/NumericEditor.js";
export function BezierEditor({
  value,
  contextKey,
  disabled,
  onPreview,
  onCommit,
}: {
  value: CubicBezierEasing;
  contextKey: string;
  disabled?: boolean;
  onPreview?(value: CubicBezierEasing | undefined): void;
  onCommit(value: CubicBezierEasing): Promise<void>;
}) {
  const {text:tr}=useStudioI18n();
  const studioScope = useStudioScope();
  const [draft, setDraft] = useState<CubicBezierEasing>(),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const latest = useRef({ value, contextKey, disabled, onPreview, onCommit });
  latest.current = { value, contextKey, disabled, onPreview, onCommit };
  const drag = useRef<{
    pointer: number;
    control: 1 | 2;
    context: string;
    rect: DOMRect;
    min: number;
    max: number;
    value: CubicBezierEasing;
  } | null>(null);
  const cancel = () => {
    drag.current = null;
    setDraft(undefined);
    latest.current.onPreview?.(undefined);
  };
  useEffect(() => {
    cancel();
    setError("");
  }, [contextKey]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (!inStudioScope(studioScope, event)) return;
      if (event.key === "Escape" && drag.current) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", cancel);
      latest.current.onPreview?.(undefined);
    };
  }, []);
  const change = (next: CubicBezierEasing) => {
    setDraft(next);
    setError("");
    onPreview?.(next);
  };
  const save = async (next: CubicBezierEasing) => {
    if (disabled || pending) return;
    const context = contextKey;
    setPending(true);
    setError("");
    try {
      await onCommit(next);
      if (latest.current.contextKey === context) cancel();
    } catch (cause) {
      if (latest.current.contextKey === context) {
        setError(cause instanceof Error ? cause.message : String(cause));
        cancel();
      }
    } finally {
      setPending(false);
    }
  };
  const curve = draft ?? value,
    min = drag.current?.min ?? Math.min(-0.25, curve.y1, curve.y2),
    max = drag.current?.max ?? Math.max(1.25, curve.y1, curve.y2),
    x = (n: number) => 24 + n * 192,
    y = (n: number) => 136 - ((n - min) / (max - min)) * 112;
  return (
    <div className="studio-bezier-editor">
      <svg
        viewBox="0 0 240 160"
        preserveAspectRatio="none"
        aria-label={tr("贝塞尔缓动曲线")}
        onPointerMove={(event) => {
          const active = drag.current;
          if (
            !active ||
            active.pointer !== event.pointerId ||
            active.context !== contextKey
          )
            return;
          const px =
              ((event.clientX - active.rect.left) / active.rect.width) * 240,
            py = ((event.clientY - active.rect.top) / active.rect.height) * 160;
          const nx = Math.max(0, Math.min(1, (px - 24) / 192)),
            ny = active.min + ((136 - py) / 112) * (active.max - active.min);
          active.value =
            active.control === 1
              ? cubicBezier(nx, ny, active.value.x2, active.value.y2)
              : cubicBezier(active.value.x1, active.value.y1, nx, ny);
          change(active.value);
        }}
        onPointerUp={(event) => {
          const active = drag.current;
          if (!active || active.pointer !== event.pointerId) return;
          drag.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
          void save(active.value);
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={() => {
          if (drag.current) cancel();
        }}
      >
        <path
          className="studio-curve-grid"
          d={`M24 ${y(0)}H216 M24 ${y(1)}H216 M24 16V136 M216 16V136`}
        />
        <path
          className="studio-curve-handle-line"
          d={`M${x(0)} ${y(0)}L${x(curve.x1)} ${y(curve.y1)} M${x(1)} ${y(1)}L${x(curve.x2)} ${y(curve.y2)}`}
        />
        <path
          className="studio-curve-path"
          d={`M${x(0)} ${y(0)} C${x(curve.x1)} ${y(curve.y1)} ${x(curve.x2)} ${y(curve.y2)} ${x(1)} ${y(1)}`}
        />
        {([1, 2] as const).map((control) => (
          <circle
            data-telemetry-id={`timeline.bezier.handle.${control}`}
            key={control}
            cx={x(control === 1 ? curve.x1 : curve.x2)}
            cy={y(control === 1 ? curve.y1 : curve.y2)}
            r={5}
            role="slider"
            tabIndex={disabled || pending ? -1 : 0}
            aria-label={tr("贝塞尔控制点 {0}",[control])}
            aria-valuetext={`${control === 1 ? curve.x1 : curve.x2}, ${control === 1 ? curve.y1 : curve.y2}`}
            aria-disabled={disabled || pending}
            onPointerDown={(event) => {
              if (disabled || pending || event.button !== 0) return;
              event.preventDefault();
              const svg = event.currentTarget.ownerSVGElement!;
              event.currentTarget.focus();
              drag.current = {
                pointer: event.pointerId,
                control,
                context: contextKey,
                rect: svg.getBoundingClientRect(),
                min,
                max,
                value: curve,
              };
              svg.setPointerCapture(event.pointerId);
            }}
            onKeyDown={(event) => {
              if (
                disabled ||
                pending ||
                !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                  event.key,
                )
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              const step = event.shiftKey ? 0.001 : 0.01;
              let a = control === 1 ? curve.x1 : curve.x2,
                b = control === 1 ? curve.y1 : curve.y2;
              if (event.key === "ArrowLeft") a -= step;
              if (event.key === "ArrowRight") a += step;
              if (event.key === "ArrowUp") b += step;
              if (event.key === "ArrowDown") b -= step;
              a = Math.max(0, Math.min(1, a));
              void save(
                control === 1
                  ? cubicBezier(a, b, curve.x2, curve.y2)
                  : cubicBezier(curve.x1, curve.y1, a, b),
              );
            }}
          />
        ))}
      </svg>
      <div className="studio-bezier-fields">
        {(["x1", "y1", "x2", "y2"] as const).map((axis) => (
          <label key={axis}>
            <span>{axis.toUpperCase()}</span>
            <NumericEditor
              label={tr("贝塞尔 {0}",[axis])}
              value={value[axis]}
              previewValue={curve[axis]}
              contextKey={contextKey}
              min={axis.startsWith("x") ? 0 : undefined}
              max={axis.startsWith("x") ? 1 : undefined}
              step={0.01}
              displayPrecision={4}
              disabled={disabled || pending}
              onPreview={(next) => {
                if (next === undefined) {
                  cancel();
                  return;
                }
                change({ ...curve, [axis]: next });
              }}
              onCommit={(next) => save({ ...curve, [axis]: next })}
            />
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="studio-field-error">
          {tr(error)}
        </p>
      )}
    </div>
  );
}
