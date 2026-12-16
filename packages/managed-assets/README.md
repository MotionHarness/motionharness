# MotionHarness Managed Assets

Shared Rust infrastructure for managed external tools and model downloads across the MotionHarness CLI and host applications.

## Capabilities

- `engine`: Streaming disk-backed downloads with HTTP `Range` resume, multi-source fallback (CDN to upstream), SHA-256 and `SHA256SUMS.txt` verification, safe `.tar.gz`/`.zip` extraction, cross-process exclusive locks, atomic directory publication, and configurable corrupt-cache policies (`FailClosed` or `QuarantineAndRedownload`).
- `receipt`: Per-entry `.mh-asset-receipt.json` verification for tamper detection and self-healing.
- `fs_util`: Cross-platform private directory enforcement, exclusive lock files, atomic `rename_new`, and version-verified file-level hardlink tree import (with cross-volume copy fallback).
- `manager`: In-process singleflight `AssetManager` deduplicating concurrent callers with progress subscription and cooperative cancellation.
- `paths`: Cross-platform cache roots (`MH_CACHE_DIR`, macOS `Library/Caches/mh`, Linux XDG, Windows `%LOCALAPPDATA%\mh\cache-v2`) and host-injected `StoragePolicy`.
- `pnpm`, `cef`, `headless_shell`, `media` provide pinned versions of native Rust `pnpm 12`, managed CEF, Chrome Headless Shell for H.264 compatibility, and FFmpeg / FFprobe.
