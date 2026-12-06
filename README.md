# MotionHarness

[English](README.md) · [简体中文](README.zh-CN.md)

MotionHarness is an open-source motion graphics authoring tool built for post-production workflows and AI-assisted creation:

- **Standard** projects author, preview, and export standard browser scenes directly with no React or editable-layer boilerplate required.
- **Pro** projects use React components (`@motionharness/sdk`) to expose editable layers, parameters, audio tracks, and keyframes.
- Both project types are saved independently, separate source code, project data, and original media assets, and drive all animation from deterministic absolute seconds.

[Architecture & Concepts](docs/ARCHITECTURE.md) · [Audio & Shared Time](docs/architecture/audio-and-time.md) · [Authoring Semantics](docs/architecture/authoring-semantics.md) · [Agent Authoring Skill (`mh-author`)](products/cli/skills/mh-author/SKILL.md)

## Quick Start

Install the CLI globally via npm (Node.js 22.15+ and Chrome/Chromium required; Linux users should install FFmpeg via their package manager):

```sh
npm install -g @motionharness/cli
mh doctor
mh new ./my-project
mh open ./my-project
```

- `mh new <dir>` creates a Standard project (`--type pro` creates an independent Pro React project).
- `mh open <dir>` launches local Studio for the project.
- `mh studio home` opens the Studio home view for recent projects and workspace tools.
- `mh render <output> --project <dir>` exports PNG, APNG, PNG sequence ZIP, WAV audio mix, MP4 (H.264 / H.265), ProRes MOV (422 / 422 HQ / 4444 / 4444 XQ), GIF, or animated WebP.

## License

- `@motionharness/sdk` (`products/sdk`) is licensed under **MIT** ([products/sdk/LICENSE](products/sdk/LICENSE), [licenses/MIT.txt](licenses/MIT.txt)).
- The CLI, Studio, edit kernel, and other MotionHarness-authored workspace modules in this repository are licensed under **GPL-3.0-only** ([LICENSE](LICENSE), [licenses/GPL-3.0-only.txt](licenses/GPL-3.0-only.txt)).
- The standalone media rebuild recipe in `products/cli/release/media` retains its scoped **0BSD** grant ([products/cli/release/media/LICENSE](products/cli/release/media/LICENSE)).
- Third-party dependencies, fonts, assets, and adapted components retain their original licenses and notices (`NOTICE`, `THIRD_PARTY_NOTICES.md`, `OPENFX_LICENSE`, `SHADCN_PROVENANCE.md`). Rights previously granted under Apache-2.0 for earlier distributed versions remain unaffected.

See [NOTICE](NOTICE) and each package's `LICENSE` / `NOTICE` for full details.

## Development

Prerequisites:

- **Node.js** 22.15+ and **pnpm** 10.33.0
- **Rust** toolchain with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`) for the shared edit kernel
- **Google Chrome or Chromium** (falls back to Microsoft Edge when unavailable; override with `MH_BROWSER_PATH`)
- Windows native builds require Visual Studio C++ Build Tools and the Windows SDK

Release targets are macOS (Apple Silicon and Intel), Windows 10/11 x64, and Ubuntu 24.04 (x64 / Arm64).

macOS and Windows release packages bundle standalone **GPL** FFmpeg/ffprobe binaries (`GPL-2.0-or-later`, built with `libx264` and `libx265`), with corresponding upstream sources, licenses, and rebuild scripts shipped under `licenses/media`. Linux uses system FFmpeg (`sudo apt install ffmpeg`). Override executables on any platform with `MH_FFMPEG` and `MH_FFPROBE`. ProRes export requires FFmpeg 7+.

PNG, APNG, PNG sequences (ZIP), and 48 kHz / 24-bit stereo WAV mixes do not require FFmpeg.

```sh
pnpm install --frozen-lockfile
pnpm check:pr --dry-run
pnpm check:pr
```

Common workspace commands:

- `pnpm build` — Build shared packages, the WASM edit kernel, and the development native CLI.
- `pnpm check:pr` — Run scoped builds, typechecks, and tests for changed modules and dependents (same entry point used by PR CI; see [CONTRIBUTING.md](CONTRIBUTING.md)).
- `pnpm check` — Run full workspace build, typecheck, unit tests, standalone SDK smoke test, and release rule checks.
- `pnpm check --browser` — Include interactive browser verification for authoring, editing, live reload, and Checkpoints.
- `pnpm check --capture` — Include end-to-end PNG/MP4 export, cancellation, and recovery verification.
- `pnpm release:cli:npm --candidate --out .tmp/mh-candidate` — Assemble a local npm release candidate for the current platform without publishing.

Temporary files, logs, and local verification projects go under `.tmp/` (Git-ignored). Tasks are coordinated by Turbo; see `pnpm check --dry-run` for execution order.

### Running the Local Source Build

```sh
pnpm build
products/cli/target/debug/MotionHarness new .tmp/demo --type pro --sdk "file:$(pwd)/products/sdk"
products/cli/target/debug/MotionHarness open .tmp/demo
```

Set `MH_BROWSER_PATH` to pick an explicit browser binary or command on `PATH` (invalid explicit paths fail fast rather than silently falling back). Proxy environments can configure standard `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` or `CARGO_HTTP_PROXY`.

## Telemetry

Source builds do **not** collect or upload telemetry unless `MH_TELEMETRY_ENDPOINT` is explicitly configured. Distributed releases configured with a telemetry endpoint enable anonymous usage telemetry by default and show a one-time notice on first use.

Disable telemetry permanently at any time with `mh telemetry disable` (or toggle it in local Studio settings), or per process with `MH_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or `MH_TELEMETRY_ENDPOINT=""`. See [docs/telemetry.md](docs/telemetry.md) for exact event fields and retention details.

## Repository Structure

| Path | Responsibility |
| --- | --- |
| `products/sdk` | Public Standard scene types, Pro React component contracts, and unified seconds-based motion APIs (`MIT`) |
| `products/cli` | Native Rust CLI, local daemon, project persistence/history/packaging, and export pipeline (`GPL-3.0-only`) |
| `packages/edit-kernel` | Shared Rust editing and validation kernel compiled into both the native CLI and browser WASM (`GPL-3.0-only`) |
| `packages/core` | Instance evaluation, keyframes, migrations, frame readiness, audio time mapping, and resource lifecycle |
| `packages/studio` | Interactive Studio editor UI and shared template community views |
| `packages/ui` | Shared React UI controls, themes, and glass/surface visual system |
| `packages/builder` | TSX/Vite build tooling and browser declaration discovery |
| `packages/project-format` | Working project archive format, ZIP path safety, and integrity validation |
| `packages/bridge/davinci` | Optional DaVinci Resolve integration (`@motionharness/bridge-davinci`) |
| `packages/renderer` | Separately maintained browser Element Capture / Canvas / WebCodecs renderer (excluded from native CLI releases) |

The SDK, npm CLI, platform CLI packages, Rust CLI, and DaVinci bridge share one public release version sequence. Tagged releases trigger cross-platform CI builds and OIDC npm publication; see [docs/release-ci.md](docs/release-ci.md).

## Contributing & Security

- Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before participating or opening a pull request.
- Report bugs and feature requests using the repository's GitHub Issue forms.
- Report security vulnerabilities privately following [SECURITY.md](SECURITY.md).
- Release history is tracked in [CHANGELOG.md](CHANGELOG.md).
