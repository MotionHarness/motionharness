import type { AssetInfo } from "../components/assets/types.js";
/** Immutable originals make completed previews reusable. Limit browser-backed
 * decoding, and skip queued requests whose visible consumer disappeared. */
export function createAssetPreviewLoader(
  read: (path: string, signal: AbortSignal) => Promise<AssetInfo>,
  route = "assets/info",
  fit: "contain" | "source" = "contain",
) {
  const cache = new Map<string, AssetInfo>(),
    queue: (() => Promise<void>)[] = [];
  let active = 0;
  const pump = () => {
    while (active < 2 && queue.length) {
      active++;
      void queue.shift()!().finally(() => {
        active--;
        pump();
      });
    }
  };
  return (hash: string, signal: AbortSignal, metadataOnly = false): Promise<AssetInfo> =>
    new Promise((resolve, reject) => {
      queue.push(async () => {
        try {
          signal.throwIfAborted();
          const key = `${hash}:${metadataOnly}`;
          let value = cache.get(key);
          if (!value) {
            value = await read(
              `${route}?hash=${encodeURIComponent(hash)}${metadataOnly ? "&metadata=true" : `&thumbnail=true${fit === "source" ? "&thumbnailFit=source" : ""}`}`,
              signal,
            );
            signal.throwIfAborted();
            cache.set(key, value);
            if (cache.size > 64) cache.delete(cache.keys().next().value!);
          } else {
            cache.delete(key);
            cache.set(key, value);
          }
          resolve(value);
        } catch (error) {
          reject(error);
        }
      });
      pump();
    });
}
