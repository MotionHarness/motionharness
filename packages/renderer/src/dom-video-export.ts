import { t } from "@motionharness/core/i18n";
import { encodeCanvasVideo } from './encode-video.js';
import { captureFailure } from "./capture-failure.js";
import { createCaptureColorCalibration } from './capture-colors.js';
import {
  finitePositive,
  MH_MIN_CAPTURE_DENSITY,
  mhEstimatedCapturePixelDensity,
  mhPlanCaptureLayout,
  mhCapturePixelDensity,
  mhNativeCaptureLayout,
  mhCapturedTileCopyRect,
  mhCompositeCapturedTile,
} from "./capture-layout.js";
import {
  abortError,
  abortableCapture,
  captureViewport,
  createFrameReader,
  stableCaptureViewport,
  waitForCaptureReacquire,
  mhCaptureDisplayMediaOptions,
  mhCaptureTrackConstraints,
  mhCreateCaptureForegroundGuard,
  mhDisposeCaptureSession,
  type MhCaptureForegroundGuard,
} from "./capture-session.js";
import {
  captureTileWithRecovery,
  createCapturedMarkerTokenReader,
} from "./capture-frames.js";
import type {
  ExportMhDomVideoOptions,
  MhCaptureProbeReport,
} from "./export-types.js";

// Keep the established import path while the capture responsibilities stay separate.
export {
  type MhCaptureTile,
  type MhCaptureSplitDirection,
  type MhCapturePixelDensity,
  type MhCaptureLayout,
  type MhExportResolutionOption,
  type MhExportResolutionContext,
  MH_MIN_CAPTURE_CORE,
  MH_MAX_CAPTURE_TILES,
  MH_MIN_CAPTURE_DENSITY,
  MH_MAX_RECOMMENDED_ASPECT_DRIFT,
  MH_CAPTURE_SYNC_RAILS,
  MH_CAPTURE_SYNC_MARKER_SIZE,
  MH_CAPTURE_SYNC_TOKEN_BITS,
  MH_CAPTURE_OBSERVATION_GUARD,
  MH_CAPTURE_WINDOW_WIDTH_OFFSET,
  MH_CAPTURE_WINDOW_HEIGHT_OFFSET,
  type MhCaptureWindowDetails,
  MhCaptureWindowError,
  mhEstimatedCapturePixelDensity,
  mhMaximumSingleCaptureDimensions,
  mhExportResolutionOptions,
  mhResolveExportDimensions,
  mhCaptureTileLayout,
  mhCaptureSplitLabel,
  mhPlanCaptureLayout,
  mhCaptureRuntimeScale,
  mhCaptureTileCssRect,
  mhCaptureAspectCompatible,
  mhCapturedContentRect,
  mhCapturedTileSourceRect,
  mhCapturedTileCopyRect,
  type MhCapturedTileCopyRect,
  mhCompositeCapturedTile,
  mhCapturePixelDensity,
  mhNativeCaptureLayout,
} from "./capture-layout.js";
export {
  MH_CAPTURE_REACQUIRE_DELAY_MS,
  MH_CAPTURE_FRAME_TIMEOUT_MS,
  mhCaptureTransportFps,
  mhCaptureDisplayMediaOptions,
  mhCaptureTrackConstraints,
  type MhCaptureForegroundGuard,
  mhCreateCaptureForegroundGuard,
  mhReleaseCaptureTrack,
  mhDisposeCaptureSession,
  mhBrowserCaptureViewport,
} from "./capture-session.js";
export { MH_CAPTURE_TILE_RETRY_LIMIT } from "./capture-frames.js";
export {
  type MhExportQuality,
  mhExportFramePlan,
  mhExportBitrate,
  mhFormatExportBitrate,
} from "./export-profile.js";
export {
  type MhExportSurfaceAdapter,
  type MhCaptureProbeReport,
  type MhExportForegroundState,
  type ExportMhDomVideoOptions,
} from "./export-types.js";

/** Increment the patch once for every user-testable shared exporter change. */
export const MH_BROWSER_EXPORT_VERSION = "1.0.18";

