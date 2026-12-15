// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { prepareMhVideoFrame } from "../src/runtime/media-frame";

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

  video.dispatchEvent(new Event("seeked"));
  await Promise.resolve();
  expect(settled).toBe(false);

  seeking = false;
  video.dispatchEvent(new Event("seeked"));
  await Promise.resolve();
  expect(settled).toBe(false);

  video.dispatchEvent(new Event("canplay"));
  await Promise.resolve();
  expect(settled).toBe(false);

  readyState = HTMLMediaElement.HAVE_FUTURE_DATA;
  video.dispatchEvent(new Event("canplay"));
  await expect(pending).resolves.toBe(2.5);
});
