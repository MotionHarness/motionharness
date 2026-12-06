import { describe, expect, it, vi } from "vitest";
import {
  MH_CAPTURE_FRAME_TIMEOUT_MS,
  MH_CAPTURE_TILE_RETRY_LIMIT,
  mhCaptureAspectCompatible,
  mhCaptureDisplayMediaOptions,
  mhCapturedContentRect,
  mhCapturedTileCopyRect,
  mhCapturedTileSourceRect,
  mhCapturePixelDensity,
  mhCaptureSplitLabel,
  mhCaptureTileLayout,
  mhCaptureTrackConstraints,
  mhCaptureTransportFps,
  mhCompositeCapturedTile,
  mhDisposeCaptureSession,
  mhExportBitrate,
  mhExportFramePlan,
  mhExportResolutionOptions,
  mhFormatExportBitrate,
  mhMaximumSingleCaptureDimensions,
  mhNativeCaptureLayout,
  mhPlanCaptureLayout,
  mhReleaseCaptureTrack,
  mhResolveExportDimensions,
} from "../src/dom-video-export";

function coveredArea(layout: ReturnType<typeof mhCaptureTileLayout>) {
  return layout.tiles.reduce((area, tile) => area + tile.width * tile.height, 0);
}

describe("deterministic DOM video export planning", () => {

  it("keeps transient frame stalls recoverable and excludes the system cursor", () => {
    expect(MH_CAPTURE_FRAME_TIMEOUT_MS).toBe(3_000);
    expect(MH_CAPTURE_TILE_RETRY_LIMIT).toBe(5);
    expect(mhCaptureDisplayMediaOptions(60)).toMatchObject({
      video: {
        displaySurface: "browser",
        frameRate: { ideal: 120 },
        cursor: "never",
      },
      audio: false,
      preferCurrentTab: true,
    });
    expect(mhCaptureTrackConstraints(60)).toEqual({
      frameRate: { ideal: 120 },
      cursor: "never",
      resizeMode: "none",
    });
    expect(mhCaptureTrackConstraints(30, false)).toEqual({
      frameRate: { ideal: 60 },
      cursor: "never",
    });
    expect(mhCaptureTransportFps(24)).toBe(60);
    expect(mhCaptureTransportFps(30)).toBe(60);
    expect(mhCaptureTransportFps(60)).toBe(120);
  });

  it.each([
    [1920, 1080, 1920 * 1080],
    [1080, 1920, 1080 * 1920],
    [3840, 2160, 3840 * 2160],
    [2160, 3840, 2160 * 3840],
  ])("covers every native output pixel for %sx%s", (width, height, area) => {
    const layout = mhCaptureTileLayout(width, height, 1024, 768);
    expect(layout.frameWidth).toBeLessThanOrEqual(1024);
    expect(layout.frameHeight).toBeLessThanOrEqual(768);
    expect(layout).toMatchObject({ targetWidth: width, targetHeight: height });
    expect(coveredArea(layout)).toBe(area);
    expect(layout.observationGuard).toBeGreaterThan(0);
    expect(layout.frameWidth).toBe(
      layout.contentWidth + layout.observationGuard * 2 + 2,
    );
    expect(layout.frameHeight).toBe(
      layout.contentHeight + layout.observationGuard * 2,
    );
    expect(layout.tiles[0]).toEqual({ x: 0, y: 0, width: layout.contentWidth, height: layout.contentHeight });
    expect(layout.tiles.every((tile) => tile.width > 0 && tile.height > 0)).toBe(true);
  });

  it("reserves only the unified observation guard around each largest block", () => {
    const layout = mhCaptureTileLayout(2160, 3840, 1024, 768);
    expect(layout).toMatchObject({ observationGuard: 12, contentWidth: 998, contentHeight: 744, frameWidth: 1024, frameHeight: 768 });
    expect(mhCapturedContentRect(1024, 768, layout)).toEqual({ x: 13, y: 12, width: 998, height: 744 });
  });

  it("recommends the largest current-window size that needs no tiles", () => {
    expect(
      mhMaximumSingleCaptureDimensions(540, 960, 1412, 1268),
    ).toEqual({ width: 700, height: 1244 });
    const options = mhExportResolutionOptions(540, 960, {
      availableWidth: 1412,
      availableHeight: 1268,
    });
    expect(options[0]).toMatchObject({
      value: "700x1244",
      width: 700,
      height: 1244,
      recommended: true,
    });
    expect(options[0].label).toContain("当前窗口无需分块");
    expect(mhResolveExportDimensions(540, 960, "700x1244")).toEqual({
      width: 700,
      height: 1244,
      resolution: "700x1244",
    });
    expect(
      mhPlanCaptureLayout(700, 1244, 540, 960, 1412, 1268),
    ).toMatchObject({ tiles: [expect.any(Object)], splitDirection: "none" });
  });

  it("does not invent a recommendation when the browser cannot hold a safe core", () => {
    expect(
      mhMaximumSingleCaptureDimensions(540, 960, 300, 300),
    ).toBeNull();
    expect(
      mhExportResolutionOptions(540, 960, {
        availableWidth: 300,
        availableHeight: 300,
      }).some((option) => option.recommended),
    ).toBe(false);
    expect(
      mhMaximumSingleCaptureDimensions(1_000_000_000, 1_000_000_000, 3, 1),
    ).toBeNull();
    const extremeRatio = mhMaximumSingleCaptureDimensions(
      2842,
      124,
      563,
      344,
    );
    expect(extremeRatio).not.toBeNull();
    expect(
      Math.abs(
        (extremeRatio!.width / extremeRatio!.height) / (2842 / 124) - 1,
      ),
    ).toBeLessThanOrEqual(0.006);
  });

  it("keeps a portrait short edge intact and splits it into top/bottom strips", () => {
    const portrait = mhPlanCaptureLayout(
      720,
      1280,
      540,
      960,
      1412,
      1268,
    );
    expect(portrait).toMatchObject({
      columns: 1,
      rows: 2,
      splitDirection: "horizontal",
    });
    expect(portrait.tiles).toHaveLength(2);
    expect(mhCaptureSplitLabel(portrait)).toBe("上下 2 块");
    expect(mhCaptureSplitLabel({ columns: 1, rows: 2, splitDirection: "horizontal" })).toBe("上下 2 块");

    const landscape = mhPlanCaptureLayout(
      1280,
      720,
      960,
      540,
      900,
      1268,
    );
    expect(landscape).toMatchObject({
      columns: 2,
      rows: 1,
      splitDirection: "vertical",
    });
    expect(mhCaptureSplitLabel(landscape)).toBe("左右 2 块");
    expect(mhCaptureSplitLabel({ columns: 2, rows: 1, splitDirection: "vertical" })).toBe("左右 2 块");

  });

  it("retile captures that provide fewer physical pixels instead of enlarging them", () => {
    const layout = mhCaptureTileLayout(1080, 1920, 1024, 768);
    expect(mhCapturePixelDensity(512, 384, layout)).toEqual({ x: .5, y: .5 });
    expect(mhNativeCaptureLayout(layout, 512, 384)).toMatchObject({
      contentWidth: 499,
      contentHeight: 372,
    });
    const native = mhNativeCaptureLayout(layout, 900, 675);
    expect(native.contentWidth).toBe(877);
    expect(native.contentHeight).toBe(653);
    expect(native.tiles.length).toBeGreaterThanOrEqual(layout.tiles.length);
    expect(mhCapturePixelDensity(900, 675, native)).toEqual({ x: 1, y: 1 });
  });

  it("aligns every source core and partial last row/column to integer pixels", () => {
    const layout = mhPlanCaptureLayout(1080, 1920, 540, 960, 1412, 1320);
    const first = mhCapturedTileSourceRect(2824, 2640, layout, layout.tiles[0]);
    const last = mhCapturedTileSourceRect(2824, 2640, layout, layout.tiles.at(-1)!);
    expect(first).toEqual({ x: 26, y: 24, width: 2160, height: 2592 });
    expect(last).toEqual({ x: 26, y: 24, width: 2160, height: 1248 });
    expect(Object.values(first).every(Number.isInteger)).toBe(true);
    expect(Object.values(last).every(Number.isInteger)).toBe(true);
    expect(layout.tiles.at(-1)).toEqual({ x: 0, y: 1296, width: 1080, height: 624 });
  });

  it("maps a slightly taller capture frame without center-cropping later tiles", () => {
    const layout = mhPlanCaptureLayout(1080, 1920, 540, 960, 1412, 1268);
    expect(layout).toMatchObject({
      contentWidth: 1080,
      contentHeight: 1244,
      frameWidth: 1412,
      frameHeight: 1268,
    });
    const rect = mhCapturedContentRect(1412, 1298, layout);
    expect(rect.x).toBe(13);
    expect(rect.y).toBeCloseTo((12 * 1298) / 1268, 8);
    expect(rect.height).toBeCloseTo((1244 * 1298) / 1268, 8);
    expect(mhCapturedTileSourceRect(1412, 1298, layout, layout.tiles[1]).y).toBe(12);
  });

  it("draws each captured rectangle directly into the final canvas", () => {
    const outputDraw = vi.fn();
    const outputContext = {
      save: vi.fn(),
      restore: vi.fn(),
      drawImage: outputDraw,
      globalCompositeOperation: "copy",
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "low",
    } as unknown as CanvasRenderingContext2D;
    const copyRect = {
      source: { x: 10, y: 11, width: 60, height: 50 },
      destination: { x: 100, y: 200, width: 60, height: 50 },
    };
    const frame = {} as CanvasImageSource;

    mhCompositeCapturedTile(outputContext, frame, copyRect);

    expect(outputContext.save).toHaveBeenCalledOnce();
    expect(outputContext.restore).toHaveBeenCalledOnce();
    expect(outputContext.globalCompositeOperation).toBe("source-over");
    expect(outputContext.imageSmoothingEnabled).toBe(false);
    expect(outputDraw).toHaveBeenCalledWith(
      frame,
      10,
      11,
      60,
      50,
      100,
      200,
      60,
      50,
    );
  });

  it("keeps every direct copy inside capture and output bounds across frame densities", () => {
    const layouts = [
      mhPlanCaptureLayout(720, 1280, 540, 960, 1412, 1268),
      mhPlanCaptureLayout(1080, 1920, 540, 960, 1412, 1268),
      mhPlanCaptureLayout(1440, 2560, 540, 960, 1594, 1496),
    ];
    for (const layout of layouts) {
      const sourceSizes = [
        [layout.frameWidth, layout.frameHeight],
        [layout.frameWidth * 2, layout.frameHeight * 2],
        [layout.frameWidth, layout.frameHeight + 30],
      ] as const;
      for (const [sourceWidth, sourceHeight] of sourceSizes) {
        for (const tile of layout.tiles) {
          const copy = mhCapturedTileCopyRect(
            sourceWidth,
            sourceHeight,
            layout,
            tile,
          );
          expect(copy.source.x).toBeGreaterThanOrEqual(0);
          expect(copy.source.y).toBeGreaterThanOrEqual(0);
          expect(copy.source.x + copy.source.width).toBeLessThanOrEqual(
            sourceWidth,
          );
          expect(copy.source.y + copy.source.height).toBeLessThanOrEqual(
            sourceHeight,
          );
          expect(copy.destination.x).toBeGreaterThanOrEqual(0);
          expect(copy.destination.y).toBeGreaterThanOrEqual(0);
          expect(
            copy.destination.x + copy.destination.width,
          ).toBeLessThanOrEqual(layout.targetWidth);
          expect(
            copy.destination.y + copy.destination.height,
          ).toBeLessThanOrEqual(layout.targetHeight);
        }
      }
    }
  });

  it("releases an element-capture restriction before stopping its track", async () => {
    const order: string[] = [];
    for (const session of [1, 2]) {
      const track = {
        readyState: "live",
        restrictTo: vi.fn(async (target: null) => {
          expect(target).toBeNull();
          order.push(`unrestrict-${session}`);
        }),
        stop: vi.fn(() => order.push(`stop-${session}`)),
      } as unknown as MediaStreamTrack;
      await mhReleaseCaptureTrack(track);
    }
    expect(order).toEqual([
      "unrestrict-1",
      "stop-1",
      "unrestrict-2",
      "stop-2",
    ]);
  });

  it("fully disposes two consecutive capture sessions in a reusable order", async () => {
    const order: string[] = [];
    for (const session of [1, 2]) {
      const captureTrack = {
        readyState: "live",
        restrictTo: vi.fn(async () => order.push(`unrestrict-${session}`)),
        stop: vi.fn(() => order.push(`capture-stop-${session}`)),
      } as unknown as MediaStreamTrack;
      const auxiliaryTrack = {
        stop: vi.fn(() => order.push(`aux-stop-${session}`)),
      } as unknown as MediaStreamTrack;
      await mhDisposeCaptureSession({
        reader: {
          dispose: vi.fn(async () => {
            order.push(`reader-${session}`);
          }),
        },
        captureTrack,
        stream: {
          getTracks: () => [captureTrack, auxiliaryTrack],
        } as unknown as MediaStream,
        surface: {
          dispose: vi.fn(async () => {
            order.push(`surface-${session}`);
          }),
        },
      });
    }
    expect(order).toEqual([
      "unrestrict-1",
      "capture-stop-1",
      "reader-1",
      "aux-stop-1",
      "surface-1",
      "unrestrict-2",
      "capture-stop-2",
      "reader-2",
      "aux-stop-2",
      "surface-2",
    ]);
  });

  it("uses exact virtual frame timestamps and bounded H.264 bitrate", () => {
    expect(mhExportFramePlan(2, 30)).toEqual({ frameDuration: 1 / 30, total: 60, duration: 2 });
    expect(mhExportFramePlan(1 / 30, 30).total).toBe(1);
    expect(mhExportFramePlan(3, 0.5)).toEqual({ frameDuration: 2, total: 2, duration: 4 });
    expect(mhExportBitrate(1920, 1080, 30, "high")).toBe(12_441_600);
    expect(mhExportBitrate(3840, 2160, 60, "master")).toBe(60_000_000);
    expect(mhFormatExportBitrate(12_441_600)).toBe("12.4 Mbps");
  });

  it("shares resolution and capture-ratio planning with product adapters", () => {
    expect(
      mhExportResolutionOptions(1080, 1920).map(
        ({ width, height }) => `${width}x${height}`,
      ),
    ).toEqual(["720x1280", "1080x1920", "1440x2560", "2160x3840"]);
    expect(mhResolveExportDimensions(1080, 1920, "720x1280")).toEqual({
      width: 720,
      height: 1280,
      resolution: "720x1280",
    });
    expect(mhCaptureAspectCompatible(914, 1594, 452, 800)).toBe(true);
  });
});
