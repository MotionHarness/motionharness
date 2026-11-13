# DaVinci bridge entry and native update boundary

The timeline asset is an ordinary, complete rendered video. The source remains editable in MotionHarness. The macOS component installs the bridge, fixed Resolve menu, compact native windows, and thin OFX sidebar together. Users optionally add the filter from the Effects Library using the illustrated guide. Automatic attachment and automatic restoration of a removed filter are outside the current scope. Removing the filter does not remove the source association or prevent ordinary video playback and editing.

## Source-owned sidebar actions

The sidebar provides **编辑 MotionHarness 工程**, **更新此素材**, **查看状态**, and **更多…**. On each click, the permitted native callback reads the effect instance's host-provided `kOfxImageEffectPropSrcFilePath` and sends `ofxSource: {path}` to the installed helper. It never uses the current timeline selection or a copied hidden binding ID to choose the target. Background workers never access OFX handles.

The CLI resolves the canonical path against the catalog and verifies the current Resolve project, unique media-pool item and third-party association metadata. Missing reads, ambiguous matches, historical paths and conflicting identities stop the request; a selected clip is never a fallback. Copying the effect from A to B must resolve B's own source or fail, never operate on A through copied parameters.

Edit opens the source in Studio. Update fixes the verified target and invokes the existing update operation without requiring a management-window confirmation. It affects all references to that media-pool item in the current Resolve project. Status reports the same source's state. A nonactivating status panel immediately shows checking, task progress and completion or failure. Repeat clicks reuse the pending request; closing the panel leaves an accepted task running.

The native configuration uses `ofxSourceProtocol: 1` for source-owned actions and `ofxManagementProtocol: 1` for More. Legacy selection-review requests remain compatible during upgrades; their protocol is not the current sidebar's target-selection mechanism.

## More and menu fallback

More fixes the same source-owned media identity and opens a maintenance window for applied history, source relocation, association repair, independent copies and task recovery. It does not repeat the sidebar's Edit and Update buttons. Source relocation remains accessible when the source directory is missing. Absent association metadata can be inspected against a unique local record for explicit repair; malformed or foreign metadata is not treated as absent. These management-only allowances do not relax direct Edit or Update checks.

A fixed source-owned target contains project scope, media-pool identity, binding, source and media path. Media-level maintenance does not require a timeline selection. When an independent copy needs a specific timeline occurrence and several exist, the user chooses that occurrence explicitly. Later global selection changes do not redirect an open window. Low-frequency mutations retain their preparation and confirmation flow.

The fixed menu at **工作区 → 脚本 → Utility → MotionHarness 桥接组件** provides **编辑工程** and **更新到达芬奇** for clips without a sidebar. Menu actions capture and verify one selected ordinary video, ignoring linked audio. The obsolete **管理所选片段** menu is removed on upgrade only when owned and unmodified. Closing a window does not erase the association; invoke the corresponding sidebar or menu action again.

## Complete macOS installation

`mh bridge davinci install` installs the runner, menu scripts, `MotionHarnessBridge.app`, and `HotionHarness.ofx.bundle` as one optional component. The package includes `MotionHarnessInstall` for system-directory permission preparation. Packaging builds native resources or verifies a complete prebuilt input; missing resources stop packaging. The former experimental build flag is a compatible no-op.

The installer requests macOS administrator authorization when needed for `/Library/OFX/Plugins`. Cancellation or failure reports an incomplete installation. Users save their project and restart Resolve to load or upgrade OFX; installation does not close Resolve automatically. Installing the plugin does not attach it to clips. The guide shows the normal Effects Library search and drag path, with a keyboard shortcut as a supplement.

## Automatic attachment is outside the current scope

Resolve exposes OFX generator insertion, Fusion composition import and timeline import. None establishes a supported operation that attaches an arbitrary Edit-page OpenFX filter to an existing ordinary video item. `ImportFusionComp` success is not proof of an Edit-page effect. A DRT can preserve a whole timeline's effects without providing insertion of that effect stack into an existing timeline. A generator seed changes the carrier and is excluded.

A separate MCP server would only wrap the underlying operations; it would not add a missing attachment API. UI automation remains UI-dependent even when wrapped as MCP. No automatic attachment or sidebar-restoration workflow is advertised. `entry restore` reports the unavailable capability. Users can manually re-add the filter, or use the fixed menu and CLI while the source association remains intact. Do not resume automatic-attachment research without a new scope decision.

## Keep the native filter small

The native filter passes RGB and Alpha through unchanged. It does not embed Studio, React, a browser, renderer, encoder or MCP service. Render callbacks perform no process, file, network, task or UI work. Only an explicit user action starts a command, using separate argv values rather than a shell.

OpenFX parameter writes are restricted to permitted host callbacks. The separate AppKit helper owns live progress; its main queue owns UI changes and it polls only while a task is active. Fast callback return is not evidence of a particular on-screen latency. The helper is packaged as a background application with a stable bundle identity; older bare-helper packages remain compatible.

## Fixed playback paths and immutable history

