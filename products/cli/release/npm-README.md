# MotionHarness CLI

Install the CLI with npm on macOS (Apple Silicon or Intel), Windows 10/11 x64,
or Ubuntu 24.04 (x64 / Arm64):

Some versions are published for only one platform. Install a version that includes
your platform; if `latest` omits it, select an older compatible version explicitly
with `npm install -g @motionharness/cli@<version>`.

```sh
npm install -g @motionharness/cli
mh doctor
mh new ./my-project
mh open ./my-project
```

Or run without a global installation:

```sh
npx @motionharness/cli --help
```

The CLI requires Node.js 22.15+ (x64 Node.js on Intel Macs). Projects that need dependencies installed also
require pnpm 10 or later. Preview and export start with managed CEF by default. Set `MH_CEF_RUNTIME_DIR` to use a local copy. `mh doctor` reports the initial engine. A new
Pro project needs registry access to its matching `@motionharness/sdk` and other
dependencies. Run `mh skill` for the authoring and Agent guide.

If CEF lacks H.264 support and a project uses local H.264 MP4 footage, MotionHarness switches that session to a compatible Chromium browser for validation, preview and export. `mh open` reports the reason and source in `renderEngineFallback`. The same compatibility check applies to `mh preview --file ... --check-playback`. If set, `MH_BROWSER_PATH` is authoritative. Otherwise the CLI tries cached Chrome Headless Shell, a system Chrome/Chromium/Edge installation, then a verified Headless Shell download. Set `MH_BROWSER_AUTO_DOWNLOAD=0` to disable that download. Set `MH_RENDER_ENGINE=cef` or `chromium` before starting the daemon to pin the engine. `mh render --engine` applies only to the current export.

Use `mh render ./clip.wav --project ./my-project` to export the audio mix, or
`mh render ./frames.zip --project ./my-project` for a numbered PNG sequence.
The macOS and Windows packages include standalone GPL FFmpeg and ffprobe (GPL-2.0-or-later with libx264 and libx265),
extracted automatically on first use. Corresponding
sources, licenses and the rebuild recipe are included under licenses/media in
the runtime resource directory reported by mh doctor. On Ubuntu, install
the system tools with `sudo apt install ffmpeg`. ProRes requires FFmpeg 7+;
use `MH_FFMPEG` and `MH_FFPROBE` to select compatible alternatives. PNG, APNG, PNG sequences and WAV use native
writers. Studio also offers MP4
(H.264 or HEVC), ProRes MOV, GIF and WebP when the host supports the encoder.

For automatic AI marker delivery, ask your Agent to explain the feature and run
`mh hook install --agent codex` (or `claude-code` / `kimi-code` for that Agent).
Each new user message can then include the current MotionHarness project's pending markers
and layer deletion requests. This does not start conversations. Complete any
platform trust or session-reload step reported by the command. Studio shows
configuration status and an off switch; reinstalling preserves a previous opt-out.

`@motionharness/cli` provides the `mh` command and selects an exactly matching
platform package. `@motionharness/cli-darwin-arm64` and
`@motionharness/cli-darwin-x64`, `@motionharness/cli-linux-x64` and
`@motionharness/cli-linux-arm64` contain `MotionHarness`;
`@motionharness/cli-win32-x64` contains `MotionHarness.exe`. The native process uses
this full product name; the command remains `mh`. Install the main package
for the command. The Linux packages target x64 and Arm64 with glibc. Keep optional dependencies enabled. Installation also works with
`--ignore-scripts`; run `mh studio home` to open Studio and start the guide. The postinstall hook can open Studio on desktop installs and does not download another binary.

For installations predating this native filename, update with
`npm install -g @motionharness/cli@latest --include=optional`.

