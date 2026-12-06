// Browser MP4 encoder settings; native export planning belongs to the edit kernel.
export type MhExportQuality = "balanced" | "high" | "master";
export const mhExportProfiles: Record<MhExportQuality, { factor: number; quantizer: number }> = {
  balanced: { factor: 0.12, quantizer: 24 },
  high: { factor: 0.2, quantizer: 18 },
  master: { factor: 0.32, quantizer: 12 },
};

export function mhExportFramePlan(length: number, fps: number) {
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(fps) || fps <= 0) throw new Error("Invalid export duration or FPS");
  const frameDuration = 1 / fps;
  const total = Math.max(
    1,
    Math.ceil(Math.max(0, length) / frameDuration - 1e-8),
  );
  if (!Number.isFinite(frameDuration) || !Number.isSafeInteger(total) || !Number.isFinite(frameDuration * total)) throw new Error("Export frame range exceeds numerical precision");
  return { frameDuration, total, duration: frameDuration * total };
}

export function mhExportBitrate(
  width: number,
  height: number,
  fps: number,
  quality: MhExportQuality,
) {
  return Math.min(
    60_000_000,
    Math.max(2_400_000, Math.round(width * height * fps * mhExportProfiles[quality].factor)),
  );
}

export function mhFormatExportBitrate(bitrate: number) {
  return `${(bitrate / 1_000_000).toFixed(1).replace(/\.0$/, "")} Mbps`;
}
