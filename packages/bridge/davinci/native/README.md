# Native menu, compact window and sidebar

The macOS distribution includes the fixed Resolve menu, `MotionHarnessBridge` compact AppKit window, and `HotionHarness.ofx.bundle` sidebar entry. It provides source-owned Edit, Update, Status and More through the public `mh bridge davinci` commands. Closing a window does not remove the association; sidebar actions reopen their corresponding views and the fixed menu provides selected-clip Edit and Update fallback. The native component contains no editor, browser, animation runtime, renderer, encoder, or MCP server.

## Build

Run from the repository root on macOS with the standard Apple command-line build tools:

```sh
node packages/bridge/davinci/native/build.mjs
```

The default build creates universal arm64/x86_64 `MotionHarnessBridge.app`, `HotionHarness.ofx.bundle`, and the directory-permission helper `MotionHarnessInstall` under `.tmp/bridge-davinci/native/build`. It runs focused management-state, pixel-copy and target-routing checks. Only the OpenFX 1.4 headers are required. `MH_OFX_SDK` (or legacy alias `HOTION_OFX_SDK`) selects a directory containing `OpenFX-1.4/include`; local builds default to Resolve's installed SDK. CI uses the official OpenFX repository at commit `a35599143c1b9b3b3e0c66eceaec7a3fd1b5c3e8`, without installing Resolve. SDK implementations and sample binaries are not redistributed; the header license ships as `OPENFX_LICENSE`.

The component's `package` command builds these resources automatically. Set `MH_BRIDGE_NATIVE_BUILD` to a complete existing output to reuse it. Missing native resources stop packaging; no incomplete menu-only distribution is emitted. The old `--experimental-ofx` argument remains accepted for compatibility and no longer changes build or package contents. End users install the prebuilt package and do not need the SDK or compiler.

The OFX exposes “编辑 MotionHarness 工程”, “更新此素材”, “查看状态”, “更多…” and “修复连接”. Each media action reads the effect's host-provided source-video path; the CLI verifies its unique catalog binding, current Resolve project, media-pool identity and association metadata. It never falls back to global selection or copied hidden IDs. Edit and Update act directly with a lightweight status panel; More opens source-owned maintenance without duplicate Edit/Update controls. The filter advertises identity and copies RGBA bytes when rendering; render callbacks do no file, process, network, task or UI work.

Build output includes a bare `MotionHarnessBridge` for protocol tests and a standard `MotionHarnessBridge.app` for distribution. The app has a stable bundle identifier and `LSUIElement=true`; the installer points native entry configuration at its executable. Older packages with only the bare helper remain supported.

`mh bridge davinci install` installs all native components together. The installer owns the bundle's placement and removal. The standard macOS OFX directory is `/Library/OFX/Plugins`. The permission helper requests macOS administrator authorization when this system location needs preparation; a cancelled or failed installation is reported as incomplete. Users save their project and restart Resolve to load the plugin. Installation does not attach it to timeline clips.

## Command configuration

The installer writes `~/Library/Application Support/Hotion Harness/bridge/davinci/native-entry.json`:

```json
{
  "schemaVersion": 1,
  "ofxSourceProtocol": 1,
  "ofxManagementProtocol": 1,
  "ofxSelectionReviewProtocol": 1,
  "cliPath": "/absolute/path/to/mh",
  "cliLauncher": {"executable": "/absolute/path/to/node", "script": "/absolute/path/to/@motionharness/cli/bin/mh"},
  "statusExecutable": "/absolute/path/to/MotionHarnessBridge.app/Contents/MacOS/MotionHarnessBridge",
  "bridgeDirectory": "/absolute/path/to/optional-components",
  "workspace": "/absolute/path/to/bridge-workspace",
  "tools": {"node": "/absolute/path/to/node", "ffmpeg": "/absolute/path/to/ffmpeg", "ffprobe": "/absolute/path/to/ffprobe"},
  "toolDirectories": ["/absolute/path/to"]
}
```

`MH_DAVINCI_NATIVE_CONFIG` may name an alternative absolute configuration path. A project can store a binding ID, but cannot choose the executable. The worker uses `posix_spawn` with separate arguments and a JSON request. It never invokes a shell. `bridgeDirectory` becomes `MH_BRIDGE_DIR` only in the child process. Only the configured absolute paths for Node, pnpm, FFmpeg, and ffprobe may contribute tool directories to the child's `PATH`; encoder paths also set `MH_FFMPEG` and `MH_FFPROBE`. The configuration does not serialize the user's environment or credentials.

The menu snapshots one selected video through the supported scripting API, excluding its linked audio selection. It records the binding and project/media/source/artifact identities before launching a child. The CLI verifies these against its catalog. No or multiple selected videos, missing metadata on a direct edit/update action, or a selection change during the read produces a visible error. Sidebar More can inspect missing metadata against the unique local record and remains available when the source directory is missing. The OFX reads Resolve’s `OfxImageEffectPropSrcFilePath` property on each button click and sends `ofxSource: {path}` under `ofxSourceProtocol: 1`. Edit, Update and Status resolve that path against the catalog and the active project's unique media-pool identity and metadata. No copied binding parameter or later global selection is trusted. Each new binding has a stable playback path; immutable artifacts remain history. Old version-directory bindings migrate on their next update; stale pre-migration OFX instances fail closed and must be reopened or reattached. Update explicitly covers all references to that media. A nonactivating status panel reports checking, progress and terminal outcomes, and coalesces repeat clicks for the same source.

