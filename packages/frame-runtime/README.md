# MotionHarness Frame Runtime

Shared Rust library for managing CEF render workers (and optional external Chromium overrides), isolated profiles, viewport/scale/transparency configuration, raster-tile diagnostics, loopback build artifact serving, and reusable persistent render sessions (`RenderSession`).

## Capabilities

- `cef`: Out-of-process `mh-cef-worker` launcher, length-prefixed stdin/stdout IPC protocol, GPU-to-software launch fallback, BGRA-to-RGBA conversion, and off-screen `OnPaint` frame capture.
- `managed_cef`: Compatibility re-exports of `mh-managed-assets::cef` for the pinned managed CEF runtime (`158.0.7+g8900448+chromium-158.0.8127.108`).
- `browser`: `BrowserProfile`, `BrowserConnection`, `BrowserProcess`, Chromium launch flags, and `CaptureDiagnostics`.
- `server`: Ephemeral loopback `ArtifactServer` serving compiled builds (`/build/{buildId}/*`) and verified project originals (`/assets/{sha256}`).
- `session`: Long-lived `RenderSession` reusing a single worker process and mounted Standard/Pro scene across sequential frames, reverse seeks, hot document revision updates, independent playheads, request superseding, cancellation, project switches, and clean process/profile teardown.
- `examples/independent-host.rs`: Minimal host-independent CLI consumer exercising `mh-project-store`, `mh-scene-builder`, and `mh-frame-runtime` without `mh CLI`, daemon, or Studio UI.
