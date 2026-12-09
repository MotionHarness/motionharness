# Single-binary CLI distribution

Supported targets are macOS arm64 (Apple Silicon), macOS x64 (Intel), Windows 10/11 x64, and Ubuntu 24.04 x64 or arm64. The destination environment
provides Node.js 22.15+ and Chrome/Chromium. pnpm 10 or later is needed only when
installing project dependencies. The executable contains the Rust daemon
and embeds prebuilt static Studio/Home/Hub shells and the native Rust scene builder (`mh-scene-builder`). macOS and Windows also embed standalone GPL FFmpeg/ffprobe (GPL-2.0-or-later with libx264 and libx265).
Linux uses FFmpeg/ffprobe on PATH. CDP uses chromiumoxide.

Builds have no default service addresses. Set `MH_TELEMETRY_ENDPOINT` to an
HTTPS ingestion URL to enable uploads; an unset or empty value disables them.
Set `MH_API_BASE_URL` for account and Hub commands, and `MH_COMMUNITY_CONFIG_URL`
for Studio's remote community configuration. Official release builds receive
these values from GitHub repository variables. The telemetry endpoint is
embedded in the native binary. The Rust
uploader can send native-only command events before Node or runtime extraction
is available. Release self-checks disable uploads and use an isolated queue.

Snapshots include `release_channel`: `development` for development/candidate
builds and `stable` for public releases. The release builder embeds the same
channel in Rust and Node; runtime endpoint overrides do not change the channel.
Older snapshots without this field remain unclassified, rather than being
assumed to be stable.

```sh
pnpm release:cli:npm --candidate --out .tmp/mh-release
```

Authentication is compiled in by default. Add `--no-auth` to either
`pnpm release:cli` or `pnpm release:cli:npm` when producing a private build that
intentionally omits account features. Runtime environment variables cannot
re-enable it. The embedded resource manifest and build report record
`authEnabled`; native development builds use `cargo build --no-default-features`.
Official `ci-release.mjs build` runs with authentication enabled, so public
releases include `mh auth`, `mh hub` and the Studio community and publishing
entries. For example:

```sh
pnpm release:cli --candidate --no-auth --out .tmp/mh-release-no-auth
```

Use new output/proof directories. Candidate mode packages the current SDK tarball
and new projects keep it under vendor/ with a relative dependency. No public npm
publication is performed. Public builds use the local workspace SDK and can be
built before publishing it to npm; CLI, SDK and npm platform package versions must
match. Do not publish a candidate as an existing public version.

## Isolated candidate builds

When the working tree may be edited concurrently, use the snapshot entrypoint:

```sh
node scripts/build-candidate.mjs --out .tmp/candidate-<unique-id>
```

It freezes tracked modifications and deletions plus non-ignored new files, then
builds the native candidate from a separate copy. Changes during copying reject
the snapshot; later edits to the original workspace do not affect it. Neither
`git archive HEAD` nor a clean checkout includes all of this work.

The output contains `source/` (frozen input), `source-manifest.json` (commit, dirty
state and content/mode hashes), `build/` (independent Git root and dependency
installation), `cache/`, and `native/` (the existing release builder's executable
and build report). No dependency tree, Cargo target, media build directory or
Turbo cache is linked to the original workspace. Rust toolchains and the Cargo
registry download cache may still be shared. The first isolated build may need
network access and a full media rebuild; it uses the usual release prerequisites.

The wrapper verifies the source before and after the build and writes
`candidate.json` only after success and binary hash verification. If a generator
changes tracked source or adds non-ignored source, update those files in the
working tree and freeze again. A failed attempt is retained under `.tmp/` for
diagnosis and cannot be overwritten or resumed. Nothing is published or installed
globally; ZIP assembly and product acceptance remain separate steps.

To freeze now and build that version later:

```sh
node scripts/build-candidate.mjs --out .tmp/candidate-<unique-id> --prepare-only
node scripts/build-candidate.mjs --build .tmp/candidate-<unique-id>
node scripts/build-candidate.mjs --verify .tmp/candidate-<unique-id>
```

`--verify` checks the frozen/build source, not the current main workspace. Keep
the manifest and `candidate.json` with the test package so an A/B run can identify
the exact source and executable it used. Historical experiment folders are not
updated by this command.

## Build prerequisites and verification

