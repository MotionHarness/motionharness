// @vitest-environment jsdom
import { expect, it } from "vitest";
import { videoFrameFailure } from "@motionharness/core/runtime/video-failure";
import { createRenderJob } from "../src/render-job";

it.each([1, 3, 4])("preserves MediaError %s diagnostics in a serializable failed job receipt", async code => {
  const video = document.createElement("video");
  Object.defineProperty(video, "error", { value: { code, message: "Native video failure" } });
  const failure = videoFrameFailure(video, "metadata");
  const job = createRenderJob({ async run() { throw failure; }, dispose() {} });
  job.start();
  const outcome = JSON.parse(JSON.stringify(await job.done));
  expect(outcome).toMatchObject({ status: "failed", failure: {
    code: failure.code, message: failure.message,
    details: { stage: "video-metadata", conditions: { mediaErrorCode: String(code), mediaErrorMessage: "Native video failure", userAgent: navigator.userAgent } },
  } });
});