The npm command verifies the platform package and its version. On macOS and Linux it uses
experimental `process.execve()` to replace Node with Rust; unavailable API support
produces an upgrade prompt. On Windows it starts and waits for `MotionHarness.exe`, preserving
arguments, stdin/stdout/stderr and exit status.
`mh open [directory]` returns `urls` (loopback first, then candidate network URLs) and exits.
It enables network access for the entire Studio service, not just the named project.
Use `mh open --local-only` to disable network access for all projects without restarting the daemon;
a later plain `mh open` enables it again. Other commands do not enable it implicitly.
Anyone who can reach the network port can use Studio; use it only on a trusted network.
If a firewall is configured, Standard preview also needs the returned `networkPreviewPort`.
The CLI's daemon management stays on loopback. Scripts that read `url` from `mh open` should switch to `urls[0]`.
When upgrading from an older version that returns `url`, close the projects and run `mh update` from
a terminal; that version's Studio update worker cannot reopen projects using the new receipt.
Project commands default to
the current working directory (`--project` selects another) and start sessions
on demand. Normal opening/editing commands automatically open or reuse Studio
once per working round, initially paused, without waiting for its connection. A
round ends after 30 minutes without commands or Studio activity, and its first
command receipt includes the project's stable Studio link as `studio.url`. `preview`,
`render` and `render plan` stay in the background even on first preparation; a
later normal command can still open Studio once. Use `mh open` to present a new
runnable project. The interactive Studio shows Quick Start once when the first
project's preview is ready. Edits and exports keep the
user's page open and do not reopen a tab closed during the round. Set `MH_NO_BROWSER=1` for batch
or server use. `mh open --browser` explicitly reopens or reuses Studio and waits
for its connection, even with automatic opening disabled. If the browser fails
to launch or connect, the explicit command exits nonzero and includes the Studio
URL in its error report so it can be opened directly. Automatic browser launch
failure does not fail project preparation. If local network permission is
denied, `mh open` reports a command to open the same project from your terminal.
`mh status` and `mh close` inspect or release the current project; `mh daemon
status` lists all projects and `mh daemon stop` explicitly stops everything.
`inspect`, `preview` and `render` release their session when they finish unless a Studio page is open, reconnecting or loading; other background sessions close after five idle minutes without connected Studios or running work. An interactive Studio session keeps its 30-minute reconnect grace.
An empty daemon exits after 10 minutes. Busy projects and failed saves prevent
normal close/reclamation. Node runs only for transient build/dependency tasks;
Chrome automation uses Rust chromiumoxide.
Keep the user's Studio open after creation; `close` and `daemon stop` are explicit
management commands, not routine creation cleanup.

Routine verification uses background project frames and, when necessary, short
clips or WAV mixes. Read clips/audio with capable tools without playing through
the user's Studio or speakers. Report viewed frames, analyzed audio and actual
motion review/listening separately; metadata, nonzero levels and successful play
commands do not establish perceptual quality. Use Studio controls only for requested
viewing/interaction or Studio-specific diagnostics, preserving later user actions.

