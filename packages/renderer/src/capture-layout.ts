import { t } from "@motionharness/core/i18n";
export type MhCaptureTile = {
  /** Destination rectangle in the final output. */
  x: number;
  y: number;
  width: number;
  height: number;
};
export type MhCaptureSplitDirection = "none" | "horizontal" | "vertical" | "grid";
export type MhCapturePixelDensity = { x: number; y: number };
export type MhCaptureLayout = {
  targetWidth: number;
  targetHeight: number;
  /** Complete target canvas expressed in browser CSS pixels. */
  cssTargetWidth: number;
  cssTargetHeight: number;
  /** Technical margin reserved outside the observation content. */
  observationGuard: number;
  /** Maximum output-pixel block captured in one observation. */
  contentWidth: number;
  contentHeight: number;
  /** The same block expressed in browser CSS pixels. */
  cssContentWidth: number;
  cssContentHeight: number;
  /** Captured physical pixels supplied for each browser CSS pixel. */
  captureDensityX: number;
  captureDensityY: number;
  /** Capture target size in browser CSS pixels. */
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
  /** Horizontal means a portrait frame is cut into top/bottom strips. */
  splitDirection: MhCaptureSplitDirection;
  tiles: MhCaptureTile[];
};
export type MhExportResolutionOption = {
  value: string;
  width: number;
  height: number;
  label: string;
  source: boolean;
  /** Present and true only for the current-window no-tile recommendation. */
  recommended?: boolean;
};
export type MhExportResolutionContext = {
  availableWidth: number;
  availableHeight: number;
  pixelDensityX?: number;
  pixelDensityY?: number;
};

export const MH_MIN_CAPTURE_CORE = 320;
export const MH_MAX_CAPTURE_TILES = 24;
export const MH_MIN_CAPTURE_DENSITY = 0.985;
export const MH_MAX_RECOMMENDED_ASPECT_DRIFT = 0.006;
export const MH_CAPTURE_SYNC_RAILS = 2;
export const MH_CAPTURE_SYNC_MARKER_SIZE = 12;
export const MH_CAPTURE_SYNC_TOKEN_BITS = 24;
/** Fixed capture-pixel margin that keeps sync markers outside copied content. */
export const MH_CAPTURE_OBSERVATION_GUARD = MH_CAPTURE_SYNC_MARKER_SIZE;
export const MH_CAPTURE_WINDOW_WIDTH_OFFSET = 6;
export const MH_CAPTURE_WINDOW_HEIGHT_OFFSET = 4;
export type MhCaptureWindowDetails = {
  currentCaptureWidth: number;
  currentCaptureHeight: number;
  recommendedWindowWidth: number;
  recommendedWindowHeight: number;
  expectedTiles: number;
  requiredGuard: number;
  coreWidth: number;
  coreHeight: number;
  physicalCoreWidth: number;
  physicalCoreHeight: number;
  captureDensityX: number;
  captureDensityY: number;
};

export class MhCaptureWindowError extends Error {
  readonly details: MhCaptureWindowDetails;

  constructor(details: MhCaptureWindowDetails) {
    super(
      [
        t("当前浏览器窗口过小，无法保留统一画布观察窗的技术边缘。请放大窗口后重新导出。"),
        t("当前可捕获尺寸：{0} × {1}px", [details.currentCaptureWidth, details.currentCaptureHeight]),
        t("最低推荐窗口尺寸：{0} × {1}px", [details.recommendedWindowWidth, details.recommendedWindowHeight]),
        t("当前预计分块数量：{0} 块/帧", [details.expectedTiles]),
        t("所需观察边缘：{0}px（每侧）", [details.requiredGuard]),
      ].join("\n"),
    );
    this.name = "MhCaptureWindowError";
    this.details = details;
  }
}

export function finitePositive(value: number, fallback: number) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function normalizedCaptureDensity(
  density?: Partial<MhCapturePixelDensity>,
): MhCapturePixelDensity {
  const x = finitePositive(density?.x ?? 1, 1);
  return { x, y: finitePositive(density?.y ?? x, x) };
}

