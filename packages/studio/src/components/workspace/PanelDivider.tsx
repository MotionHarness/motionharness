import { useEffect, useRef, type KeyboardEvent } from "react";
export function PanelDivider({
  axis,
  value,
  min,
  max,
  resetValue,
  onChange,
  onCommit,
  onReset,
  label,
  direction = -1,
  collapseBelow,
  onCollapse,
}: {
  /** Dragging past this value (toward the edge) puts the panel away on release. */
  collapseBelow?: number;
  onCollapse?(): void;
  direction?: 1 | -1;
  axis: "x" | "y";
  value: number;
  min: number;
  max: number;
  resetValue?: number;
  onChange(value: number): void;
  onCommit?(value: number): void;
  onReset?(): void;
  label: string;
}) {
  const gesture = useRef<{
    pointer: number;
    origin: number;
    initial: number;
    latest: number;
    collapsing: boolean;
  } | null>(null);
  const callbacks = useRef({ onChange });
  callbacks.current = { onChange };
  const cancel = () => {
    const active = gesture.current;
    gesture.current = null;
    if (active) callbacks.current.onChange(active.initial);
  };
  useEffect(() => {
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  const clamp = (n: number) =>
    Math.round(Math.min(Math.max(min, max), Math.max(min, n)));
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const directions =
      axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (event.key === "Escape" && gesture.current) {
      cancel();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!directions.includes(event.key)) return;
    event.preventDefault();
    const raw = value + (event.key === directions[0] ? -12 : 12) * direction;
    // Past the minimum toward the edge, the keyboard puts the panel away as dragging does.
    if (onCollapse && collapseBelow !== undefined && raw < min) { onCollapse(); return; }
    const next = clamp(raw);
    onChange(next);
    onCommit?.(next);
  };
  return (
    <div
      className={`studio-divider studio-divider-${axis}`}
      role="separator"
      data-telemetry-id={`workspace.divider.${axis}`}
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, max)}
      aria-valuenow={value}
      onKeyDown={key}
      onDoubleClick={() => {
        if (onReset) {
          cancel();
          onReset();
          return;
        }
        if (resetValue === undefined) return;
        cancel();
        const next = clamp(resetValue);
        onChange(next);
        onCommit?.(next);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || gesture.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        gesture.current = {
          pointer: event.pointerId,
          origin: axis === "x" ? event.clientX : event.clientY,
          initial: value,
          latest: value,
          collapsing: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const active = gesture.current;
        if (!active || active.pointer !== event.pointerId) return;
        const raw = active.initial + ((axis === "x" ? event.clientX : event.clientY) - active.origin) * direction;
        active.latest = clamp(raw);
        active.collapsing = collapseBelow !== undefined && raw < collapseBelow;
        if (active.collapsing) event.currentTarget.dataset.collapsing = ""; else delete event.currentTarget.dataset.collapsing;
        onChange(active.latest);
      }}
      onPointerUp={(event) => {
        const active = gesture.current;
        if (!active || active.pointer !== event.pointerId) return;
        gesture.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        delete event.currentTarget.dataset.collapsing;
        if (active.collapsing && onCollapse) { onChange(active.initial); onCollapse(); return; }
        if (active.latest !== active.initial) onCommit?.(active.latest);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    />
  );
}
