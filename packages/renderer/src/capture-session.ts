import { t } from "@motionharness/core/i18n";
import {
  MH_CAPTURE_WINDOW_WIDTH_OFFSET,
  MH_CAPTURE_WINDOW_HEIGHT_OFFSET,
} from "./capture-layout.js";
import type { MhExportForegroundState, MhExportSurfaceAdapter } from "./export-types.js";

export const MH_CAPTURE_REACQUIRE_DELAY_MS = 3_000;
export const MH_CAPTURE_FRAME_TIMEOUT_MS = 3_000;
let lastCaptureReleaseTime = 0;

export async function waitForCaptureReacquire() {
  const remaining =
    MH_CAPTURE_REACQUIRE_DELAY_MS - (Date.now() - lastCaptureReleaseTime);
  if (remaining <= 0) return false;
  await new Promise<void>((resolveDelay) =>
    globalThis.setTimeout(resolveDelay, remaining),
  );
  return true;
}

export function abortError() {
  return new DOMException("Export cancelled", "AbortError");
}

export function captureStalledError(message: string) {
  const error = new Error(message);
  error.name = "MhCaptureStalledError";
  return error;
}

export function mhCaptureTransportFps(outputFps: number) {
  return Math.max(60, Math.min(120, Math.round(outputFps) * 2));
}

export function mhCaptureDisplayMediaOptions(fps: number) {
  return {
    video: {
      displaySurface: "browser",
      frameRate: { ideal: mhCaptureTransportFps(fps) },
      cursor: "never",
    },
    audio: false,
    preferCurrentTab: true,
  } as DisplayMediaStreamOptions;
}

export function mhCaptureTrackConstraints(
  fps: number,
  resizeMode = true,
) {
  return {
    frameRate: { ideal: mhCaptureTransportFps(fps) },
    cursor: "never",
    ...(resizeMode ? { resizeMode: "none" } : {}),
  } as MediaTrackConstraints;
}

export type MhCaptureForegroundGuard = {
  isPaused(): boolean;
  wait(): Promise<boolean>;
  dispose(): void;
};

export function mhCreateCaptureForegroundGuard(
  signal: AbortSignal,
  onStatus?: (status: string) => void,
  onForegroundState?: (state: MhExportForegroundState) => void,
): MhCaptureForegroundGuard {
  let blurred = false;
  let paused = false;
  let disposed = false;
  type Waiter = {
    resolve(value: boolean): void;
    reject(error: Error): void;
    cleanup(): void;
  };
  const waiters = new Set<Waiter>();
  const isBackgrounded = () =>
    !disposed &&
    (blurred ||
      (typeof document !== "undefined" &&
        document.visibilityState === "hidden"));
  const update = () => {
    const nextPaused = isBackgrounded();
    if (nextPaused === paused) return;
    paused = nextPaused;
    if (paused) {
      onStatus?.(t("导出被暂停，请让窗口保持在前台"));
      onForegroundState?.("paused");
      return;
    }
    onStatus?.(t("已回到前台，正在恢复导出，请保持页面在前台。"));
    onForegroundState?.("resuming");
    for (const waiter of waiters) {
      waiters.delete(waiter);
      waiter.cleanup();
      waiter.resolve(true);
    }
  };
  const onBlur = () => {
    blurred = true;
    update();
  };
  const onFocus = () => {
    blurred = false;
    update();
  };
  const onVisibilityChange = () => update();
  if (typeof window !== "undefined") {
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
  }
  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", onVisibilityChange);

  return {
    isPaused: () => paused,
    wait() {
      if (signal.aborted) return Promise.reject(abortError());
      update();
      if (!paused) return Promise.resolve(false);
      return new Promise<boolean>((resolve, reject) => {
        let waiter: Waiter;
        const onAbort = () => {
          if (!waiters.delete(waiter)) return;
          waiter.cleanup();
          reject(abortError());
        };
        const cleanup = () => signal.removeEventListener("abort", onAbort);
        waiter = { resolve, reject, cleanup };
        waiters.add(waiter);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("focus", onFocus);
      }
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", onVisibilityChange);
      for (const waiter of waiters) {
        waiters.delete(waiter);
        waiter.cleanup();
        waiter.reject(abortError());
      }
    },
  };
}

export function abortableCapture(promise: Promise<MediaStream>, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<MediaStream>((resolve, reject) => {
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (aborted) value.getTracks().forEach((track) => track.stop());
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (!aborted) reject(error);
      },
    );
  });
}

