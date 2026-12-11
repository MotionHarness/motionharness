# MotionHarness Project Store

Shared Rust library for host-agnostic MotionHarness project storage, workspace snapshots, exclusive locking, crash-recoverable activation journals, content-addressed originals, cross-host runtime protocols, and native build artifact caching.

## Modules

- `protocol`: Fixed cross-host contracts separating `SubprojectId`, `BuildId`, document `revision`, `FrameRequestId`, `BuildArtifactManifest` (v1), `EditOperation`, and `FrameRequest` / `FrameReceiptMetadata`.
- `files`: Content hashing, atomic writes, and exclusive `.mh/writer.lock` + `.mh/writer.json` ownership via `ProjectWriter`.
- `workspace`: Deterministic `en-US` collated `Snapshot`, lockfile identity hashing, and dependency verification.
- `recovery`: Durable `.mh/activation.json` journal replay, including Standard dual-file `mh.json` + `document.json` audio commits and external-edit conflict preservation.
- `assets`: Content-addressed `.mh/objects/` store and magic-byte media identification.
- `store`: High-level `ProjectStore` unifying locking, document initialization, revision checks, `mh-edit-kernel` edits, and atomic commits.
- `build_cache`: `BuildCoordinator`, native project validation (explicitly rejecting unsupported `vite.config.*`), persistent artifact cache with last-valid retention on failure, and `RolldownDylibBackend` (`mh_scene_build_v1` C ABI).
- `managed_tools`: Compatibility re-exports of `mh-managed-assets` (streaming downloads, HTTP `Range` resume, SHA-256 verification, safe `.tar.gz`/`.zip` extraction, hardlink seed reuse, and atomic directory publish).
- `managed_pnpm`: Compatibility re-exports of `mh-managed-assets::pnpm` for pinned official native Rust `pnpm 12` (`v12.28.0`, zero Node.js).
