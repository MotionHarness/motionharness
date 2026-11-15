import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  parseGifTiming,
  gifFrameIndex,
} from "../src/composition/gif-timing.js";
const bytes = new Uint8Array(
  readFileSync(new URL("./fixtures/gif/timed-disposal.gif", import.meta.url)),
);
it("reads actual unequal GIF delays and selects frames independently of seek order or output FPS", () => {
  const timing = parseGifTiming(bytes);
  expect(timing).toEqual({
    width: 6,
    height: 4,
    ends: [10, 33, 40, 57],
    duration: 0.57,
  });
  for (const [time, index] of [
    [0, 0],
    [0.099999, 0],
    [0.1, 1],
    [0.33, 2],
    [0.4, 3],
    [0.57, 3],
    [100, 3],
    [0.35, 2],
    [0.2, 1],
    [0, 0],
  ])
    expect(gifFrameIndex(timing, time, false)).toBe(index);
  expect(gifFrameIndex(timing, 0.57, true)).toBe(0);
  expect(gifFrameIndex(timing, 0.67, true)).toBe(1);
  expect(gifFrameIndex(timing, -1, true)).toBe(0);
  for (const fps of [24, 30, 60])
    expect(gifFrameIndex(timing, fps / 2 / fps, false)).toBe(3);
});
it("handles instantaneous frames without creating a second clock and rejects truncated originals", () => {
  expect(
    gifFrameIndex(
      { width: 1, height: 1, ends: [0, 10, 10, 20], duration: 0.2 },
      0,
      false,
    ),
  ).toBe(1);
  expect(
    gifFrameIndex(
      { width: 1, height: 1, ends: [0, 10, 10, 20], duration: 0.2 },
      0.1,
      false,
    ),
  ).toBe(3);
  expect(
    gifFrameIndex({ width: 1, height: 1, ends: [0, 0], duration: 0 }, 5, true),
  ).toBe(1);
  expect(() => parseGifTiming(bytes.subarray(0, bytes.length - 1))).toThrow(
    /Incomplete|Truncated/,
  );
  expect(() => gifFrameIndex(parseGifTiming(bytes), NaN, false)).toThrow();
});