Opening the inspector and clicking an action check local connection files, without starting a CLI process or scanning media. Missing configuration, helper or CLI produces an immediate sidebar message. npm installations record the stable public launcher: each action resolves the current platform binary, including after an upgrade moves it. Direct native installations retain their explicit binary path. “修复连接” refreshes the owned CLI/tool configuration under the installation lock and checks Resolve connectivity, without reinstalling OFX, restarting Resolve or changing media associations. Missing or damaged component resources still require `mh bridge davinci install`.

Only an explicit menu, sidebar, or window action starts a command. Further clicks while that request is running reveal the existing status window. In the OFX, the callback immediately acknowledges and returns; its background worker owns no OFX handles. Closing that effect cancels its request process, while a task already accepted by the CLI remains owned by the CLI.

## Small status window

`MotionHarnessBridge` is a separate AppKit process. Its nonactivating panel shows pending state immediately, then reads accepted task stages through the public CLI's local catalog operation. It updates its own UI on the main queue; it never writes OFX parameters. It uses no web view, animation runtime, or background bridge service.

```sh
MotionHarnessBridge --config /absolute/path/to/native-entry.json --action update --request '{"bindingId":"..."}'
```

The helper also accepts `edit`, `status`, `task`, and `repair`. It polls only while its task is active, with a 500 ms pause between reads. Structured failures remain visible until dismissed. Successful requests show completion before closing. Closing a pending panel hides it and leaves the accepted task running; clicking the same entry again reveals that panel. A local lock keyed by operation, workspace, and target identity coalesces repeated requests. Selection-review windows use the transient OFX instance UUID; fixed menu windows use their captured native target. Those lock keys do not authorize media changes. Connection and binding states remain distinct from accepted or completed tasks. Both stdout and stderr are bounded, and the command deadline covers process exit even after its output pipes close.

The sidebar **更多…** action opens the helper with `--action manage`, fixes its own source path and media identity, and inspects it through `mh bridge davinci entry inspect`. It remains available when the source directory or native association metadata is missing. Conflicting or malformed metadata is rejected, not treated as absent. A read-only refresh preserves project, media, binding, source and path while obtaining the current artifact version; preparations pin that version again before mutation.

The maintenance view offers applied historical versions, independent copies, source relocation, association repair and task status. It has no duplicate Edit or Update controls. Restore and repair operate on the media identity without requiring a selected timeline item. An independent copy requires an explicit occurrence; when there are several, the user chooses the timeline, track and position. Directory pickers appear only after choosing a directory operation. The public `entry prepare` command supplies confirmation text, scope, fingerprints and an idempotency key for the existing restore, duplicate or relink operation.

History excludes renders never confirmed as applied. Recovery checks the original task before explicit resumption, including any other targets already in that task. Lost relocation acknowledgements reuse the same confirmed request and key. The view remains pinned after completion. Ordinary status panels do not activate themselves; maintenance windows accept keyboard interaction after a user click. The old selected-clip management menu is removed on upgrade only if owned and unmodified; Edit and Update menus remain as fallback.

`native/build.mjs` also runs the window-free management state tests. `tests/status_protocol.py` covers the executable protocol with a substitute CLI, and `tests/menu_selection.py` covers the documented selection API and installation environment. These tests and self-rendered AppKit views do not establish a real Resolve menu click, native directory-picker interaction, or automatic effect attachment.

Menu scripts require the installed helper so asynchronous CLI errors remain visible. An incomplete installation reports a repair error before launching an action. The `--headless` mode exercises the same request and task-state handling without opening a window and is intended for protocol checks.

## Host acceptance boundaries

Keep host acceptance focused on the bridge: open the correct captured source, update it once after a simple speed change, and verify the sidebar still opens the same source. Native editing features such as curve editors do not need a separate regression campaign. Installation checks establish resource presence and configuration; they do not establish an actual Resolve button click. Per-run observations and logs belong in local validation records or task reports.

## Current limits

- Resolve OTIO exports can omit Edit-page OFX filters. A successful structural update check covers the fields exposed by the public APIs, not a complete native effect-stack inventory. Sidebar controls need a separate check after relinking; an empty unsupported list does not prove the absence of other filters.

- Automatic sidebar attachment and restoration of a removed filter are outside the current scope. Users optionally add the filter through the illustrated Effects Library steps; no new attachment experiments are part of this delivery.
- Legacy version-directory media can retain stale host paths until the effect is reopened after migration. New playback paths remain fixed. Paused previews may need playback, and frozen frames may retain old images; updates are allowed with a single secondary-text hint. Native update guards remain conservative for unknown enabled effects exposed by public readback; do not allow the bridge filter solely by its display name.
- The OpenFX parameter contract does not allow arbitrary background writes to inspector values. Completed inspector responses are consumed on the next permitted host interaction; live progress belongs to the status panel. Natural AppKit draw callbacks can be measured, but they do not establish WindowServer presentation time or latency from a Resolve button click.
- The menu template provides Edit and Update fallback launch points. The sidebar More button opens source-owned maintenance; the obsolete selected-clip management menu is removed on upgrade when unmodified. The macOS status helper must be included in a distribution that advertises these launch points.

See [the entry design](../../../../docs/design/bridge-davinci-entry.md) for the native attachment boundary and the restore contract.
