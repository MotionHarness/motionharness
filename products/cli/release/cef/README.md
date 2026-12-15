# MotionHarness Managed CEF Runtime

Builds and packs the standalone, versioned CEF runtime (`mh-cef-worker` plus the pinned Chromium Embedded Framework minimal runtime) for the five CLI release platforms.

It is distributed strictly via managed on-demand download (GitHub Release `cef-v<version>` and `https://downloads.motionharness.top/motionharness/browser/cef/v<version>/`) and is **never** bundled into the CLI binary or listed in `@motionharness/cli`'s `optionalDependencies`.

## Local build

```bash
node products/cli/release/cef/build.mjs --work .tmp/cef-build/darwin-arm64 --sdk .tmp/cef/sdk
node products/cli/release/cef/pack.mjs --runtime .tmp/cef-build/darwin-arm64/result --out .tmp/cef-artifacts/darwin-arm64
```
