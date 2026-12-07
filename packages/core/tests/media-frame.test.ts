// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { prepareMhImage, prepareMhVideoFrame, registerMhImageClone } from "../src/runtime/media-frame";

it("shares decoding with a raster clone while still waiting for its intrinsic size", async () => {
  const source = document.createElement("img"), clone = document.createElement("img");
  source.src = clone.src = "/shared.png";
  let loaded = false;
  const sourceDecode = vi.fn().mockResolvedValue(undefined), cloneDecode = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(source, { complete: { value: true }, naturalWidth: { value: 1280 }, decode: { value: sourceDecode } });
  Object.defineProperties(clone, { complete: { get: () => loaded }, naturalWidth: { get: () => loaded ? 1280 : 0 }, decode: { value: cloneDecode } });
  await prepareMhImage(source);
  registerMhImageClone(clone, source);
  let ready = false;
  const pending = prepareMhImage(clone).then(() => { ready = true; });
  await Promise.resolve(); await Promise.resolve();
  expect(ready).toBe(false);
  loaded = true; clone.dispatchEvent(new Event("load")); await pending;
  expect(sourceDecode).toHaveBeenCalledOnce();
  expect(cloneDecode).not.toHaveBeenCalled();
  clone.src = "/different.png";
  await prepareMhImage(clone);
  expect(cloneDecode).toHaveBeenCalledOnce();
});

it("reuses successful image decoding but decodes a replacement source", async () => {
  const image = document.createElement("img"), decode = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(image, {
    complete: { value: true }, naturalWidth: { value: 1280 },
    currentSrc: { get: () => image.src }, decode: { value: decode },
  });
  image.src = "/first.png";
  await prepareMhImage(image);
  await prepareMhImage(image);
  expect(decode).toHaveBeenCalledOnce();
  image.src = "/replacement.png";
  await prepareMhImage(image);
  expect(decode).toHaveBeenCalledTimes(2);
});

it("retries a failed decode instead of treating the image as ready", async () => {
  const image = document.createElement("img");
  const decode = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValue(undefined);
  Object.defineProperties(image, {
    complete: { value: true }, naturalWidth: { value: 1280 }, decode: { value: decode },
  });
  await expect(prepareMhImage(image)).rejects.toThrow("图片素材无法解码");
  await prepareMhImage(image);
  expect(decode).toHaveBeenCalledTimes(2);
});

it("ignores stale seeked events while still seeking and resolves subsequent seeks via canplay without loadeddata", async () => {
  const video = document.createElement("video");
  let currentTime = 0, seeking = false;
  let readyState: number = HTMLMediaElement.HAVE_METADATA;
  Object.defineProperties(video, {
    duration: { value: 10 },
    readyState: { get: () => readyState },
    seeking: { get: () => seeking },
    currentTime: {
      get: () => currentTime,
      set(value: number) { currentTime = value; seeking = true; },
    },
    pause: { value: vi.fn() },
  });

  let settled = false;
  const pending = prepareMhVideoFrame(video, 2.5, { timeoutMs: 1000 }).then(result => { settled = true; return result; });
  await Promise.resolve();
  expect(seeking).toBe(true);

  // Stale seeked event from an aborted earlier seek arrives while the new seek is still in flight.
  video.dispatchEvent(new Event("seeked"));
  await Promise.resolve();
  expect(settled).toBe(false);

  // Active seek completes, but frame data is not ready yet (readyState still HAVE_METADATA).
  seeking = false;
  video.dispatchEvent(new Event("seeked"));
  await Promise.resolve();
  expect(settled).toBe(false);

  // Stale canplay before readyState catches up must also be ignored.
  video.dispatchEvent(new Event("canplay"));
  await Promise.resolve();
  expect(settled).toBe(false);

  // Subsequent seeks in HTML5 do not fire loadeddata again; canplay with HAVE_CURRENT_DATA+ must resolve cleanly.
  readyState = HTMLMediaElement.HAVE_FUTURE_DATA;
  video.dispatchEvent(new Event("canplay"));
  await expect(pending).resolves.toBe(2.5);
});