export function createFrameReader(track: MediaStreamTrack, signal: AbortSignal) {
  const Processor = (
    window as unknown as {
      MediaStreamTrackProcessor: new (options: object) => {
        readable: ReadableStream<VideoFrame>;
      };
    }
  ).MediaStreamTrackProcessor;
  const reader = new Processor({ track, maxBufferSize: 1 }).readable.getReader();
  let serial = 0;
  let latest: VideoFrame | null = null;
  let stopped = false;
  let terminalError: Error | null = null;
  type Waiter = {
    after: number;
    resolve(frame: VideoFrame): void;
    reject(error: Error): void;
    cleanup(): void;
  };
  const waiters = new Set<Waiter>();
  const rejectWaiters = (error: Error) => {
    for (const waiter of waiters) {
      waiters.delete(waiter);
      waiter.cleanup();
      waiter.reject(error);
    }
  };
  const end = (error: Error) => {
    if (stopped || terminalError) return;
    terminalError = error;
    rejectWaiters(error);
  };
  const onTrackEnded = () => end(new Error(t("浏览器捕获流已结束")));
  track.addEventListener("ended", onTrackEnded, { once: true });
  const pump = (async () => {
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) throw new Error(t("浏览器捕获流已结束"));
        latest?.close();
        latest = value;
        serial += 1;
        for (const waiter of waiters) {
          if (serial <= waiter.after) continue;
          waiters.delete(waiter);
          waiter.cleanup();
          waiter.resolve(value.clone());
        }
      }
    } catch (error) {
      if (!stopped) end(error as Error);
    }
  })();
  return {
    serial: () => serial,
    next(after: number) {
      if (signal.aborted) return Promise.reject(abortError());
      if (terminalError) return Promise.reject(terminalError);
      if (track.readyState === "ended") {
        const error = new Error(t("浏览器捕获流已结束"));
        end(error);
        return Promise.reject(error);
      }
      if (latest && serial > after) return Promise.resolve(latest.clone());
      return new Promise<VideoFrame>((resolve, reject) => {
        let waiter: Waiter;
        const onAbort = () => {
          if (!waiters.delete(waiter)) return;
          waiter.cleanup();
          reject(abortError());
        };
        const timer = window.setTimeout(() => {
          if (!waiters.delete(waiter)) return;
          waiter.cleanup();
          reject(captureStalledError(t("浏览器捕获暂时没有产生新画面")));
        }, MH_CAPTURE_FRAME_TIMEOUT_MS);
        const cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
        };
        waiter = { after, resolve, reject, cleanup };
        waiters.add(waiter);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    async dispose() {
      stopped = true;
      track.removeEventListener("ended", onTrackEnded);
      rejectWaiters(abortError());
      latest?.close();
      await reader.cancel().catch(() => {});
      await pump.catch(() => {});
    },
  };
}

export async function mhReleaseCaptureTrack(track: MediaStreamTrack | null) {
  if (!track) return;
  const restricted = track as MediaStreamTrack & {
    restrictTo?(target: null): Promise<void>;
  };
  if (track.readyState === "live" && typeof restricted.restrictTo === "function")
    await restricted.restrictTo(null).catch(() => {});
  track.stop();
}

export async function mhDisposeCaptureSession({
  reader,
  captureTrack,
  stream,
  surface,
}: {
  reader: { dispose(): Promise<void> } | null;
  captureTrack: MediaStreamTrack | null;
  stream: MediaStream | null;
  surface: Pick<MhExportSurfaceAdapter, "dispose">;
}) {
  // A live MediaStreamTrackProcessor does not reliably settle reader.cancel()
  // in Chromium. Remove the Element Capture restriction and stop its track
  // first, which closes the processor stream; then release the readable lock.
  await mhReleaseCaptureTrack(captureTrack);
  await reader?.dispose().catch(() => {});
  stream
    ?.getTracks()
    .filter((track) => track !== captureTrack)
    .forEach((track) => track.stop());
  await surface.dispose?.();
  lastCaptureReleaseTime = Date.now();
}

export function mhBrowserCaptureViewport() {
  const positive = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  const widths = [
    typeof innerWidth === "number" ? innerWidth : undefined,
    typeof document !== "undefined"
      ? document.documentElement.clientWidth
      : undefined,
    typeof window !== "undefined" ? window.visualViewport?.width : undefined,
  ].filter(positive);
  const heights = [
    typeof innerHeight === "number" ? innerHeight : undefined,
    typeof document !== "undefined"
      ? document.documentElement.clientHeight
      : undefined,
    typeof window !== "undefined" ? window.visualViewport?.height : undefined,
  ].filter(positive);
  return {
    width: Math.max(
      1,
      Math.floor(Math.min(...(widths.length ? widths : [1024]))) -
        MH_CAPTURE_WINDOW_WIDTH_OFFSET,
    ),
    height: Math.max(
      1,
      Math.floor(Math.min(...(heights.length ? heights : [768]))) -
        MH_CAPTURE_WINDOW_HEIGHT_OFFSET,
    ),
  };
}

export function captureViewport(surface: MhExportSurfaceAdapter) {
  return surface.captureViewport?.() ?? mhBrowserCaptureViewport();
}

function viewportDelay(signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, 50);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function stableCaptureViewport(
  surface: MhExportSurfaceAdapter,
  signal: AbortSignal,
) {
  let current = captureViewport(surface);
  let stableSamples = 0;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await viewportDelay(signal);
    const next = captureViewport(surface);
    if (next.width === current.width && next.height === current.height)
      stableSamples += 1;
    else stableSamples = 0;
    current = next;
    if (stableSamples >= 4) break;
  }
  return current;
}
