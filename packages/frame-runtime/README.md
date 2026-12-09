# MotionHarness Frame Runtime

Shared Rust library for managing Chrome Headless Shell processes, isolated profiles, CDP viewport/scale/transparency configuration, raster-tile diagnostics, loopback build artifact serving, and reusable persistent render sessions (`RenderSession`).

## Capabilities

- `browser`: `BrowserProfile`, `BrowserConnection`, `BrowserProcess`, Headless Shell launch flag adaptation, and `CaptureDiagnostics`.
- `managed_browser`: Pinned Chrome for Testing `chrome-headless-shell` (`159.0.8154.59`) managed download via `mh-project-store::managed_tools` with per-platform SHA-256 verification and shared cache layout.
- `server`: Ephemeral loopback `ArtifactServer` serving compiled builds (`/build/{buildId}/*`) and verified project originals (`/assets/{sha256}`).
- `session`: Long-lived `RenderSession` reusing a single Headless Shell process and mounted Standard/Pro scene across sequential frames, reverse seeks, hot document revision updates, independent playheads, request superseding, cancellation, project switches, and clean process/profile teardown.
- `examples/independent-host.rs`: Minimal host-independent CLI consumer exercising `mh-project-store`, `mh-scene-builder`, and `mh-frame-runtime` without `mh CLI`, daemon, or Studio UI.
