import { t } from "@motionharness/core/i18n";
import {
  MH_CAPTURE_SYNC_TOKEN_BITS,
  MH_CAPTURE_SYNC_MARKER_SIZE,
  type MhCaptureLayout,
  type MhCaptureTile,
} from "./capture-layout.js";
import {
  abortError,
  captureStalledError,
  type createFrameReader,
  type MhCaptureForegroundGuard,
} from "./capture-session.js";
import type { MhExportSurfaceAdapter } from "./export-types.js";

export const MH_CAPTURE_TILE_RETRY_LIMIT = 5;

export function createCapturedMarkerTokenReader() {
  const canvas = document.createElement("canvas");
  canvas.width = MH_CAPTURE_SYNC_TOKEN_BITS;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return (frame: VideoFrame, layout: MhCaptureLayout) => {
    if (!context) return null;
    const width = frame.displayWidth || frame.codedWidth;
    const height = frame.displayHeight || frame.codedHeight;
    const markerHeight = Math.max(
      1,
      (MH_CAPTURE_SYNC_MARKER_SIZE * height) / layout.frameHeight,
    );
    context.clearRect(0, 0, MH_CAPTURE_SYNC_TOKEN_BITS, 1);
    const segment = width / MH_CAPTURE_SYNC_TOKEN_BITS;
    for (let bit = 0; bit < MH_CAPTURE_SYNC_TOKEN_BITS; bit += 1) {
      const left = segment * (bit + 0.25);
      context.drawImage(
        frame,
        left,
        markerHeight * 0.25,
        Math.max(1, segment * 0.5),
        Math.max(1, markerHeight * 0.5),
        bit,
        0,
        1,
        1,
      );
    }
    const pixels = context.getImageData(
      0,
      0,
      MH_CAPTURE_SYNC_TOKEN_BITS,
      1,
    ).data;
    let token = 0;
    for (let bit = 0; bit < MH_CAPTURE_SYNC_TOKEN_BITS; bit += 1) {
      const offset = bit * 4;
      const luminance =
        pixels[offset] * 0.2126 +
        pixels[offset + 1] * 0.7152 +
        pixels[offset + 2] * 0.0722;
      if (luminance > 128) token += 2 ** bit;
    }
    return token;
  };
}

async function nextMarkedFrame(
  reader: ReturnType<typeof createFrameReader>,
  after: number,
  token: number,
  layout: MhCaptureLayout,
  readMarkerToken: ReturnType<typeof createCapturedMarkerTokenReader>,
  pulseCapture: () => void,
) {
  let barrier = after;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    let settled = false;
    let pulseTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    const pulseWhilePending = () => {
      if (settled) return;
      pulseCapture();
      pulseTimer = globalThis.setTimeout(pulseWhilePending, 8);
    };
    // The state-changing operation already emitted one pulse. Only add more
    // if Chrome has not returned a frame, and stop the moment it does.
    pulseTimer = globalThis.setTimeout(pulseWhilePending, 8);
    let frame: VideoFrame;
    try {
      frame = await reader.next(barrier);
    } finally {
      settled = true;
      if (pulseTimer !== undefined) globalThis.clearTimeout(pulseTimer);
    }
    barrier = reader.serial();
    if (readMarkerToken(frame, layout) === token) return frame;
    frame.close();
  }
  throw captureStalledError(t("浏览器捕获暂时没有返回当前画面"));
}

export async function captureTileWithRecovery(
  reader: ReturnType<typeof createFrameReader>,
  surface: MhExportSurfaceAdapter,
  tile: MhCaptureTile,
  layout: MhCaptureLayout,
  readMarkerToken: ReturnType<typeof createCapturedMarkerTokenReader>,
  foreground: MhCaptureForegroundGuard,
  signal: AbortSignal,
  onStatus?: (status: string) => void,
) {
  let attempt = 1;
  while (attempt <= MH_CAPTURE_TILE_RETRY_LIMIT) {
    if (signal.aborted) throw abortError();
    await foreground.wait();
    try {
      const precommitBarrier = reader.serial();
      const precommitToken = await surface.renderTile(tile);
      surface.pulseCapture();
      const precommitFrame = await nextMarkedFrame(
        reader,
        precommitBarrier,
        precommitToken,
        layout,
        readMarkerToken,
        () => surface.pulseCapture(),
      );
      precommitFrame.close();

      // The small marker can reach Element Capture before the large scene
      // layer has rasterized its new time/scroll position. Requiring one
      // distinct pre-commit frame gives that compositor transaction an
      // explicit capture-stream barrier without waiting for duplicate frames.
      const finalBarrier = reader.serial();
      const finalToken = await surface.commitTile(tile);
      surface.pulseCapture();
      return await nextMarkedFrame(
        reader,
        finalBarrier,
        finalToken,
        layout,
        readMarkerToken,
        () => surface.pulseCapture(),
      );
    } catch (error) {
      if (
        (error as Error).name === "MhCaptureStalledError" &&
        foreground.isPaused()
      ) {
        await foreground.wait();
        continue;
      }
      if (
        (error as Error).name !== "MhCaptureStalledError" ||
        attempt >= MH_CAPTURE_TILE_RETRY_LIMIT
      )
        throw error;
      onStatus?.(
        t("浏览器捕获短暂停顿，正在自动恢复（{0}/{1}）…", [attempt, MH_CAPTURE_TILE_RETRY_LIMIT - 1]),
      );
      await new Promise<void>((resolveDelay) =>
        globalThis.setTimeout(resolveDelay, 250),
      );
      attempt += 1;
    }
  }
  throw captureStalledError(t("浏览器捕获暂时无法恢复"));
}
