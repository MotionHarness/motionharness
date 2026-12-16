import type { RenderFailure } from "@motionharness/sdk/host/render";
import { localizeMessage, t, type MessageKey } from "../i18n/index.js";

export type MhVideoFailureStage = "metadata" | "seek" | "decode" | "frame";
export type MhMediaFailureReason = "error" | "timeout" | "exception" | "no-frame";

type FailureDescription = { code: string; message: MessageKey; nextAction: MessageKey };
const retry: MessageKey = "请重新加载或重新导入视频后重试。";
const compatibility: MessageKey = "建议先将视频转为 H.264（AVC）编码的 MP4，再重新导入。";
const noAvc: MessageKey = "当前浏览器未声明支持 H.264 MP4。如果素材使用 H.264，请在 CLI 启动守护进程前设置 MH_RENDER_ENGINE=chromium，使用支持该编码的 Chrome 或 Edge。";
const nativeErrors: Record<number, FailureDescription> = {
  1: { code: "video_load_aborted", message: "视频读取被中断。", nextAction: retry },
  2: { code: "video_read_failed", message: "视频素材读取失败。", nextAction: "请检查网络或文件访问权限，并尝试重新导入视频。" },
  3: { code: "video_decode_failed", message: "浏览器无法解码视频画面。", nextAction: compatibility },
  4: { code: "video_source_unsupported", message: "浏览器无法使用此视频来源，可能是格式或编码不受支持，也可能是文件无法访问。", nextAction: compatibility },
};
const timeoutErrors: Record<MhVideoFailureStage, FailureDescription> = {
  metadata: { code: "video_metadata_timeout", message: "等待视频基本信息超时。", nextAction: retry },
  seek: { code: "video_seek_timeout", message: "等待视频定位到指定时间超时。", nextAction: compatibility },
  decode: { code: "video_decode_timeout", message: "等待视频当前帧解码超时。", nextAction: compatibility },
  frame: { code: "video_frame_timeout", message: "等待视频当前帧解码超时。", nextAction: compatibility },
};
const stageErrors: Record<MhVideoFailureStage, FailureDescription> = {
  metadata: { code: "video_metadata_failed", message: "无法读取视频基本信息。", nextAction: retry },
  seek: { code: "video_seek_failed", message: "无法将视频定位到指定时间。", nextAction: compatibility },
  decode: { code: "video_frame_failed", message: "无法取得视频当前帧。", nextAction: compatibility },
  frame: { code: "video_no_frame", message: "视频没有可用画面：浏览器返回的画面尺寸为 0。", nextAction: "建议先将视频转为 H.264（AVC）编码的 MP4，再重新导入。当前尚不能确定原因，可能是视频轨无法解码或素材加载状态变化。" },
};
const mediaErrorNames = ["NONE", "MEDIA_ERR_ABORTED", "MEDIA_ERR_NETWORK", "MEDIA_ERR_DECODE", "MEDIA_ERR_SRC_NOT_SUPPORTED"];
const readyStateNames = ["HAVE_NOTHING", "HAVE_METADATA", "HAVE_CURRENT_DATA", "HAVE_FUTURE_DATA", "HAVE_ENOUGH_DATA"];
const networkStateNames = ["NETWORK_EMPTY", "NETWORK_IDLE", "NETWORK_LOADING", "NETWORK_NO_SOURCE"];
const stateLabel = (value: number, names: string[]) => `${value} (${names[value] ?? "UNKNOWN"})`;

function errorText(error: unknown, key: "name" | "message") {
  try {
    const value = (error as { name?: unknown; message?: unknown } | null)?.[key];
    return typeof value === "string" ? value : "";
  } catch { return ""; }
}

function sourceDescription(source: string, base: string) {
  if (!source) return { sourceKind: "missing", source: "" };
  try {
    const url = new URL(source, base);
    const sourceKind = url.protocol.slice(0, -1);
    if (sourceKind === "data") return { sourceKind, source: `${source.slice(0, source.indexOf(",")).split(";")[0]},[omitted]` };
    if (sourceKind === "blob") return { sourceKind, source: "blob:[local media]" };
    if (sourceKind === "file") return { sourceKind, source: `file:…/${url.pathname.split("/").at(-1)}` };
    url.username = ""; url.password = ""; url.search = ""; url.hash = "";
    return { sourceKind, source: url.href };
  } catch { return { sourceKind: "unknown", source: "[unrecognized source]" }; }
}

export function videoFrameFailure(video: HTMLVideoElement, stage: MhVideoFailureStage, options: {
  reason?: MhMediaFailureReason; cause?: unknown; message?: string;
  targetTime?: number; timeoutMs?: number; inputId?: string;
} = {}): Error & RenderFailure {
  const reason = options.reason ?? "error", mediaError = video.error;
  const description = nativeErrors[mediaError?.code ?? 0]
    ?? (reason === "timeout" ? timeoutErrors[stage] : stageErrors[stage]);
  const source = video.currentSrc || video.getAttribute("src") || "";
  const declaredSource = [...video.querySelectorAll("source")].find(candidate => candidate.src === video.currentSrc);
  const cause = options.cause ?? mediaError;
  const originalName = mediaError ? mediaErrorNames[mediaError.code] ?? "MediaError"
    : errorText(cause, "name") || (reason === "timeout" ? "TimeoutError" : "VideoFrameUnavailable");
  const nativeMessage = mediaError?.message || errorText(cause, "message");
  const conditions: Record<string, string | boolean> = {
    reason, mediaErrorCode: String(mediaError?.code ?? 0), mediaErrorMessage: nativeMessage,
    readyState: stateLabel(video.readyState, readyStateNames),
    networkState: stateLabel(video.networkState, networkStateNames),
    videoWidth: String(video.videoWidth), videoHeight: String(video.videoHeight),
    currentTime: String(video.currentTime), duration: String(video.duration),
    seeking: video.seeking, paused: video.paused, ended: video.ended,
    ...sourceDescription(source, video.ownerDocument.baseURI),
    declaredType: declaredSource?.type || "unknown",
    userAgent: video.ownerDocument.defaultView?.navigator.userAgent ?? "unknown",
  };
  if (options.targetTime !== undefined) conditions.targetTime = String(options.targetTime);
  if (options.timeoutMs !== undefined) conditions.timeoutMs = String(options.timeoutMs);
  if (options.inputId) conditions.inputId = options.inputId;
  const nodeId = video.closest<HTMLElement>("[data-mh-node]")?.dataset.mhNode;
  if (nodeId) conditions.nodeId = nodeId;
  const lacksAvc = (description.nextAction === compatibility || description.code === "video_no_frame")
    && video.canPlayType('video/mp4; codecs="avc1.42E01E"') === "";
  const message = [options.message && localizeMessage(options.message), t(description.message), lacksAvc && t(noAvc)].filter(Boolean).join("\n");
  return Object.assign(new Error(message, { cause }), {
    name: "MhVideoFrameError", code: description.code,
    details: { stage: `video-${stage}`, originalName, conditions, nextAction: t(lacksAvc ? noAvc : description.nextAction) },
  });
}