export function mhEstimatedCapturePixelDensity(): MhCapturePixelDensity {
  const density =
    typeof window === "undefined"
      ? 1
      : finitePositive(window.devicePixelRatio, 1);
  return { x: density, y: density };
}

function recommendedCaptureWindow(
  targetWidth: number,
  targetHeight: number,
  observationGuard: number,
  captureDensity: MhCapturePixelDensity,
) {
  let best: { width: number; height: number; score: number } | null = null;
  for (let columns = 1; columns <= MH_MAX_CAPTURE_TILES; columns += 1) {
    for (let rows = 1; rows <= MH_MAX_CAPTURE_TILES; rows += 1) {
      if (columns * rows > MH_MAX_CAPTURE_TILES) continue;
      const coreWidth = Math.max(
        MH_MIN_CAPTURE_CORE,
        Math.ceil(targetWidth / columns / captureDensity.x),
      );
      const coreHeight = Math.max(
        MH_MIN_CAPTURE_CORE,
        Math.ceil(targetHeight / rows / captureDensity.y),
      );
      const width = coreWidth + observationGuard * 2 + MH_CAPTURE_SYNC_RAILS;
      const height = coreHeight + observationGuard * 2;
      const score = width * height * 10_000 + width + height;
      if (!best || score < best.score) best = { width, height, score };
    }
  }
  return best!;
}

function captureWindowDetails(
  targetWidth: number,
  targetHeight: number,
  availableWidth: number,
  availableHeight: number,
  observationGuard: number,
  captureDensity: MhCapturePixelDensity,
): MhCaptureWindowDetails {
  const currentCaptureWidth = Math.max(0, Math.floor(availableWidth));
  const currentCaptureHeight = Math.max(0, Math.floor(availableHeight));
  const coreWidth =
    currentCaptureWidth - MH_CAPTURE_SYNC_RAILS - observationGuard * 2;
  const coreHeight = currentCaptureHeight - observationGuard * 2;
  const physicalCoreWidth = Math.max(
    0,
    Math.floor(coreWidth * captureDensity.x),
  );
  const physicalCoreHeight = Math.max(
    0,
    Math.floor(coreHeight * captureDensity.y),
  );
  const expectedTiles =
    Math.ceil(targetWidth / Math.max(1, physicalCoreWidth)) *
    Math.ceil(targetHeight / Math.max(1, physicalCoreHeight));
  const recommended = recommendedCaptureWindow(
    targetWidth,
    targetHeight,
    observationGuard,
    captureDensity,
  );
  return {
    currentCaptureWidth,
    currentCaptureHeight,
    recommendedWindowWidth:
      recommended.width + MH_CAPTURE_WINDOW_WIDTH_OFFSET,
    recommendedWindowHeight:
      recommended.height + MH_CAPTURE_WINDOW_HEIGHT_OFFSET,
    expectedTiles,
    requiredGuard: observationGuard,
    coreWidth,
    coreHeight,
    physicalCoreWidth,
    physicalCoreHeight,
    captureDensityX: captureDensity.x,
    captureDensityY: captureDensity.y,
  };
}

const evenDimension = (value: number) =>
  Math.max(2, Math.round(Math.max(1, value) / 2) * 2);

const evenFloorDimension = (value: number) =>
  Math.max(2, Math.floor(Math.max(2, value) / 2) * 2);

const evenCeilDimension = (value: number) =>
  Math.max(2, Math.ceil(Math.max(2, value) / 2) * 2);

