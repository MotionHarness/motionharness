# Changelog

All notable changes to MotionHarness are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Bilingual English and Chinese primary documentation (`README.md`, `README.zh-CN.md`, `SECURITY.md`, Issue and PR templates), `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, and `.github/dependabot.yml`.
- Cross-platform PR CI compile and bridge checks on macOS and Windows (`contributions.yml`), plus automatic GitHub Release creation on version tag releases (`release.yml`).
- Explicit `MH_HUB_SITE_URL` configuration, `MH_OFX_SDK` environment alias, and `MH_TELEMETRY_DISABLED` / `DO_NOT_TRACK` telemetry opt-out controls.

### Fixed
- Runtime `MH_TELEMETRY_ENDPOINT=""` now reliably disables telemetry instead of falling back to any compile-time default endpoint.
- `mh update` platform verification now recognizes `linux-arm64` (`aarch64` GNU), and Studio background update checks respect `MH_NO_UPDATE_NOTIFIER=1`.
- Unconfigured source builds no longer probe or link to hardcoded production service hostnames or render unconfigured community actions.
- Bundled FreeType now elects its `GPL-2.0-or-later` license option (`docs/GPLv2.TXT`) for compatibility with the GPLv2 FFmpeg build.
- Rust crate license collection now covers both `products/cli` and `packages/edit-kernel` (`wasm32-unknown-unknown`) and synthesizes metadata notices for crates omitting standalone root license files.

## [0.2.2] - Public Repository Baseline

- Initial open-source workspace containing `@motionharness/sdk` (`MIT`), `@motionharness/cli` (native Rust host + local Studio), `@motionharness/edit-kernel` (native + WASM), `@motionharness/core`, `@motionharness/studio`, `@motionharness/ui`, `@motionharness/builder`, `@motionharness/project-format`, `@motionharness/renderer`, and `@motionharness/bridge-davinci` (`GPL-3.0-only`).

[Unreleased]: https://github.com/MotionHarness/motionharness/commits/main
[0.2.2]: https://github.com/MotionHarness/motionharness/releases