Each binding has a stable playback file at `artifacts/media/<bindingId>/<filename>`. Complete, validated historical artifacts remain independent under `artifacts/<artifactId>/`. Update renders and validates a new artifact before recording its task target and old/new versions. The native adapter rechecks media identity and timeline state, publishes an independent temporary copy with atomic replacement at the fixed playback path, and refreshes through `MediaPool.RelinkClips`. History is neither overwritten nor hardlinked to the mutable playback file.

The adapter verifies stable media identity and the timeline fields exposed by supported readback. OTIO may omit Edit-page OFX, so an empty exported effect list cannot certify a full native effect stack. Unknown exposed effects remain guarded; never exempt one by display name alone. A file update does not prove the viewer has repainted.

Paused previews may retain an old frame until playback or a playhead change; frozen frames may retain the old image. Updates remain allowed with one secondary-text hint: **预览未刷新请播放；定格可能保留旧画面。** Completion means the video and association were updated. Do not force seeks, reopen projects or clear unrelated caches as hidden workarounds.

Legacy version-directory bindings migrate to a fixed playback path on their next update. A host instance still reporting the previous path fails closed; saving and reopening the project or reattaching the filter refreshes that entry. Historical paths never authorize following a newer association, and no selection fallback is allowed.

Tasks pin revision and media fingerprints before queuing. Replaying the exact idempotency key recovers the original request; changing its business content conflicts. The helper follows the accepted task ID rather than re-resolving another selection. Outcome-unknown tasks are inspected before resumption, never replaced with an automatic new update.

## Core acceptance boundary

Use an isolated project. Check that deselection still targets the effect's own media, two consecutive updates preserve the association, copied A-to-B effects cannot operate on A, and repeat clicks do not submit duplicate tasks. Reuse the existing simple-speed-change update check. Do not expand this into curve editors, general Resolve regressions or renewed automatic-attachment experiments. Installation checks do not substitute for native button interactions; retain the accepted preview limitations in reports.

## Copy one timeline instance

Copying source files alone does not detach an existing timeline instance. The native candidate is a new media-pool item followed by `AddTake`, selection, and finalization on the existing timeline item. This keeps the item's identity and does not replace the timeline edit with a newly appended clip.

Retimed clips reject a direct `AddTake`. An isolated prototype temporarily sets a constant speed to 100% without ripple, changes the take, and restores the original speed, keeping the timeline duration fixed. A freeze must be restored at the target item's start to avoid creating another segment. The existing playhead must be restored afterward. Variable curves cannot be reconstructed from an average speed and are excluded from this candidate.

These are multiple host mutations with no atomic transaction. Production use requires a durable journal, identity and full timeline checks between phases, and recovery using the original media and speed. Before finalization an accepted take can be discarded; afterward the original media can be restored through a new take. Recovery must stop if another controller changed the observed state. Existing user take selectors, linked audio, variable curves, and unsupported native effects need their own acceptance before this route can handle them.

The current transaction implementation is limited to whole-frame 30 fps media on a 30 fps timeline. Its temporary 100% interval must fit inside the original media; an expanded slow-motion clip or a long freeze may exceed that interval and is rejected before mutation. Prototype success does not replace production transaction acceptance: intermediate Take states must also survive the adapter's complete native readback, including its documented timeline and Color-page inspection contexts.

Resolve 21.1 can return a zero selected-Take index after switching timelines while retaining both the Take list and the chosen media. The journal therefore resolves that zero value only when the current media identity matches exactly one Take. The Take extents and the current source mapping are still recorded and compared; an ambiguous list does not receive an inferred index.

## Frame-rate domains

Append source in/out values are source frames; record positions and resulting durations are timeline frames. Mixed frame rates can truncate to a whole timeline frame. For example, a 30-frame, 30 fps source inserted into a 29.97 fps timeline can occupy 29 timeline frames. The insertion adapter must compute and verify that mapping rather than copying the source frame count into the timeline duration. It must also verify that the host accepted a requested timeline frame rate; a setter's input spelling alone does not establish the actual rate.

## Verification boundaries

Choose focused checks for the bridge behavior being changed. Core update acceptance uses ordinary media, a simple speed change, and a subsequent bridge update; do not expand this into a general Resolve native-feature test campaign. If a new timing or format capability is added, verify that specific capability before advertising it.

Keep raw project IDs, machine paths, exported timelines, frames, logs, and test reports under `.tmp/bridge-davinci`. This document describes the product contract, not a claim that every acceptance gate has passed.

## References

- Resolve's installed **Developer / Scripting** API and **Developer / Fusion Templates** documentation describe the public host operations and template presentation.
- [OpenFX plug-in packaging](https://openfx.readthedocs.io/en/main/Reference/ofxPackaging.html) describes bundle layouts and host-dependent search paths.
- [OpenFX effect parameters](https://openfx.readthedocs.io/en/main/Reference/ofxParameter.html) describes the permitted parameter-update actions.
- [Apple FCPXML timeMap](https://developer.apple.com/documentation/professional-video-applications/timemap) and [Final Cut Pro 7 speed keyframes](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/Topics/Topics.html) describe public interchange representations for timing tests.