export function mhMaximumSingleCaptureDimensions(
  logicalWidth: number,
  logicalHeight: number,
  availableWidth: number,
  availableHeight: number,
  density?: Partial<MhCapturePixelDensity>,
) {
  if (
    ![
      logicalWidth,
      logicalHeight,
      availableWidth,
      availableHeight,
    ].every(Number.isFinite) ||
    logicalWidth <= 0 ||
    logicalHeight <= 0 ||
    availableWidth <= MH_CAPTURE_SYNC_RAILS ||
    availableHeight <= 0
  )
    return null;
  const observationGuard = MH_CAPTURE_OBSERVATION_GUARD;
  const captureDensity = normalizedCaptureDensity(density);
  const cssCoreWidth =
    availableWidth - MH_CAPTURE_SYNC_RAILS - observationGuard * 2;
  const cssCoreHeight = availableHeight - observationGuard * 2;
  if (cssCoreWidth <= 0 || cssCoreHeight <= 0) return null;
  const coreWidth = Math.floor(cssCoreWidth * captureDensity.x);
  const coreHeight = Math.floor(cssCoreHeight * captureDensity.y);
  let scale = Math.min(
    coreWidth / logicalWidth,
    coreHeight / logicalHeight,
  );
  const maximumAttempts = Math.max(
    256,
    Math.ceil(
      (evenFloorDimension(logicalWidth * scale) +
        evenFloorDimension(logicalHeight * scale)) /
        2,
    ) + 4,
  );
  for (
    let attempt = 0;
    attempt < maximumAttempts && scale > 0;
    attempt += 1
  ) {
    const rawWidth = logicalWidth * scale;
    const rawHeight = logicalHeight * scale;
    const floorWidth = evenFloorDimension(rawWidth);
    const floorHeight = evenFloorDimension(rawHeight);
    const candidates = [
      { width: floorWidth, height: floorHeight },
      { width: evenCeilDimension(rawWidth), height: floorHeight },
      { width: floorWidth, height: evenCeilDimension(rawHeight) },
      {
        width: evenCeilDimension(rawWidth),
        height: evenCeilDimension(rawHeight),
      },
    ]
      .filter(
        (candidate, index, all) =>
          all.findIndex(
            (entry) =>
              entry.width === candidate.width && entry.height === candidate.height,
          ) === index &&
          Math.min(
            Math.abs(
              candidate.width -
                (candidate.height * logicalWidth) / logicalHeight,
            ),
            Math.abs(
              candidate.height -
                (candidate.width * logicalHeight) / logicalWidth,
            ),
          ) <= 1 + 1e-9 &&
          Math.abs(
            candidate.width /
              candidate.height /
              (logicalWidth / logicalHeight) -
              1,
          ) <= MH_MAX_RECOMMENDED_ASPECT_DRIFT,
      )
      .sort((a, b) => {
        const area = b.width * b.height - a.width * a.height;
        if (area) return area;
        const aspect = logicalWidth / logicalHeight;
        return (
          Math.abs(a.width / a.height / aspect - 1) -
          Math.abs(b.width / b.height / aspect - 1)
        );
      });
    for (const candidate of candidates) {
      try {
        const layout = mhPlanCaptureLayout(
          candidate.width,
          candidate.height,
          logicalWidth,
          logicalHeight,
          availableWidth,
          availableHeight,
          captureDensity,
        );
        if (layout.tiles.length === 1) return candidate;
      } catch {
        // Integer guard rounding can put a candidate one pixel over.
      }
    }
    // Cross only the nearest even-pixel threshold. Reducing both axes at once
    // can skip a larger valid candidate when guard rounding is the only reason
    // the first estimate does not fit (especially for very tall/wide canvases).
    const nextScale =
      Math.max(
        floorWidth / logicalWidth,
        floorHeight / logicalHeight,
      ) * (1 - 1e-12);
    if (!(nextScale < scale)) return null;
    scale = nextScale;
  }
  return null;
}