The media build requires CMake, Ninja, Meson and a native C/C++ toolchain; see
[the source recipe](media/README.md). All media source archives and rebuild
materials accompany the tools under `licenses/media` in the embedded payload.
`MH_FFMPEG` and `MH_FFPROBE` can select compatible replacements. On Linux, install
system FFmpeg and ffprobe before media validation (`sudo apt install ffmpeg` on Ubuntu).

The output contains the executable, SHA-256 checksum and build-report.json. Only
the executable is needed at runtime. Copy it to a directory on PATH as `mh` and
run `mh doctor`. The first invocation validates and extracts the immutable host
payload into its versioned cache. User project source is compiled anew; this
installation cache is not a project compilation cache.

The verification journey uses isolated directories under `.tmp/`: initialize, install,
start Studio, edit, create/restore Checkpoints, preview, capture PNG and MP4,
package current work, open into another directory and continue editing.

`pnpm --filter @motionharness/cli test:release` checks dependency copying, payload/path
integrity, package manifests and npm wrapper behavior. Native tests also cover
concurrent extraction, interruption, corrupt archives and cache validation.

The existing npm wrapper channel uses the same binary; its packaging tools do
not publish automatically. Its Node entry verifies the platform package version.
By default, npm releases include all supported platforms. To publish only one
platform, select it explicitly on a matching machine:

```sh
# macOS arm64 only, on an Apple Silicon Mac
pnpm release:cli:npm --platforms darwin-arm64 --out .tmp/mh-release-mac

# macOS x64 only, on an Intel Mac
pnpm release:cli:npm --platforms darwin-x64 --out .tmp/mh-release-mac-intel

# Windows x64 only, on Windows x64
pnpm release:cli:npm --platforms win32-x64 --out .tmp/mh-release-windows

# Linux x64 only, on Ubuntu 24.04 x64
pnpm release:cli:npm --platforms linux-x64 --out .tmp/mh-release-linux

# Linux arm64 only, on Ubuntu 24.04 arm64
pnpm release:cli:npm --platforms linux-arm64 --out .tmp/mh-release-linux-arm64
```

`--platforms` accepts a comma-separated selection of `darwin-arm64`,
`darwin-x64`, `win32-x64`, `linux-x64` and `linux-arm64`; omitting it selects all five. The current build platform must be included.
This selects the npm release's supported platforms, without cross-compiling or
changing `pnpm release:cli`, which always builds only the host binary.
The entry package declares only the selected platform dependencies and restricts
installation to their operating systems and CPUs. `npm-report.json` records the
selection in `releasePlatforms`. A single-platform release needs only its native
platform tarball followed by the entry tarball, so one matching machine suffices.

For a multi-platform release, build the same revision and version on each selected
platform with the same `--platforms` selection, collect their reviewed platform
tarballs, and publish them before publishing the shared entry package once.
Each generated `PUBLISH.md` lists the selected packages in that complete order.
The selection belongs to the whole version: once its entry package is published,
adding another platform requires a new version. Omitted platforms can keep using
older versions that include them; a single-platform `latest` cannot be installed
or used to update on an omitted platform. Never mix differently selected entry
packages for the same version.

On macOS and Linux, experimental `process.execve()` replaces Node; an unavailable API is an
upgrade error. On Windows, Node waits for `MotionHarness.exe`. Windows artifacts are audited
as PE x64, Linux artifacts as ELF x64 or arm64, and macOS artifacts as Mach-O for their declared architecture. Windows updates copy a Node helper
outside the npm installation and await installation/version verification after
the old executable exits. `mh open` returns a URL and exits; project sessions
share a per-user background daemon. Background command sessions without a Studio page are released when the command finishes or after five idle minutes, while interactive Studio sessions keep a 30-minute reconnect grace. An empty daemon exits after 10 minutes. Close a session with `mh close <directory>`
or stop all sessions with `mh daemon stop`.

Windows validation uses `release/windows.test.mjs` and the targeted native tests.
Builds require the MSVC C++ toolchain and Windows SDK. npm's generated CMD shim
does not handle an `&` in the installation prefix; use a prefix without that
character. Project paths can contain `&`, Chinese characters and spaces.

The React architecture intentionally removes old
MHC, custom-node and agent-relay commands. The static Web page directs users to
local Studio and is not a second project compiler.