The binary embeds MotionHarness's fixed runtime resources. On first use these expand into
`~/Library/Caches/mh/runtime/<payload-sha256>/` on macOS or
`%LOCALAPPDATA%\mh\cache-v2\runtime\<payload-sha256>\` on Windows. Windows authentication
and daemon state use separate `auth` and `daemon` directories under `%LOCALAPPDATA%\mh`.
These directories require current-user ownership and private ACLs, with no reparse
points. `MH_CACHE_DIR` can select an
absolute private writable base; `mh doctor` reports the resource location.
When an agent sandbox denies writes to the default cache or daemon directory and no
override is set, MotionHarness uses a private `mh-<uid>` directory (`%TEMP%\mh` on
Windows) under the process temporary directory for that run and says so on stderr.
Settings, credentials and telemetry choices never move. On Windows the daemon leaves the
caller's Job when the Job allows it, so it survives the command that started it.

`mh doctor` checks state directories, loopback networking, an actual Chrome page load,
encoders and internet reachability. Its `status` is `ready` (exit 0), `install-broken`
(exit 1) or `environment-blocked` (exit 3, usually an agent sandbox); `capabilities`
names what each check blocks; when not ready, `next` tells an agent in one sentence what
is wrong and what to do, including how to allow it.
The new Windows default leaves the old `%LOCALAPPDATA%\mh\cache` in place, so a
cache created with the wrong owner by an earlier CLI does not block startup.
A damaged cache is an error: stop processes using the affected hash, remove only
that hash directory and retry.

## Storage and removal

Use **Project menu → Studio settings → Storage** in local Studio or run
`mh cache status` for managed cache paths, logical file sizes and reclaimable bytes.
Physical disk savings depend on shared files and compression. The daemon cleans
unused caches at startup. Run `mh cache clean` to do this manually. This keeps
the current runtime and one recent earlier runtime, current engines, active
resources, the staged update and the last rollback copy.

Close projects and wait for exports before using these commands. Each asks for
confirmation. For unattended use, pass `--yes` after reviewing the scope.

- `mh cache clean --all` also clears current resources and the staged update.
  The next session may need to download rendering tools again.
- `mh uninstall` removes the verified global npm installation, managed caches
  and its update backup. It keeps personal settings and credentials.
- `mh uninstall --purge` also removes local preferences, authentication and
  telemetry data shared across installations.

Direct `npm uninstall -g @motionharness/cli` leaves external caches on disk.
For other installations use the original package manager. Cleanup does not
remove project files. In Studio Home, removing a recent entry keeps its folder.
Moving a project to Trash moves the entire folder after confirmation and
leaves external media and exports outside the folder in place.

New installations have usage statistics off. When the user allows collection
and a telemetry endpoint is configured, the CLI and Studio collect command and run outcomes, Studio control clicks
and keys outside text editors, versions, system details, and the coding agent
when identifiable. An installation uses a random local ID. Source code,
projects, assets, paths, command arguments, and typed text are not uploaded. A
bounded local queue retries failed uploads without changing command output or
exit status.

Choose whether to allow usage statistics when starting the Studio tutorial.
You can also use `mh telemetry enable`, `mh telemetry disable`, or local Studio settings. CLI and Studio share this persistent preference,
stopping collection/uploads and clearing queued events. You can also check the
active setting with `mh telemetry status`, or disable uploads per process with
`MH_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or `MH_TELEMETRY_ENDPOINT=""`.
Full field and retention details are documented in
[docs/telemetry.md](https://github.com/MotionHarness/motionharness/blob/main/docs/telemetry.md).

## Updates

Studio also offers **Software update** directly beside the project dropdown.
Automatic checks and background preparation are enabled by default, with a
12-hour check interval. A visible **Update available** button opens release
changes, preferences and **Update and reopen**. The host prepares all connected
views, waits for confirmed writes and preserves their playheads, selections and
view positions. Exports, builds, unfinished drafts and failed saves postpone
installation. Installed DaVinci components must remain compatible.

Studio installs a verified, complete npm release through a separate updater.
It keeps the previous installation until executable/runtime checks and project
reopening succeed, and restores it on handled installation or startup failures.
**Install automatically after all project sessions end** is optional and off by
default. This setting requires automatic checks and downloads. SDK dependencies
and project lockfiles are not upgraded. Non-global or other package-manager
installations use their original update commands. Updates do not elevate privileges.

Settings and prepared releases live in the installation-specific `mh/updates`
user data directory; `MH_SOFTWARE_UPDATE_DIR` overrides its absolute base.
The previous installation and a replacement journal are retained for recovery.
Forced process termination or power loss during directory replacement may
require reinstalling with the original package manager; project files are retained.
The explicit terminal command below retains its existing npm installation flow.

```sh
mh update --check             # Query latest without installing
mh update                    # Upgrade a confirmed npm global installation
mh update --check --output-format json      # Structured result for scripts
mh update --timeout-seconds 300
```

The npm launcher queries the configured npm registry in global mode (including
user/global npm configuration and environment settings, excluding project
`.npmrc`). It compares semantic versions against `latest`, never downgrades, and
installs the exact checked version with its matching platform package. Automatic
installation requires the current package to be directly inside the active npm
global root with a matching prefix; linked packages and detected pnpm/yarn layouts
are excluded. If a different Node/npm installation is active, switch back to the
one that owns MotionHarness. Project-local, npx and other package-manager installs receive
manual instructions. Standalone binaries must be replaced manually.

Close active sessions and finish exports before updating. Idle daemons stop
normally. On Windows a helper outside the npm installation waits for the original
exe to exit before installation; the wrapper waits for the final result.
Updates retain the npm prefix, enable optional dependencies and disable install
scripts. Success means the entry package, platform package and native executable
all report the requested version. No administrator escalation is attempted. npm
installation is not an atomic transaction: errors, interruption or timeout can
leave an incomplete installation; follow the reported reinstall instruction.
Concurrent updates to the same installation wait for a lock within the timeout.
A stale lock error names the file to remove after confirming no update is running.
The next daemon startup collects unused runtime versions.

Ordinary interactive commands check in parallel at most once every **12 hours**,
with a three-second limit. Checks stop when the command exits. Notices go to
stderr and show the current/latest versions. Network or cache failures are silent
and do not change the command's result. Checks are disabled for non-interactive
runs, CI, default JSON output, help and version output. Set `MH_NO_UPDATE_NOTIFIER=1` to opt
out. Attempts and results are cached separately under `mh/updates` in the user's
cache directory (macOS: `~/Library/Caches/mh`, Windows: `%LOCALAPPDATA%\mh\cache`,
or absolute `XDG_CACHE_HOME` with an `mh` subdirectory).

Explicit `update --check` bypasses that cache and reports registry errors. Its
successful exit status is 0 even when an update is available. Default JSON output returns
`ok`, `currentVersion`, `latestVersion`, `updateAvailable` and `updated`; successful
installation additionally includes `installedVersion`. Errors and unsupported
installation attempts exit nonzero; npm logs never mix into JSON stdout.

## License

`@motionharness/cli` and its platform binaries are licensed under [GPL-3.0-only](https://github.com/MotionHarness/motionharness/blob/main/products/cli/LICENSE).
Bundled macOS and Windows FFmpeg/ffprobe binaries are licensed under GPL-2.0-or-later, with corresponding sources and rebuild scripts included under `licenses/media`.
See `LICENSE` and `NOTICE` in the package for details.