export function mhExportResolutionOptions(
  sourceWidth: number,
  sourceHeight: number,
  context?: MhExportResolutionContext,
): MhExportResolutionOption[] {
  const width = evenDimension(sourceWidth);
  const height = evenDimension(sourceHeight);
  const landscape = width >= height;
  const presets = [
    { edge: 720, name: "HD" },
    { edge: 1080, name: "Full HD" },
    { edge: 1440, name: "2K" },
    { edge: 2160, name: "4K" },
  ].map(({ edge, name }) => {
    const presetWidth = landscape
      ? evenDimension((edge * width) / height)
      : evenDimension(edge);
    const presetHeight = landscape
      ? evenDimension(edge)
      : evenDimension((edge * height) / width);
    return {
      value: `${presetWidth}x${presetHeight}`,
      width: presetWidth,
      height: presetHeight,
      label: `${name} · ${presetWidth} × ${presetHeight}`,
      source: false,
      recommended: false,
    };
  });
  const source = {
    value: "source",
    width,
    height,
    label: t("原始 · {0} × {1}", [width, height]),
    source: true,
    recommended: false,
  };
  const options = [source, ...presets]
    .filter(
      (option, index, all) =>
        all.findIndex(
          (entry) => entry.width === option.width && entry.height === option.height,
        ) === index,
    )
    .sort((a, b) => a.width * a.height - b.width * b.height);
  if (!context) return options;
  const recommended = mhMaximumSingleCaptureDimensions(
    sourceWidth,
    sourceHeight,
    context.availableWidth,
    context.availableHeight,
    {
      x: context.pixelDensityX,
      y: context.pixelDensityY,
    },
  );
  if (!recommended) return options;
  const match = options.find(
    (option) =>
      option.width === recommended.width && option.height === recommended.height,
  );
  const recommendation: MhExportResolutionOption = {
    value: match?.value ?? `${recommended.width}x${recommended.height}`,
    width: recommended.width,
    height: recommended.height,
    label: t("推荐 · {0} × {1}（当前窗口无需分块）", [recommended.width, recommended.height]),
    source: match?.source ?? false,
    recommended: true,
  };
  return [
    recommendation,
    ...options.filter(
      (option) =>
        option.width !== recommendation.width ||
        option.height !== recommendation.height,
    ),
  ];
}

export function mhResolveExportDimensions(
  sourceWidth: number,
  sourceHeight: number,
  resolution: string,
) {
  const options = mhExportResolutionOptions(sourceWidth, sourceHeight);
  const selected =
    options.find((option) => option.value === resolution) ??
    (() => {
      const explicit = /^(\d+)x(\d+)$/.exec(resolution);
      if (!explicit) return options.find((option) => option.source)!;
      const width = Number(explicit[1]);
      const height = Number(explicit[2]);
      if (width < 2 || height < 2)
        return options.find((option) => option.source)!;
      return { width, height, value: resolution };
    })();
  return { width: selected.width, height: selected.height, resolution: selected.value };
}

export function mhCaptureTileLayout(
  width: number,
  height: number,
  availableWidth: number,
  availableHeight: number,
  density?: Partial<MhCapturePixelDensity>,
): MhCaptureLayout {
  if (
    ![width, height, availableWidth, availableHeight].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    availableWidth < 1 ||
    availableHeight < 1
  )
    throw new Error(t("导出尺寸或浏览器可用区域无效"));
  const targetWidth = Math.round(width);
  const targetHeight = Math.round(height);
  const captureDensity = normalizedCaptureDensity(density);
  const observationGuard = MH_CAPTURE_OBSERVATION_GUARD;
  const details = captureWindowDetails(
    targetWidth,
    targetHeight,
    availableWidth,
    availableHeight,
    observationGuard,
    captureDensity,
  );
  if (
    details.coreWidth < MH_MIN_CAPTURE_CORE ||
    details.coreHeight < MH_MIN_CAPTURE_CORE ||
    details.expectedTiles > MH_MAX_CAPTURE_TILES
  )
    throw new MhCaptureWindowError(details);
  const contentWidth = Math.min(targetWidth, details.physicalCoreWidth);
  const contentHeight = Math.min(targetHeight, details.physicalCoreHeight);
  const cssContentWidth = contentWidth / captureDensity.x;
  const cssContentHeight = contentHeight / captureDensity.y;
  const columns = Math.ceil(targetWidth / contentWidth);
  const rows = Math.ceil(targetHeight / contentHeight);
  // Preserve the short axis whenever it fits. Portrait output therefore splits
  // into top/bottom strips, landscape output into left/right strips, and only
  // uses a grid when neither complete axis can fit the current browser.
  const splitDirection: MhCaptureSplitDirection =
    columns === 1 && rows === 1
      ? "none"
      : columns === 1
        ? "horizontal"
        : rows === 1
          ? "vertical"
          : "grid";
  const tiles: MhCaptureTile[] = [];
  // Advance by the largest block that fits the current browser. Observation
  // coordinates exactly match output coordinates, so scene pixels are never
  // captured twice. The final partial row/column simply leaves unused space
  // in the fixed-size observation window.
  for (let y = 0; y < targetHeight; y += contentHeight)
    for (let x = 0; x < targetWidth; x += contentWidth)
      tiles.push({
        x,
        y,
        width: Math.min(contentWidth, targetWidth - x),
        height: Math.min(contentHeight, targetHeight - y),
      });
  return {
    targetWidth,
    targetHeight,
    cssTargetWidth: targetWidth / captureDensity.x,
    cssTargetHeight: targetHeight / captureDensity.y,
    observationGuard,
    contentWidth,
    contentHeight,
    cssContentWidth,
    cssContentHeight,
    captureDensityX: captureDensity.x,
    captureDensityY: captureDensity.y,
    frameWidth: details.currentCaptureWidth,
    frameHeight: details.currentCaptureHeight,
    columns,
    rows,
    splitDirection,
    tiles,
  };
}

