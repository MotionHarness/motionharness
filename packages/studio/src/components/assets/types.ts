import type { AssetReference } from "@motionharness/sdk";
import type { AssetUsage } from "@motionharness/core/composition-library";
export interface AssetCatalogItem {
  reference: AssetReference;
  mime: string;
  bytes: number;
  label: string;
  tags: string[];
  pinned: boolean;
  references: AssetUsage[];
  editableReferences: number;
  sourceReferences: number;
}
export interface AssetInfo {
  kind: string;
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  duration?: number;
  sampleRate?: number;
  channels?: number;
  streams?:{index:number;id:number;codec:string|null;channels:number;sampleRate:number;duration:number;name:string|null}[];
  animated?: boolean;
  frameCount?: number;
  thumbnail?: string;
}
export async function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取素材文件"));
    reader.readAsDataURL(file);
  });
}
export const assetAccept =
  "image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/avif,video/mp4,video/webm,audio/wav,audio/mpeg,audio/mp4,audio/aac,.m4a,.woff,.woff2,.ttf,.otf";
export const assetKindLabel = { image: "图片", video: "视频", font: "字体", audio: "音频" };
export function assetBytes(bytes: number) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MiB`
    : bytes >= 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${bytes} B`;
}
