import { t } from "@motionharness/core/i18n";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { MH_CAPTURE_SYNC_MARKER_SIZE, MH_CAPTURE_SYNC_TOKEN_BITS, mhCaptureTileCssRect, mhCaptureRuntimeScale, type MhCaptureLayout } from "./capture-layout.js";
import type { MhExportSurfaceAdapter } from "./export-types.js";
import { MhRenderResolutionProvider, mhOutputPixelRatio } from "@motionharness/core/graphics/resolution";

export interface CaptureSurfaceProps {
  width: number;
  height: number;
  background?: string;
  className?: string;
  renderRuntime(context: { time: number; pixelRatio?: number }): ReactNode;
  prepareFrame?(time: number, options?: { signal?: AbortSignal }): void | Promise<void>;
}

const afterPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
const captureActiveAttribute = "data-mh-export-capture-active";

function setCaptureCursorHidden(hidden: boolean) {
  if (typeof document === "undefined") return;
  if (hidden) document.documentElement.setAttribute(captureActiveAttribute, "");
  else document.documentElement.removeAttribute(captureActiveAttribute);
}

function markerGradient(token: number) {
  const stops = Array.from({ length: MH_CAPTURE_SYNC_TOKEN_BITS }, (_, bit) => {
    const color = Math.floor(token / 2 ** bit) % 2 ? "#fff" : "#000";
    const start = (bit * 100) / MH_CAPTURE_SYNC_TOKEN_BITS;
    const end = ((bit + 1) * 100) / MH_CAPTURE_SYNC_TOKEN_BITS;
    return `${color} ${start}% ${end}%`;
  });
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

export const CaptureSurface = forwardRef<
  MhExportSurfaceAdapter,
  CaptureSurfaceProps
>(function CaptureSurface(
  {
    width,
    height,
    background = "#000000",
    className,
    renderRuntime,
    prepareFrame,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<HTMLDivElement>(null);
  const heartbeatRef = useRef<HTMLElement>(null);
  const heartbeatSerialRef = useRef(0);
  const prepareFrameRef = useRef(prepareFrame);
  const serialRef = useRef(0);
  const layoutRef = useRef<MhCaptureLayout | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState(false);
  const [layout, setLayout] = useState<MhCaptureLayout | null>(null);
  const [marker, setMarker] = useState({
    token: 0,
    x: 0,
    y: 0,
  });
  const [time, setTime] = useState(0);
  const runtimeScale = layout
    ? mhCaptureRuntimeScale(
        layout,
        width,
        height,
    )
    : { x: 1, y: 1 };
  const pixelRatio = layout ? mhOutputPixelRatio(
    { width: layout.targetWidth, height: layout.targetHeight }, { width, height },
  ) : undefined;
  // Browser capture may use subsampled YUV. Leave four captured pixels of
  // scene between the copied content and the colored heartbeat, preventing
  // its chroma from bleeding into the last row of each stitched tile.
  const heartbeatHeight = Math.max(1, MH_CAPTURE_SYNC_MARKER_SIZE - 4 / (layout?.captureDensityY ?? 1));
  const maximumTileX = layout
    ? Math.max(
        0,
        ...layout.tiles.map((entry) => mhCaptureTileCssRect(layout, entry).x),
      )
    : 0;
  const maximumTileY = layout
    ? Math.max(
        0,
        ...layout.tiles.map((entry) => mhCaptureTileCssRect(layout, entry).y),
      )
    : 0;
  prepareFrameRef.current = prepareFrame;
  useEffect(() => {
    setPortalTarget(document.body);
    return () => setCaptureCursorHidden(false);
  }, []);

  useImperativeHandle(ref, () => ({
    get element() {
      if (!hostRef.current) throw new Error(t("MotionHarness 导出画面尚未挂载"));
      return hostRef.current;
    },
    async fit(next) {
      setCaptureCursorHidden(true);
      layoutRef.current = next;
      flushSync(() => {
        setLayout(next);
        setMarker((current) => ({ ...current, x: 0, y: 0 }));
        setActive(true);
      });
      if (observerRef.current) {
        observerRef.current.scrollLeft = 0;
        observerRef.current.scrollTop = 0;
      }
      await afterPaint();
    },
    async renderFrame(nextTime, options) {
      flushSync(() => setTime(nextTime));
      // flushSync commits the virtual-time DOM immediately. The capture token
      // handshake below is the compositor barrier, so waiting two display
      // refreshes here only caps deterministic export throughput.
      if (prepareFrameRef.current)
        await prepareFrameRef.current(nextTime, options);
    },
    pulseCapture() {
      heartbeatSerialRef.current += 1;
      const heartbeat = heartbeatRef.current;
      if (!heartbeat) return;
      const color = Math.imul(
        heartbeatSerialRef.current,
        0x9e3779b1,
      ) >>> 0;
      heartbeat.style.backgroundColor = `#${(color & 0xffffff)
        .toString(16)
        .padStart(6, "0")}`;
    },
    async renderTile(nextTile) {
      const nextSerial =
        (serialRef.current + 1) % 2 ** MH_CAPTURE_SYNC_TOKEN_BITS;
      serialRef.current = nextSerial;
      if (!observerRef.current)
        throw new Error(t("MotionHarness 统一画布观察窗尚未挂载"));
      // Keep the complete target canvas mounted and move only the clipped
      // compositor observation window. The marker commits below still create
      // a unique captured frame without relying on pointer input.
      const cssTile = mhCaptureTileCssRect(
        layoutRef.current ?? {
          captureDensityX: 1,
          captureDensityY: 1,
        },
        nextTile,
      );
      observerRef.current.scrollLeft = cssTile.x;
      observerRef.current.scrollTop = cssTile.y;
      flushSync(() =>
        setMarker({
          token: nextSerial,
          x: cssTile.x,
          y: cssTile.y,
        }),
      );
      return nextSerial;
    },
    async commitTile(nextTile) {
      const nextSerial =
        (serialRef.current + 1) % 2 ** MH_CAPTURE_SYNC_TOKEN_BITS;
      serialRef.current = nextSerial;
      const cssTile = mhCaptureTileCssRect(
        layoutRef.current ?? {
          captureDensityX: 1,
          captureDensityY: 1,
        },
        nextTile,
      );
      flushSync(() => setMarker({ token: nextSerial, x: cssTile.x, y: cssTile.y }));
      return nextSerial;
    },
    async dispose() {
      setCaptureCursorHidden(false);
      layoutRef.current = null;
      flushSync(() => setActive(false));
      await afterPaint();
    },
  }), []);

  const runtime = (
    <div
      data-mh-export-runtime-scale
      style={{
        width: width,
        height: height,
        transform: `scale(${runtimeScale.x}, ${runtimeScale.y})`,
        transformOrigin: "0 0",
      }}
    >
      <MhRenderResolutionProvider pixelRatio={pixelRatio}>
      {renderRuntime({ time, pixelRatio })}
      </MhRenderResolutionProvider>
    </div>
  );

  const surface = (
    <div
      ref={hostRef}
      className={className}
      data-mh-export-surface
      data-mh-capture-mode="unified-observer"
      data-active={active || undefined}
      aria-hidden="true"
      style={{
        position: "fixed",
        zIndex: active ? 199 : -1,
        left: 0,
        top: 0,
        width: active ? (layout?.frameWidth ?? 1) : 1,
        height: active ? (layout?.frameHeight ?? 1) : 1,
        overflow: "clip",
        isolation: "isolate",
        contain: "strict",
        background: background,
        display: "block",
        pointerEvents: "none",
      }}
    >
      <style>{`html[${captureActiveAttribute}],html[${captureActiveAttribute}] *{cursor:none!important}`}</style>
      <div
        ref={observerRef}
        data-mh-capture-observer
        style={{
          position: "absolute",
          inset: 0,
          overflow: "hidden",
          scrollBehavior: "auto",
          background: background,
        }}
      >
        <div
          data-mh-capture-scroll-space
          style={{
            position: "relative",
            width: (layout?.frameWidth ?? 1) + maximumTileX,
            height: (layout?.frameHeight ?? 1) + maximumTileY,
            background: background,
          }}
        >
          <div
            data-mh-export-tile
            data-mh-unified-canvas
            data-mh-export-observation-guard={layout?.observationGuard ?? 0}
            style={{
              position: "absolute",
              left: 1 + (layout?.observationGuard ?? 0),
              top: layout?.observationGuard ?? 0,
              width: layout?.cssTargetWidth ?? width,
              height: layout?.cssTargetHeight ?? height,
              isolation: "isolate",
              contain: "paint",
              transform: "translateZ(0)",
              backfaceVisibility: "hidden",
              willChange: "transform",
              background: background,
            }}
          >
            {active ? runtime : null}
          </div>
          <i
            aria-hidden="true"
            data-mh-capture-sync="top"
            data-token={marker.token}
            style={{
              position: "absolute",
              zIndex: 2,
              left: marker.x,
              top: marker.y,
              width: layout?.frameWidth ?? MH_CAPTURE_SYNC_MARKER_SIZE,
              height: MH_CAPTURE_SYNC_MARKER_SIZE,
              background: markerGradient(marker.token),
              transform: "translateZ(0)",
              willChange: "background",
            }}
          />
        </div>
      </div>
      <i
        ref={heartbeatRef}
        aria-hidden="true"
        data-mh-capture-heartbeat
        style={{
          position: "absolute",
          zIndex: 3,
          left: 0,
          bottom: 0,
          width: "100%",
          height: heartbeatHeight,
          background: "#000",
          transform: "translateZ(0)",
          willChange: "background-color",
          pointerEvents: "none",
        }}
      />
    </div>
  );
  // The editor shell intentionally uses CSS zoom for its desktop UI. Element
  // Capture must not inherit that zoom (or any application transform), because
  // capture layout, sync markers and VideoFrame pixels then use different
  // coordinate systems. A body portal gives every product the same unscaled,
  // viewport-fixed capture root without changing the visible editor.
  return portalTarget ? createPortal(surface, portalTarget) : null;
});