export function mhCaptureSplitLabel(
  layout: Pick<MhCaptureLayout, "columns" | "rows" | "splitDirection">,
) {
  const splitDirection = layout.splitDirection;
  if (splitDirection === "horizontal") return t("上下 {0} 块", [layout.rows]);
  if (splitDirection === "vertical") return t("左右 {0} 块", [layout.columns]);
  if (splitDirection === "grid")
    return t("{0} 列 × {1} 排网格", [layout.columns, layout.rows]);
  return t("无需分块");
}

export function mhPlanCaptureLayout(
  targetWidth: number,
  targetHeight: number,
  logicalWidth: number,
  logicalHeight: number,
  availableWidth: number,
  availableHeight: number,
  density?: Partial<MhCapturePixelDensity>,
) {
  // Keep the logical-size parameters in the public signature for project
  // adapters compiled against older Kit versions. Unified observation plans
  // in output pixels, so logical scale no longer changes the capture guard.
  void logicalWidth;
  void logicalHeight;
  return mhCaptureTileLayout(
    targetWidth,
    targetHeight,
    availableWidth,
    availableHeight,
    density,
  );
}

export function mhCaptureRuntimeScale(
  layout: Pick<MhCaptureLayout, "targetWidth" | "targetHeight"> &
    Partial<Pick<MhCaptureLayout, "cssTargetWidth" | "cssTargetHeight">>,
  sourceWidth: number,
  sourceHeight: number,
) {
  if (
    ![
      layout.cssTargetWidth ?? layout.targetWidth,
      layout.cssTargetHeight ?? layout.targetHeight,
      sourceWidth,
      sourceHeight,
    ].every(Number.isFinite) ||
    (layout.cssTargetWidth ?? layout.targetWidth) <= 0 ||
    (layout.cssTargetHeight ?? layout.targetHeight) <= 0 ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  )
    throw new Error(t("导出画布缩放尺寸无效"));
  return {
    x: (layout.cssTargetWidth ?? layout.targetWidth) / sourceWidth,
    y: (layout.cssTargetHeight ?? layout.targetHeight) / sourceHeight,
  };
}

export function mhCaptureTileCssRect(
  layout: Pick<MhCaptureLayout, "captureDensityX" | "captureDensityY">,
  tile: MhCaptureTile,
) {
  return {
    x: tile.x / layout.captureDensityX,
    y: tile.y / layout.captureDensityY,
    width: tile.width / layout.captureDensityX,
    height: tile.height / layout.captureDensityY,
  };
}

export function mhCaptureAspectCompatible(
  actualWidth: number,
  actualHeight: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  const actual = actualWidth / Math.max(1, actualHeight);
  const expected = viewportWidth / Math.max(1, viewportHeight);
  return Math.abs(actual / expected - 1) <= 0.035;
}

