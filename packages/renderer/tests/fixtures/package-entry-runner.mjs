import assert from "node:assert/strict";

if (process.env.MH_RENDERER_FORBIDDEN_MODULE) await import(process.env.MH_RENDERER_FORBIDDEN_MODULE);

const renderer = await import("@motionharness/renderer");
const capture = await import("@motionharness/renderer/element-capture");
const surface = await import("@motionharness/renderer/capture-surface");
const screenshot = await import('@motionharness/renderer/screenshot-renderer');
const layout = await import("@motionharness/renderer/capture-layout");
await import("@motionharness/renderer/capture-session");
await import("@motionharness/renderer/capture-frames");
const profile = await import("@motionharness/renderer/profile");
await assert.rejects(import("@motionharness/renderer/encoder"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });

assert.equal(renderer.exportMhDomVideo, capture.exportMhDomVideo);
assert.equal(renderer.CaptureSurface, surface.CaptureSurface);
assert.equal(screenshot.createScreenshotRenderer().capabilities().requiresUserAction, false);
assert.equal(profile.mhExportFramePlan(.2, 30).total, 6);
assert.equal(layout.mhCaptureTileLayout(320, 320, 1024, 768).tiles.length, 1);
assert.equal(renderer.downloadMhBlob, undefined);
assert.equal(renderer.MhEditor, undefined);
console.log(JSON.stringify({ renderer: true, hostDownloadExcluded: true }));
