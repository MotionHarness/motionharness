import { parseGifTiming, gifFrameIndex } from "./gif-timing.js";
interface GifDecoder {
  tracks: {
    ready: Promise<unknown>;
    selectedTrack: { frameCount: number } | null;
  };
  completed: Promise<unknown>;
  decode(options: {
    frameIndex: number;
    completeFramesOnly: boolean;
  }): Promise<{ image: VideoFrame }>;
  close(): void;
}
export function abortableImageWork<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => {});
    return Promise.reject(signal.reason);
  }
  let cancel: () => void = () => {};
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    }),
  ]).finally(() => signal.removeEventListener("abort", cancel));
}
/** Native GIF decoding supplies complete composited frames, including disposal.
 * Only PNG blobs are cached; VideoFrames and temporary canvases are always freed. */
export async function createGifResource(
  bytes: ArrayBuffer,
  signal: AbortSignal,
) {
  const timing = parseGifTiming(new Uint8Array(bytes));
  const Decoder = (
    globalThis as unknown as {
      ImageDecoder?: new (options: {
        data: ArrayBuffer;
        type: string;
        preferAnimation: boolean;
      }) => GifDecoder;
    }
  ).ImageDecoder;
  if (!Decoder)
    throw new Error("Deterministic GIF playback requires ImageDecoder support");
  signal.throwIfAborted();
  const decoder = new Decoder({
    data: bytes,
    type: "image/gif",
    preferAnimation: true,
  });
  let closed = false,
    cacheBytes = 0;
  const cache = new Map<number, Blob>(),
    pending = new Map<
      number,
      { work: Promise<Blob>; requests: Set<AbortSignal> }
    >();
  let queue: Promise<unknown> = Promise.resolve();
  const close = () => {
    if (closed) return;
    closed = true;
    decoder.close();
    cache.clear();
    cacheBytes = 0;
    signal.removeEventListener("abort", close);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await abortableImageWork(
      Promise.all([decoder.tracks.ready, decoder.completed]),
      signal,
    );
    signal.throwIfAborted();
    if (decoder.tracks.selectedTrack?.frameCount !== timing.ends.length)
      throw new Error("GIF decoded frame count does not match original");
  } catch (error) {
    close();
    throw error;
  }
  const active = () => {
    signal.throwIfAborted();
    if (closed) throw new Error("GIF resource is disposed");
  };
  const frameAt = (
    index: number,
    requestSignal: AbortSignal,
  ): Promise<Blob> => {
    active();
    requestSignal.throwIfAborted();
    const hit = cache.get(index);
    if (hit) {
      cache.delete(index);
      cache.set(index, hit);
      return Promise.resolve(hit);
    }
    let job = pending.get(index);
    if (!job) {
      const requests = new Set<AbortSignal>();
      const work = queue
        .then(async () => {
          active();
          if (![...requests].some((signal) => !signal.aborted))
            throw new DOMException(
              "GIF frame request superseded",
              "AbortError",
            );
          const { image } = await decoder.decode({
            frameIndex: index,
            completeFramesOnly: true,
          });
          let canvas: HTMLCanvasElement | undefined;
          try {
            active();
            if (
              image.displayWidth !== timing.width ||
              image.displayHeight !== timing.height
            )
              throw new Error(
                "GIF decoder returned an incomplete composited frame",
              );
            canvas = document.createElement("canvas");
            canvas.width = image.displayWidth;
            canvas.height = image.displayHeight;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("GIF canvas unavailable");
            context.drawImage(image, 0, 0);
            const blob = await new Promise<Blob>((resolve, reject) =>
              canvas!.toBlob(
                (blob) =>
                  blob
                    ? resolve(blob)
                    : reject(new Error("GIF frame preparation failed")),
                "image/png",
              ),
            );
            active();
            cache.set(index, blob);
            cacheBytes += blob.size;
            while (
              cache.size > 16 ||
              (cacheBytes > 32 * 1024 * 1024 && cache.size > 1)
            ) {
              const oldest = cache.keys().next().value!;
              cacheBytes -= cache.get(oldest)!.size;
              cache.delete(oldest);
            }
            return blob;
          } finally {
            image.close();
            if (canvas) canvas.width = canvas.height = 0;
          }
        })
        .finally(() => pending.delete(index));
      job = { work, requests };
      pending.set(index, job);
      queue = work.catch(() => {});
    }
    job.requests.add(requestSignal);
    const current = job;
    return abortableImageWork(job.work, requestSignal).finally(() =>
      current.requests.delete(requestSignal),
    );
  };
  return {
    timing,
    poster: (requestSignal: AbortSignal) => frameAt(0, requestSignal),
    frame: (time: number, loop: boolean, requestSignal: AbortSignal) =>
      frameAt(gifFrameIndex(timing, time, loop), requestSignal),
    dispose: close,
  };
}
export type GifResource = Awaited<ReturnType<typeof createGifResource>>;
