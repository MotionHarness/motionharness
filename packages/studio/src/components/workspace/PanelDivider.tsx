import { useRef, type KeyboardEvent } from "react";
import { useTimelinePointerDrag } from "../../studio/timeline-drag.js";
export function PanelDivider({
  axis,
  value,
  min,
  max,
  resetValue,
  onChange,
  onCommit,
  onCancel,
  onReset,
  label,
  direction = -1,
  collapseBelow,
  onCollapse,
}: {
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
  onCancel?(): void;
  onReset?(): void;
  label: string;
}) {
  const gesture = useRef<{
    element: HTMLDivElement;
    origin: number;
    initial: number;
    dragged: boolean;
  } | null>(null);
  const lastClickWasStationary = useRef(false);
  const allowDoubleClick = useRef(false);
  const finish = () => {
    const active = gesture.current;
    gesture.current = null;
    if (active) {
      delete active.element.dataset.collapsing;
      delete active.element.dataset.resizing;
      active.element.dataset.resizeEnded = "";
    }
    return active;
  };
  const clamp = (n: number) =>
    Math.round(Math.min(Math.max(min, max), Math.max(min, n)));
  const position = (event: {clientX: number; clientY: number}) => axis === "x" ? event.clientX : event.clientY;
  const measure = (event: PointerEvent, active: NonNullable<typeof gesture.current>) => {
    const delta = position(event) - active.origin;
    if (Math.abs(delta) > 3) active.dragged = true;
    const raw = active.initial + delta * direction;
    return { size: delta === 0 ? active.initial : clamp(raw), collapsing: collapseBelow !== undefined && raw < collapseBelow };
  };
  const restore = (initial: number) => {
    if (onCancel) onCancel();
    else onChange(initial);
  };
  const drag = useTimelinePointerDrag({
    move(event) {
      const active = gesture.current;
      if (!active) return;
      const { size, collapsing } = measure(event, active);
      active.element.toggleAttribute('data-collapsing', collapsing);
      onChange(size);
    },
    end(event) {
      const active = finish();
      if (!active) return;
      const { size, collapsing } = measure(event, active);
      allowDoubleClick.current = !active.dragged && lastClickWasStationary.current;
      lastClickWasStationary.current = !active.dragged;
      if (collapsing || size === active.initial) {
        restore(active.initial);
        if (collapsing) onCollapse?.();
      } else {
        onChange(size);
        onCommit?.(size);
      }
    },
    cancel() {
      const active = finish();
      lastClickWasStationary.current = false;
      if (active) restore(active.initial);
    },
  });
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const directions =
      axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (event.key === "Escape" && gesture.current) {
      drag.cancel();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!directions.includes(event.key)) return;
    event.preventDefault();
    const raw = value + (event.key === directions[0] ? -12 : 12) * direction;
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
      onPointerEnter={event => { delete event.currentTarget.dataset.resizeEnded; }}
      onDoubleClick={() => {
        if (!allowDoubleClick.current) return;
        if (onReset) {
          drag.cancel();
          onReset();
          return;
        }
        if (resetValue === undefined) return;
        drag.cancel();
        const next = clamp(resetValue);
        onChange(next);
        onCommit?.(next);
      }}
      onPointerDown={(event) => {
        const element = event.currentTarget;
        if (!drag.start(event, element)) return;
        event.preventDefault();
        element.focus({ preventScroll: true });
        delete element.dataset.resizeEnded;
        element.dataset.resizing = "";
        gesture.current = { element, origin: position(event), initial: value, dragged: false };
      }}
    />
  );
}