export function mhCapturedContentRect(
  sourceWidth: number,
  sourceHeight: number,
  layout: MhCaptureLayout,
) {
  // Element Capture follows the target element's rectangle. Chrome can still
  // report a frame whose horizontal and vertical capture densities differ by
  // a few percent while the track settles. Those pixels are not letterboxing:
  // center-cropping them shifts every tile after the first one. Map each axis
  // independently back to the target's CSS-pixel coordinate system instead.
  const pixelWidth = sourceWidth / layout.frameWidth;
  const pixelHeight = sourceHeight / layout.frameHeight;
  return {
    x: pixelWidth * (1 + layout.observationGuard),
    y: pixelHeight * layout.observationGuard,
    width: pixelWidth * layout.cssContentWidth,
    height: pixelHeight * layout.cssContentHeight,
  };
}

/**
 * Returns the integer-aligned browser-pixel rectangle for one observation.
 * The technical guard and sync rail are excluded; the exact output rectangle
 * is copied once to the equally integer-aligned destination.
 */
export function mhCapturedTileSourceRect(
  sourceWidth: number,
  sourceHeight: number,
  layout: MhCaptureLayout,
  tile: MhCaptureTile,
) {
  const content = mhCapturedContentRect(sourceWidth, sourceHeight, layout);
  const pixelWidth = content.width / layout.contentWidth;
  const pixelHeight = content.height / layout.contentHeight;
  const left = Math.round(content.x);
  const top = Math.round(content.y);
  const right = Math.round(content.x + tile.width * pixelWidth);
  const bottom = Math.round(content.y + tile.height * pixelHeight);
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

/**
 * Returns an integer-aligned source/destination pair for one captured tile.
 *
 * The unified capture path copies its exact output rectangle with no overlap.
 */
export function mhCapturedTileCopyRect(
  sourceWidth: number,
  sourceHeight: number,
  layout: MhCaptureLayout,
  tile: MhCaptureTile,
) {
  return {
    source: mhCapturedTileSourceRect(
      sourceWidth,
      sourceHeight,
      layout,
      tile,
    ),
    destination: {
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
    },
  };
}

export type MhCapturedTileCopyRect = ReturnType<
  typeof mhCapturedTileCopyRect
>;

/**
 * Writes one captured rectangle straight into the final opaque canvas.
 * There is deliberately no intermediate alpha canvas, mask, overlap or second
 * raster copy in this composition path.
 */
export function mhCompositeCapturedTile(
  outputContext: CanvasRenderingContext2D,
  frame: CanvasImageSource,
  copyRect: MhCapturedTileCopyRect,
) {
  const { source, destination } = copyRect;
  outputContext.save();
  outputContext.globalCompositeOperation = "source-over";
  outputContext.imageSmoothingEnabled =
    source.width !== destination.width || source.height !== destination.height;
  if (outputContext.imageSmoothingEnabled)
    outputContext.imageSmoothingQuality = "high";
  outputContext.drawImage(
    frame,
    source.x,
    source.y,
    source.width,
    source.height,
    destination.x,
    destination.y,
    destination.width,
    destination.height,
  );
  outputContext.restore();
}

export function mhCapturePixelDensity(
  sourceWidth: number,
  sourceHeight: number,
  layout: MhCaptureLayout,
) {
  const content = mhCapturedContentRect(sourceWidth, sourceHeight, layout);
  return {
    x: content.width / layout.contentWidth,
    y: content.height / layout.contentHeight,
  };
}

/**
 * Shrinks the logical tile to the actual pixels supplied by browser capture.
 * This prevents a lower-resolution screen capture from being silently enlarged
 * to the requested output dimensions.
 */
export function mhNativeCaptureLayout(
  layout: MhCaptureLayout,
  sourceWidth: number,
  sourceHeight: number,
) {
  const captureDensity = {
    x: sourceWidth / layout.frameWidth,
    y: sourceHeight / layout.frameHeight,
  };
  if (
    Math.abs(captureDensity.x / layout.captureDensityX - 1) <= 0.001 &&
    Math.abs(captureDensity.y / layout.captureDensityY - 1) <= 0.001
  )
    return layout;
  return mhCaptureTileLayout(
    layout.targetWidth,
    layout.targetHeight,
    layout.frameWidth,
    layout.frameHeight,
    captureDensity,
  );
}