export async function exportMhDomVideo(options: ExportMhDomVideoOptions) {
  if (
    (!options.captureProbeOnly && !("VideoEncoder" in window)) ||
    !navigator.mediaDevices?.getDisplayMedia ||
    !(window as unknown as { RestrictionTarget?: unknown }).RestrictionTarget ||
    !(window as unknown as { MediaStreamTrackProcessor?: unknown })
      .MediaStreamTrackProcessor
  )
    throw new Error(t("当前浏览器不支持 MotionHarness 确定性逐帧导出"));

  const initialViewport = captureViewport(options.surface);
  const estimatedCaptureDensity = mhEstimatedCapturePixelDensity();
  const logicalWidth = options.logicalWidth ?? options.width;
  const logicalHeight = options.logicalHeight ?? options.height;
  let layout = mhPlanCaptureLayout(
    options.width,
    options.height,
    logicalWidth,
    logicalHeight,
    initialViewport.width,
    initialViewport.height,
    estimatedCaptureDensity,
  );
  let stream: MediaStream | null = null;
  let captureTrack: MediaStreamTrack | null = null;
  let reader: ReturnType<typeof createFrameReader> | null = null;
  let foreground: MhCaptureForegroundGuard | null = null;
  let captureSessionDisposed = false;
  const readMarkerToken = createCapturedMarkerTokenReader();
  let colorCalibration: ReturnType<typeof createCaptureColorCalibration> | undefined;
  try {
    await options.surface.fit(layout);
    colorCalibration = createCaptureColorCalibration(options.surface.element);
    if (await waitForCaptureReacquire())
      options.onStatus?.(t("浏览器已释放上一次捕获，正在重新建立画面流…"));
    options.onStatus?.(t("请选择当前标签页进行画面捕获…"));
    try {
      stream = await abortableCapture(
        (options.requestCapture ?? ((request) => navigator.mediaDevices.getDisplayMedia(request)))(
          mhCaptureDisplayMediaOptions(options.fps),
        ),
        options.signal,
      );
    } catch (error) {
      if ((error as Error).name === "AbortError") throw error;
      throw captureFailure(error, { focused: document.hasFocus(), visibility: document.visibilityState });
    }
    if (options.signal.aborted) throw abortError();

    const viewport = await stableCaptureViewport(options.surface, options.signal);
    options.onStatus?.(
      t("正在校验共享条出现后的捕获尺寸（{0}×{1}）…", [viewport.width, viewport.height]),
    );
    layout = mhPlanCaptureLayout(
      options.width,
      options.height,
      logicalWidth,
      logicalHeight,
      viewport.width,
      viewport.height,
      estimatedCaptureDensity,
    );
    await options.surface.fit(layout);
    const track = stream.getVideoTracks()[0];
    captureTrack = track ?? null;
    if (
      !track ||
      typeof (track as MediaStreamTrack & { restrictTo?: unknown }).restrictTo !==
        "function"
    )
      throw new Error(t("所选捕获源不支持元素捕获"));
    const restriction = await (
      window as unknown as {
        RestrictionTarget: { fromElement(element: HTMLElement): Promise<unknown> };
      }
    ).RestrictionTarget.fromElement(options.surface.element);
    await (
      track as MediaStreamTrack & { restrictTo(target: unknown): Promise<void> }
    ).restrictTo(restriction);
    try {
      await track.applyConstraints(mhCaptureTrackConstraints(options.fps));
    } catch {
      try {
        await track.applyConstraints(
          mhCaptureTrackConstraints(options.fps, false),
        );
      } catch (error) {
        throw new Error(
          t("无法锁定浏览器捕获帧率和鼠标策略：{0}", [(error as Error).message || t("未知错误")]),
        );
      }
    }
    track.contentHint = "detail";
    const settledViewport = await stableCaptureViewport(
      options.surface,
      options.signal,
    );
    layout = mhPlanCaptureLayout(
      options.width,
      options.height,
      logicalWidth,
      logicalHeight,
      settledViewport.width,
      settledViewport.height,
      estimatedCaptureDensity,
    );
    await options.surface.fit(layout);
    reader = createFrameReader(track, options.signal);
    foreground = mhCreateCaptureForegroundGuard(
      options.signal,
      options.onStatus,
      options.onForegroundState,
    );

    await foreground.wait();
    await options.surface.renderFrame(options.start);
    options.surface.pulseCapture();
    let nativeDensity = { x: 0, y: 0 };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const first = await captureTileWithRecovery(
        reader,
        options.surface,
        layout.tiles[0],
        layout,
        readMarkerToken,
        foreground,
        options.signal,
        options.onStatus,
      );
      const firstWidth = first.displayWidth || first.codedWidth;
      const firstHeight = first.displayHeight || first.codedHeight;
      if (attempt === 0) {
        const settings = track.getSettings() as MediaTrackSettings & {
          displaySurface?: string;
          resizeMode?: string;
        };
        const devicePixelRatio = finitePositive(window.devicePixelRatio, 1);
        const hidpiWidth = Math.round(layout.frameWidth * devicePixelRatio);
        const hidpiHeight = Math.round(layout.frameHeight * devicePixelRatio);
        const matches = (
          actualWidth: number,
          actualHeight: number,
          expectedWidth: number,
          expectedHeight: number,
        ) =>
          Math.abs(actualWidth - expectedWidth) <= 2 &&
          Math.abs(actualHeight - expectedHeight) <= 2;
        const source: MhCaptureProbeReport["source"] = matches(
          firstWidth,
          firstHeight,
          layout.frameWidth,
          layout.frameHeight,
        )
          ? "viewport"
          : matches(firstWidth, firstHeight, hidpiWidth, hidpiHeight)
            ? "hidpi"
            : "rescaled";
        options.onCaptureProbe?.({
          viewport: { width: layout.frameWidth, height: layout.frameHeight },
          frame: {
            displayWidth: firstWidth,
            displayHeight: firstHeight,
            codedWidth: first.codedWidth,
            codedHeight: first.codedHeight,
          },
          track: {
            width: settings.width,
            height: settings.height,
            frameRate: settings.frameRate,
            resizeMode: settings.resizeMode,
            displaySurface: settings.displaySurface,
          },
          devicePixelRatio,
          hidpiWidth,
          hidpiHeight,
          source,
        });
      }
      nativeDensity = mhCapturePixelDensity(firstWidth, firstHeight, layout);
      const nativeLayout = mhNativeCaptureLayout(
        layout,
        firstWidth,
        firstHeight,
      );
      first.close();
      if (nativeLayout === layout) break;
      layout = nativeLayout;
      await options.surface.fit(layout);
      await foreground.wait();
      await options.surface.renderFrame(options.start);
      options.surface.pulseCapture();
    }
    if (
      nativeDensity.x < MH_MIN_CAPTURE_DENSITY ||
      nativeDensity.y < MH_MIN_CAPTURE_DENSITY
    )
      throw new Error(
        t("浏览器捕获像素不足（{0}×{1}），无法保证原生分辨率", [nativeDensity.x.toFixed(2), nativeDensity.y.toFixed(2)]),
      );

    const canvas = document.createElement("canvas");
    canvas.width = options.width;
    canvas.height = options.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error(t("浏览器无法创建单帧输出画布"));
    context.imageSmoothingEnabled = false;
    const activeReader = reader;
    const activeForeground = foreground;
    if (!activeReader || !activeForeground)
      throw new Error(t("浏览器捕获流尚未就绪"));
    const compositeOutputFrame = async (time: number) => {
      if (options.signal.aborted) throw abortError();
      await activeForeground.wait();
      await options.surface.renderFrame(time);
      options.surface.pulseCapture();
      context.clearRect(0, 0, canvas.width, canvas.height);
      for (const tile of layout.tiles) {
        const frame = await captureTileWithRecovery(
          activeReader,
          options.surface,
          tile,
          layout,
          readMarkerToken,
          activeForeground,
          options.signal,
          options.onStatus,
        );
        const frameWidth = frame.displayWidth || frame.codedWidth;
        const frameHeight = frame.displayHeight || frame.codedHeight;
        const density = mhCapturePixelDensity(frameWidth, frameHeight, layout);
        if (
          density.x < MH_MIN_CAPTURE_DENSITY ||
          density.y < MH_MIN_CAPTURE_DENSITY
        ) {
          frame.close();
          throw new Error(t("浏览器捕获清晰度发生变化，已停止导出，请重试"));
        }
        const copyRect = mhCapturedTileCopyRect(
          frameWidth,
          frameHeight,
          layout,
          tile,
        );
        let colorFrame = frame;
        try {
          colorFrame = await colorCalibration!.frame(frame, layout);
          mhCompositeCapturedTile(context, colorFrame, copyRect);
        } finally {
          if (colorFrame !== frame) colorFrame.close();
          frame.close();
        }
      }
      if (!activeForeground.isPaused()) options.onForegroundState?.("active");
    };
    const releaseCapture = async () => {
      colorCalibration?.dispose();
      activeForeground.dispose();
      foreground = null;
      options.onForegroundState?.("active");
      await mhDisposeCaptureSession({
        reader,
        captureTrack,
        stream,
        surface: options.surface,
      });
      reader = null;
      captureTrack = null;
      stream = null;
      captureSessionDisposed = true;
    };

    if (options.captureProbeOnly) {
      options.onStatus?.(
        t("正在合成 {0}×{1} 单帧 PNG…", [options.width, options.height]),
      );
      await compositeOutputFrame(options.start);
      options.onProgress?.(1, 1, canvas);
      await releaseCapture();
      options.onStatus?.(
        t("正在写入 {0}×{1} PNG…", [options.width, options.height]),
      );
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (blob) =>
            blob
              ? resolve(blob)
              : reject(new Error(t("浏览器没有生成单帧 PNG"))),
          "image/png",
        ),
      );
    }

    options.onStatus?.(
      t("正在准备视频编码…"),
    );
    return await encodeCanvasVideo({
      canvas, fps: options.fps, quality: options.quality,
      start: options.start, length: options.length, signal: options.signal, audio: options.audio,
      renderFrame: compositeOutputFrame, releaseFrames: releaseCapture,
      onProgress: options.onProgress,
      onFinalizing: () => options.onStatus?.(t("正在完成 H.264 编码…")),
    });
  } finally {
    colorCalibration?.dispose();
    foreground?.dispose();
    if (!captureSessionDisposed)
      await mhDisposeCaptureSession({
        reader,
        captureTrack,
        stream,
        surface: options.surface,
      });
  }
}
