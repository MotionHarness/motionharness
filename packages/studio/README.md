# MotionHarness Studio

`@motionharness/studio/standard` mounts the independent browser-scene Studio: preview,
playback/navigation, AI markers, project/video export and checkpoints. It does not
load the Pro editor. Standard and Pro are declared project types with no mode toggle.
The React embedding and detailed editing interfaces below describe Pro.

Both editors default to one live preview scene. The monitor's bottom-right
Preview settings menu offers Double-buffered preview as an explicit opt-in.
This local browser preference shares the existing preview-settings storage;
older saved preferences without the field also use one scene. Changing it
releases the current preview before rebuilding at the requested time, using the
existing monitor loading feedback. Standard and Pro share the same resolution,
frame-rate and sequential-playback controls in that menu, with the same local
preferences. Drawing density uses the existing scene/frame environment; authored
project settings and source code do not need to change.
Single buffering updates the visible scene while asynchronous work is pending;
double buffering keeps the previous completed scene until its replacement is
ready. Both modes publish successful receipts only after preparation completes
and preserve cancellation/version checks. The preference is not authored
project data and does not change export settings or frame preparation.

Standard and Pro audio share one display-row layout (`audio-layout-store`).
Each clip keeps its row through moves, trims and outside edits; an edited clip
that now overlaps a neighbour moves to the nearest free row, deletions leave
their row empty, and new sounds are placed longest first so music settles on
top. Dragging a clip vertically changes only its display row; Arrange audio
lays everything out afresh. Rows are keyed per clip (Pro owner and instance ID;
Standard content hash, with the original recognising edited references), live
in the workspace controller, and are saved by the host as editor metadata in
`.mh/audio-layout.json` and the optional `editor.audioLayout` VMG field.
Authors and Agents need no track IDs or new fields. See
[audio layout](../../docs/design/audio-layout.md).

Both editors cancel browser pinch/modified-wheel zoom throughout the Studio,
including controls and dialogs. The monitor zooms around the pointer with a pinch
or Ctrl/Cmd + wheel. Timeline tracks use pinch or Ctrl/Cmd/Alt + wheel to zoom,
Shift + wheel or horizontal scrolling to pan, and ordinary wheel to scroll rows.
When timeline controls have focus, +/- zoom and backslash or Shift+Z fits the range.
Playback pages the timeline only when the playhead crosses the visible screen;
paused navigation keeps free scrolling. Collapsing/reopening retains the timeline's
zoom and position. These rules share the same owners in Standard and Pro and only
change the view, never document timing or playback/export semantics.

Both editors reuse the same interaction owners. Keep renderer/document adapters small:

| Concern | Shared owner | Type-specific input |
| --- | --- | --- |
| Marker creation, drafts, selection, hover and dragging | `useMarkerInteraction`, `CanvasMarkers`, `TimeMarkerLane`, `TimeMarkerEditor` | Kernel projection/update adapter; Pro alone resolves object/source targets |
| Timeline geometry and navigation | `createTimelineController`, `TimelineView`, `useTimelineNavigation`, `useTimelineGestures`, `TimelineZoomControls` | Scene/audio ranges or editable Pro lanes; measured CSS width |
| Playback intent, audio preparation and cancellation | `createPlaybackController`, `usePreviewPlayback` | Audio source and shared frame preference; Standard plays once, Pro loops by default |
| Host connection, edit queue and frame acknowledgements | `createProjectSession`, `createStudioCommands`, `waitForFrameCommit` | Minimal host versions and the renderer's committed frame |
| Export task and file delivery | `createExportTask`, `ExportPanel` | Preview renderer and optional host actions |

Both project types render the same save indicator, toolbar actions, monitor notices and export dialog. Their adapters supply availability, commands and document state. The Agent badge and Notes open the same per-project manager. Export layout, preview controls and narrow-screen rules live in `src/styles/export.css`; the standalone recovery page embeds the same Studio palette and recovery card without loading a project bundle.

Studio can save a rendered file to a location chosen in the export settings or let the browser download it from the result. If the file picker closes without selecting a location, Studio reports that export has not started and offers the download method. The open page keeps the chosen file for an accepted job and can finish saving after a failed state read or after another job becomes the latest.

Quick start opens the first time the user views a ready project in interactive Studio. Installing the CLI leaves Studio closed. The welcome dialog draws the website mark with the sun and stone textures already bundled in Studio, writes the wordmark, then reveals the slogan. If the user enters the tutorial, a rectangular spotlight travels between the live workspace areas. The five action prompts that follow point to real controls without a mask. Reduced motion shows the settled mark and places the spotlight directly on each area. Completing or skipping the guide writes a local setting shared across projects, browsers, and host restarts. **Project menu → Get started** opens the guide on demand in Standard and Pro. Automated previews and captures do not start the guide.

Do not recreate hidden DOM controls or a second selection/save/playback lifecycle in a renderer adapter. Canvas marker chrome uses CSS pixels; only its scene anchor uses authored coordinates. Muting during audio preparation preserves play intent. Timeline zoom/scroll, monitor mute and selection are view state and never edit project source. Standard author projects still need neither React nor a Pro document. Direct rendering, concise CLI receipts, marker snapshot reuse and package integrity remain host responsibilities; these UI controllers add no required author commands.

Ordinary builds include on-demand diagnostics. Reveal the Performance entry from the project menu or with the platform shortcut described under [Optional performance diagnostics](#optional-performance-diagnostics); no host restart is needed. The single Performance dialog contains Preview and Export tabs. Enable export recording there, then use the normal export dialog; the toggle lasts for that Studio session and turns off when diagnostics are hidden. The report panel compares imported JSON files without historical CLI executables, duplicate projects or automatic repeated runs.

`MH_EXPORT_PERFORMANCE_V1` reports include input fingerprints, CLI binary identity, SDK/browser/machine context, host phases and every frame's preparation, capture, ordered queue wait and encoder pipe submission. Native FFmpeg reports identify `environment.exportPipeline: "native-ffmpeg"`; pipe backpressure is not packet arrival latency and no packet metrics are invented. Retained browser renderers still report their decode/draw and packet callbacks. Total time includes browser startup, audio mixing, encoder drain, atomic file saving and cleanup; file selection and download are excluded. Parallel/nested timings must not be summed. Partial/cancelled reports retain collected frames. The panel rejects incomplete or mismatched comparisons, retains graph extrema and saves complete JSON reports.

Private Studio implementation; the internal package name is @motionharness/studio.
The root and `./studio` exports expose the embeddable `Studio` component, its
`StudioHandle`, and project-session interfaces and connection factories. Studio
displays the host-owned composition, property panel, timeline, explicit Layer
transforms, history and export progress.

Studio uses the shared `@motionharness/ui` controls and visual skin. Its own package holds
workspace layout, parameter editors, timeline, and other composition-specific UI.

User edits and Agent commands use the same host data operations. Ordinary React layout stays free. Source updates preserve current instance data; native exports retain their starting snapshot while the editor keeps its own preview and remains editable. The export slot stays occupied until worker cleanup finishes. The CLI bundles this package rather than asking user projects to install it.

Routine Agent verification uses independent background project frames and necessary
short clips/audio mixes. It does not seek, start or stop playback in the user's
Studio; newly opened Studios start paused. View controls belong to requested
viewing/interaction or Studio-specific diagnostics. Command acknowledgement and
audio levels alone do not establish continuous motion review or listening.

Timed AI markers appear as small numbered cards along the timeline ruler and, when applicable,
their owning layer row. Layer markers created without an explicit time use the
current playhead; parameter annotations can still be untimed. A tiny circular
layer badge at the marker's top right opens an interactive bubble with the layer name and an explicit
reveal action. Clicking the marker itself edits it without revealing its layer.
Creation reveals the target immediately through the same navigation as the
monitor's context menu, while keeping the comment input focused. Navigation
only changes Studio view state and leaves saved marker times and associations intact.

The marker type selector lists every project color/type, including unnamed and
custom colors. Selecting an existing type changes only that marker's color;
the explicit type-name editor still renames the shared type for that color.

Enabling a timed marker's Range option immediately previews the unsaved range
and opens start/end inputs in its note. The initial range keeps the chosen start
and spans one third of the currently visible timeline, capped at five seconds
and the project end. Later zoom changes do not retime it; manual input may exceed
the five-second default. The full timeline scrolls to reveal the initial endpoint.
At the project end, the option stays unchecked and explains the missing forward
duration. Editing or cancelling a draft does not persist it until the existing
save action; reopening existing ranges does not clip or reset their stored times.

Studio prepares every audio instance in a project-owned background queue,
including collapsed groups and offscreen rows. Pro shares original-media
peak pyramids by asset and audio stream. Pan, zoom, cuts, constant volume and
ordinary playback-rate edits query those peaks at display time; exact edge
samples preserve short transients even at high zoom. These edits do not create
another whole-track sample array. Complex time maps, fades and automation retain
the exact mapped-waveform path and immediate visible edit feedback. Computed
callbacks stay in their JavaScript realm and yield in short work slices.

The queue limits concurrency, prioritizes interaction and visible requests,
and gives each active task a deadline. Source uploads wait for the module worker's
ready handshake, including asynchronous WASM initialization. Row unmounts leave original-media work
running so it can fill the cache. Obsolete mapped jobs and project close cancel
work; stalled tasks report an error instead of loading indefinitely. Cached data
uses an LRU byte budget; complex tracks keep their 64 MiB sample-data cap. The
CLI builder packages the shared worker without author configuration. Waveform
display data never participates in playback or export.

Standard and Pro share the waveform canvas, 46px sound lanes with 40px clip
surfaces, and one ruler/grid model. Both show a source-normalized envelope by
default, so quiet sounds remain readable. Pro's Audio header exposes “Actual
amplitude”; this local display preference redraws cached peaks without changing
audio volume, project data, undo history, preview or export. Normalization uses
the original source peak, independent of viewport, trim and edited gain. Pro's
adapter retains its real parent clocks, time maps, video binding and cache.

The speaker button beside the monitor level disables preview audio for the current
Studio session. It stops audio scheduling, suspends its AudioContext and pauses
meter updates while picture playback continues with a silent clock. Re-enabling
monitoring starts audio at the current playhead and retains monitor level and solo
selection. This switch never edits the document or changes export audio. Waveform
preparation and decoded-original caches remain available for editing.

The value graph shows incoming and outgoing handles for a selected keyframe.
Handles edit each source segment independently, with a 20 px pointer target,
direction locking with Shift-drag, and arrow-key adjustment (Alt for finer steps).
CSS, quadratic and smooth easings have exact Bezier controls. Other continuous
named easings show dashed fitted controls; opening or selecting the graph leaves
the named function intact, and editing a handle converts that segment to Bezier.
Affine time projections, including reverse and repeated occurrences, preserve
source easing ownership. Nonlinear time projections use source easing presets
instead of misleading cubic tangents. Steps and exact time-map slices expose an
explicit Bezier conversion. Equal endpoint values remain flat, as required by
the SDK's segment easing contract.

## Embedding and ownership

The product opens a project connection and supplies a sized container. Studio
does not create a React root, read page metadata, navigate the page, or own the
project's server lifetime.

```tsx
import { createRef } from 'react';
import { Studio, createHttpProjectSession, type StudioHandle } from '@motionharness/studio';

const project = createHttpProjectSession({
  id: projectId,
  apiUrl: projectApiUrl,
  buildBaseUrl: projectContentUrl,
});
const studio = createRef<StudioHandle>();

// Render inside the product's existing React tree.
<section style={{ width: '100%', height: 800 }}>
  <Studio
    ref={studio}
    project={project}
    locale="en"
    onProjectAction={action => openProjectPicker(action)}
    onContextChange={context => updateAgentContext(context)}
  />
</section>;
```

The product chooses the entry point, not the end user. Use `@motionharness/studio`
for Pro editing and `mountStandardWorkStudio` from `@motionharness/studio/standard`
for Standard editing. Both accept `features` (optional overrides of the full
editor), `notice` and `topbarActions({ busy })`. Export, checkpoints, asset
management, Agent features and project-file actions can be omitted independently
of the project type. Products inject their own controls, dialogs and requests;
Studio has no account or beta-community implementation. A web embedder can
create its session from `@motionharness/studio/browser-project` without importing
the Pro editor, then load the appropriate editor for the saved project type.

### Read-only review

`features.editing: false` turns off authoring edits in Standard and Pro: parameters,
layers, keyframes, timing, canvas transforms, undo and renaming. Viewing, selection,
playback and markers remain. `features.comments` presents markers as review comments
without the Agent features: the product supplies each comment's author and whether the
viewer may edit or delete it, and Studio hides attachments, the Keep option, Agent
sync and the prompt footer. Comments carry no captured frame. `features.layout:
'review'` shows only the picture, the comment list and the collapsed comment timeline,
without the tool rail or a way to open other panels.

Pair these with `createBrowserProjectSession({ readOnly: true, markers })`. A read-only
session rejects every write but markers. `markers.commit` receives each kernel-checked
change, saves it (for example on a server) and returns every stored marker, which then
replace the session's markers; `replaceMarkers` shows comments written elsewhere. Marker
numbers come from the store. A version 1 document is raised to version 2 when it gains
markers, as the kernel's own marker edits do.

`locale` and `onLocaleChange` allow a product-owned language preference. When
omitted, each Studio owns it in memory; the component does not persist it to
browser storage. `theme` and `onThemeChange` likewise let the host control the
dark or light Studio chrome; without them, each embedded Studio starts dark.
In the local product, the top-left project menu switches themes and saves the
choice in that project’s Studio preferences. The authored picture keeps its own
colors. `className` and `style` apply to
its root. Keyboard commands and portals belong to that root, so a sibling chat
does not receive Studio styling or document shortcuts.

### View only

Load the playback entry instead of either editor. Supply an already prepared build
and document, and import the viewer stylesheet, not the editor stylesheet:

```tsx
import { StudioViewer, type StudioViewSource } from '@motionharness/studio/view';
import '@motionharness/studio/view.css';

// The host prepares a Standard or Pro source and owns its resources.
function Preview({ source }: { source: StudioViewSource }) {
  return <section style={{ height: 480 }}><StudioViewer source={source} locale="en" /></section>;
}
```

The viewer runs the same scene and audio semantics. It starts paused and has
play/pause, a seek bar, and volume when the project has audio. It does not open a
`ProjectSession` or load authoring UI. The Standard source takes a prepared state
and a playback runtime, for example `createIsolatedStandardRuntime`. The Pro
source takes the saved document, schema and prepared resources, plus a playback
runtime. `createDirectPlaybackRuntime` from `@motionharness/studio/view/pro` is
for trusted code. Pro playback uses the Core document validation and time mapping
shared by the editor; Standard playback does not initialize that kernel. Isolate
untrusted code from the product's origin, as the CLI does with its read-only
preview page. The product owns loading/build selection and access policy. No project format or
mode conversion is involved.

### Editor host controls

Optional `hostVersion` displays the running MotionHarness version at the top of the
project menu, which opens from the mark at the top left. The local CLI supplies its executable version through the product
shell; this is independent of the project's SDK version and document revision.
`hostActions` supplies product-owned controls directly beside the project menu.
The installed CLI uses it for the prominent update button. Update installation,
preferences and navigation stay in the local product. A host may prepare or
resume a `project-transition` through its view control channel: preparation
settles and flushes writes, rejects unfinished drafts, pauses playback and locks
editing until resumption or navigation. These transitions never edit work data.

The export dialog owns one shared time range for video, animations, PNG sequences and the audio mix. Optional motion blur
is off by default for visual outputs. When the host advertises `motionBlur: true`, users can
choose Standard (4 samples per frame) or High quality (8 by default). Both allow an adjustable
shutter angle; High quality also offers 16 and 32 samples. Native hosts also advertise available `formats` (including GIF, WebP, APNG, PNG sequence ZIP and WAV), optional MP4 HEVC via `hevc`, and opaque MOV profiles via `proRes422`. Hosts without these capabilities keep their existing format list. Native
hosts provide explicit current-frame and short-clip effect previews through the
same export pipeline; live playback remains single-sampled. Previews retain the
original shutter bounds, invalidate on configuration/source changes, and can be
cancelled through host cleanup (including after a page reload). After a preview,
Recent still opens the previous ordinary export, including after reopening the
project. Only the latest preview artifact is kept for the current session. A host can declare
`exportCapabilities={{ proRes: true }}` after verifying that its encoder and frame
capture support ProRes; browser embeddings omit the capability. MOV defaults to
ProRes 4444 with straight alpha when available, or 422 on a host that supports
only the opaque profiles. Switching formats retains the selected range and clears the old file
destination so a MOV is never saved under an MP4 filename.

Products can supply `exportActions(context)` to add a destination alongside the
normal export button. The context contains the current options, busy state and
`run(action)`. `run` validates the range, obtains a host-normalized export plan,
settles pending edits and keeps destination actions busy while the action's promise
is pending. It does not open a download file picker. Products can use
`observe(action)` when reopening an already running task: observation
holds the same action-busy state without planning, validating drafts or creating
another render, so it also works while the host owns the export slot. These busy
states prevent duplicate export actions; they do not lock the working editor. The product owns
installation discovery, destination bindings, task status and idempotency; Studio does not
import an editor-specific bridge. The local DaVinci action is hidden until its
optional component is installed and changes to an update action for a linked
source. Its adjacent information control explains installation.
Updates retain the linked media's existing output specifications, including its
container and transparency; reopening the dialog's default MP4 settings cannot
silently change a ProRes binding.
Linked sources also have a small send-options menu with “Send as new media”; it
uses the selected export settings to create a separate material instead of
replacing an existing binding, including when output specifications have changed.

Hosts can provide `presentExport(task)` when an explicitly owned render belongs
to a destination workflow instead of the normal file-download result view. The
task's optional `owner` is persistent host metadata, not an export pixel setting.
Returning false preserves the running native task and its export slot but leaves the
destination actions visible. The user can dismiss and reopen that managed
render's view; observation does not cancel its task. Normal CLI renders retain
the file-export progress and result view.

When confirming a value or temporarily disabling a saving control leaves focus
on the page body, keyboard commands still belong to the last interacted Studio.
Focusing or clicking outside it revokes that ownership. Cmd/Ctrl+Z and redo use
project history for committed parameter fields, sliders and closed selects;
unconfirmed text drafts retain native input undo. Modal dialogs, open menus,
IME composition and editing locks keep their existing priority.

`onProjectAction` receives `open`, `create`, `import` or `save-copy` after pending
requests settle and unresolved drafts/locks are checked. The product implements
its own picker or navigation. Optional `projectSave` and `exportDismissal` ports supply product-owned project
save UI and dismissed-result persistence. Studio uses the browser save picker
for rendered files and editable projects, with ordinary downloads as a fallback.
File handles stay in the page; opening the export panel never launches a picker.
Editable-project downloads use `project.content.downloadProject()`.

`StudioHandle.getContext()` returns the current selection, playback, viewport,
timeline and actual displayed-frame receipt, independently of saved state.
Its transient `markerInstanceId` records the current AI marker target; an absent
value means the timeline. `dispatch({type:'marker-focus', instanceId})` changes
that target without changing the editing selection (omit `instanceId` for the
timeline). This state is never saved into the composition.
`dispatch(operation, expected?)` supports the existing viewing operations and
rejects stale build/document/view versions or active locks/gestures.
`prepareProjectAction()` lets a product recheck drafts and pending operations
immediately before it switches projects. Context callbacks are coalesced to at
most ten per second; callers can use the handle for an immediate read.
An unchanged context retains its identity, so a parent can store the callback's
value in React state without causing a feedback loop.

Unmounting releases the viewer, its subscriptions, styles and rendering
resources. It does not close the host, stop an Agent or cancel a server export.
The product calls `project.dispose()` when it is done with the connection;
that also only releases local connection/view resources. Changing `project`
prepares a fresh view, and the same connection can be remounted. React StrictMode
effect reconnects are supported.

## Project-session contract

`ProjectSession` separates the component from the connection mechanism:

| Surface | Responsibility |
| --- | --- |
| `getSnapshot() / subscribe()` | Host state, connection/error state and save tracking. The snapshot is a read model, not another writable document. |
| `request / transport` | Existing semantic operations, revision/build checks, queued writes and settlement. No blind retry of uncertain writes. |
| `content` | Build loading, asset URLs, project download and export artifact access. A prepared build owns and disposes only its own styles. |
| `attachView()` | Viewer heartbeat, versioned control delivery, deduplicated acknowledgements and release. |
| `refresh() / dispose()` | Explicit connection refresh and local disposal. |
| `reconnect()` | Reattach existing viewers and read current state; never replay document writes. |

`createProjectSession` accepts an injected operation transport and content
adapter. `createOperationTransport` adds write/save tracking to a custom request
function. The supplied HTTP adapter uses the existing host protocol and polling;
another `ProjectSession` implementation can provide subscriptions without
changing Studio. `createHttpProjectSession` accepts an injected `fetch` for
authentication and transport configuration. Resource authentication belongs to
the content adapter, for example signed asset/build URLs. It does not establish
cloud accounts or authorize access to an existing local daemon.

`transport.track(promise)` includes local save preparation in pending status and
the `flush()` boundary. The marker composer uses it while preparing a screenshot;
the note and image are committed together, and failed notes remain available for
explicit retry. Injected transports can provide this optional method when their
save lifecycle includes preparation outside the write request.

Disconnected views pause playback and editing. Brief interruptions are retried
with bounded polling delays; focus, visibility and network recovery trigger an
immediate reattach. A sustained disconnect shows a prominent recovery card.
The optional `projectRecovery` prop supplies the product-owned reopen operation,
its pending state and errors; local directory lookup and replacement-session
navigation remain the host's responsibility. `StudioHandle.prepareProjectReopen()`
settles pending writes and rejects unconfirmed editor drafts before navigation.
A host may pass `discardDraft: true` after the user explicitly confirms discarding
those inputs; automatic recovery must preserve them.

Every view explicitly attaches through `studio/attach` before reporting. The
HTTP adapter supplies a fresh `attachmentId` and an increasing `attachmentEpoch`
for each attachment of a client ID. Reports and build leases carry that identity,
and release carries the complete attachment tuple. The host rejects stale
attachments and reports, and ignores stale releases, including requests that
arrive after a React effect reconnect. Loading an HTML page is not required to
register an embedded view. These identifiers coordinate lifetime, not access
authorization.

The connection keeps newer document/build versions and rejects older in-flight
responses at the same version by request order. `refresh()` returns the accepted
snapshot rather than an obsolete response. Prototype methods on class adapters
retain their receiver through the connection and React subscription interfaces.

If preparing a saved build or its resources fails transiently, Studio retains
the last valid preview and retries preparation up to three times with backoff.
An explicit retry remains available after those attempts. This does not replay
document writes, and unmounting stops pending retries.

The HTTP transport defaults to Studio edit origin. Non-UI callers can use
`createStudioTransport(api, fetcher, 'agent')`; the origin is fixed by the
connection rather than overridden by a request body. This field is history
metadata, not an authentication credential.

The local page entry is
[`products/cli/node/composition-studio.tsx`](../../products/cli/node/composition-studio.tsx).
It supplies metadata, mounting, local preferences, path pickers and navigation.
`@motionharness/studio/local` exports the optional local-product UI helpers. Browser and
cloud products can supply their own outer UI while retaining the same editing
rules and Studio implementation.

Authored React, custom controls and thumbnails currently execute in the browser
document supplied to the build loader. This refactor does not implement the
separate authored-code isolation or browser-export executor planned in the
internal Web product design (`docs/design/web-agent-studio.md` in the
development repository; not part of the public source).

Verification: `pnpm check --capture` includes the embedded-workbench browser
journey in addition to local editing, source updates, history and export checks.
After building, `node scripts/verify-studio-embedding.mjs <report-directory>
--development` also exercises the actual React StrictMode lifecycle.
Keep run logs and validation artifacts under the repository's `.tmp/` directory;
they are local evidence and are not part of the source distribution.

## Viewport backend

`@motionharness/studio/viewport` is a pure, browser-independent viewing-state entry. It
provides immutable x/y/scale state, pan, cursor-anchored zoom with optional limits,
fit-to-bounds with padding, coordinate inversion and a CSS matrix adapter.
Coordinates are viewport-local CSS pixels, not device pixels; nested layer
transforms remain the layer geometry adapter's responsibility.

Create one `createViewportController()` per viewing session. Its revision is
independent of document revision, data undo and Checkpoints. Observer failures
cannot roll back a committed view; hosts can supply an error reporter and must
acknowledge actual display separately. Dispose a controller when its session
closes. Production controls, gestures and session transport are deferred to the
UI/control work; this entry does not automatically change the existing Studio.

## Timeline backend

`@motionharness/studio/timeline` provides transient second/pixel mapping, visible ticks,
anchored zoom, bounded scrolling, center-preserving resize, fit, explicit frame
snapping and adjacent-frame stepping. Frame stepping from an off-grid time goes
to the next/previous grid point; the composition endpoint is a valid clamped
playhead boundary, not an additional encoded frame. FPS changes do not rescale
stored seconds. Ticks are bounded and generated only for the visible interval.

`createTimelineController()` owns one viewer's revision, playhead and projection.
It does not own document data or run another playback clock. Hosts render the
returned project time with the existing Runtime. Actual Studio controls,
keyboard bindings and session transport remain separate UI/control work.

Studio keyframes stay centered on their exact timeline time, including half-visible
markers at viewport boundaries. Key dragging snaps within six CSS pixels to other
keys, the playhead and clip boundaries; Alt temporarily bypasses snapping. The
optional video-frame grid remains separate. The same rules apply to curve keys
and time-remap speed points, with relative spacing preserved for multi-key drags.

Tracks and motion curves share one timeline header, layer list, search/filter,
property disclosure, selection, vertical scroll, horizontal zoom/scroll and snapping
settings. Switching modes replaces only the right-hand picture display. The audio
section stays below it with its original grouping, order, waveform and clip controls.
Temporary search results have matching curve controls; curve visibility choices survive mode switches.
Curve value-axis fitting and easing presets remain specific to the curve display.

Previous/next controls in the shared timeline heading follow selected layers,
or the property tracks of selected keyframes when no layer is selected. They stay
disabled when both selections are empty. Layer navigation retains its layer
selection while stepping across that layer's property tracks. Every animatable property
has arrows beside its diamond, including camera, effects and audio fades.
Copy/cut/paste use the context menu or Cmd/Ctrl+C/X/V; pasted keys start at the
playhead and preserve values, easing and relative offsets in their original
tracks. Curve background menus can paste at the clicked time. Text fields keep
their native clipboard behavior. Scrubbing and unrelated clicks clear key
selection; property editing, curve editing and keyframe navigation retain it.
The keyframe context menu offers linear, hold, ease-in, ease-out and ease-in-out;
the curve preset panel retains the full easing library. Easing applies to every
selected source key's outgoing segment. The last key retains the chosen easing
but has no following segment to display it.

## AI marker controls

Both project types share one marker flow, a To Agent input row and the Notes dock.
M or the input row's Pick marker key arms a click or drag on the picture (pressed again or
Escape, it stops). A click selects a point; dragging selects a rounded rectangle in
the marker color. Its anchor stores the top-left x/y and positive width/height in
composition pixels, and its required frame attachment includes that colored outline
alongside any reference files. The outline has a bright core, colored fringe and
soft outer glow, with a quick 120 ms fade when picked or cancelled. The note is then
written above the selection. A timeline
context menu's "Add AI marker here" moves the playhead there and opens the same note
at the clicked time, keeping a layer row as the marker's target. Nothing is saved until Enter;
the saved marker is selected at its moment and no card opens. While a note is
written, a white thread with a slow orange light ties it to its moment on the
timeline: from the picked point, or from a lit dot under To Agent. A mark clicked on
the picture or the timeline opens the same editor used for a new point note,
with its comment, type, duration, attachments and delete action; one clicked on the picture keeps the same thread to its
timeline mark. Requests about an object or a parameter, with no moment, are created
directly and filled in their Notes card, which keeps Pro's `MarkerDetails`
save/conflict handling and target binding; the layer under a picked point is offered
there as the target. Glass composers and To Agent place the “Range” and “Keep”
checkboxes together. Range defaults off; enabling it creates a three-second interval
from that note’s time, and disabling it creates a point marker. Reopened custom
ranges retain their saved duration unless toggled. Precise adjustments remain on
the timeline and in Notes under “Range duration”; composers have no numeric duration field. Ranged point annotations stay visible on the
picture throughout their interval. During playback, canvas dots, leaders and frosted
cards scale in separately over the preceding 260 ms and scale out over the following
240 ms. Pausing outside the actual marker interval retracts that preview; seeking
and reduced motion use the actual marker frame/interval. This presentation never
changes saved marker times. On the timeline, dragging the left side moves
the entire interval; dragging the right edge changes its duration while keeping
the left edge fixed. New notes save automatic frame context in `screenshot`, hidden
from the attachment UI. Attachments contain only user-added files, numbered from
one, with room for six files independently of the screenshot. The Agent receives
the frame through `screenshotFile` and user files through `attachmentFiles`. The
Notes list contains current document markers only. Canvas removal uses a
non-interactive 600 ms visual exit for every actor, without completion receipts or
archived notes; undo, seeking and reduced motion clear that visual copy.

Glass composers, inline edits, Notes details and bulk actions reuse the parameter panel’s compact checkbox with a “Keep” label. Off means automatic resolution after verified Agent completion;
on retains that request. Every new request starts off, including object, source
and Pro handoff requests. Retention is saved per marker, resets after submission or
cancellation, and never reads the legacy global default. Existing saved policies
remain intact. Pending deletion requests keep their fixed automatic resolution.

Every note composer has a delete key: drafts are discarded locally, while saved
markers use the shared remove command. A failed removal retains the draft for retry.
Configured Agent Hooks appear as compact logos in the topbar. A plain logo
means the current Hook has run successfully in a MotionHarness project. Hover
to see each Agent's status, or open the manager to set up or reconnect a Hook.

The Standard audio timeline uses media duration, offset, explicit duration and loop
settings to display the audible source extent. Non-overlapping clips reuse fixed
height rows. Only visible rows and time ranges mount waveforms, metadata reads are
limited to four concurrent files, peak decoding to two, and project-owned peak
cache entries share a 32 MiB budget. Closing or replacing the timeline cancels its
work and releases the cache. These display changes do not edit audio declarations
or change playback/export timing.

Pro's timeline toolbar has no separate marker control; marker settings (colours,
types and canvas/timeline visibility) open from the Notes dock.
Only a layer's name, duration bar or canvas object selects that layer; empty
track/heading/canvas clicks deselect instead of selecting the containing row.
Property and keyframe editing, disclosure/visibility controls and toolbar actions
do not clear the editing selection. In Pro marking (`pro-edit`), each click on the
picture creates a handoff marker directly, as before.

The collapsed timeline uses the normal marker cards, ranges, selection and editing
interactions. It gathers timed user markers from every lane using their projected
project-time occurrences, preserving source/target associations. Agent-created
markers are hidden only in this view; completed user requests remain visible unless
the user chose deletion on completion. Untimed object requests stay on their targets
and in Notes. Overlapping cards/ranges offer a pointer chooser; keyboard users
can focus individual markers. Marker hits never start progress scrubbing.

## Optional performance diagnostics

Ordinary distributed builds include diagnostics for both Standard and Pro. The
topbar entry is hidden by default. Toggle **Performance diagnostics** in the
top-left project menu, which also shows the platform's shortcut, or press `Command+Option+Shift+P` on macOS or
`Ctrl+Alt+Shift+P` on Windows while focused in Studio to show it; press again to
hide it. The shortcut ignores text editing, IME composition and repeated keydown
events, and affects only its owning embedded Studio. It resets when the page
reloads and never changes project data or browser preferences. No `MH_PERF`
environment variable or host restart is required.

The topbar Performance button appears immediately before the Agent Hook indicator,
with the same group spacing. Its menu toggle keeps the Activity icon aligned with
other menu items and a trailing checkmark for the enabled state.
The button is shared by Standard and Pro and uses existing
`@motionharness/ui` Button, Badge and Dialog components. Capture is off by default.
Record from the beginning or the current playhead for up to eight seconds (or the
remaining project duration, if shorter), closing the dialog while collecting.
Reopen to inspect, stop early or export JSON. Hiding the entry or unmounting stops
preview collection and releases observers, timers and rAF callbacks. Hiding also
turns off recording for future exports; an already started export keeps its captured
request. A hidden page or changed document marks the
sample invalid. Captures stay local and are not sent to telemetry.

The report contains rAF cadence, distinct preview commit cadence, completed-ready
frame counts, long tasks (when supported), and inclusive phase timings for timeline
rows, keyframe listing, document validation, instance evaluation, Canvas callbacks,
DOM textures, GPU submission and completed/cancelled/failed frame waits. It includes
build ID, document revision, dimensions, instance count, browser, viewport and DPR.
Frame readiness can be superseded during live playback; zero ready frames does not
mean React made no commits. Nested stages and overlapping async waits are not additive.
DOM commits are not compositor-presented FPS; GPU submission is not GPU device timing.
React production Profiler data is not collected. Each phase retains at most 20,000
samples for percentiles, while its count, sum and maximum continue accumulating.

Standard counts accepted complete-scene receipts across its isolated preview
connection. `standard.frame-wait` measures the target-to-receipt round trip,
including queueing, preparation and communication; it is not GPU device time.
Long tasks cover the Studio UI thread, not the cross-site scene process. Reports
identify `context.projectType` and `context.sampleStartTime`; Standard does not
invent an editable instance count. Both project types expose the shared export
report tab and recording switch after the entry has been revealed. Exports collect
performance data only when explicitly requested.

Builder retains `performance: false` for internal stripped-build comparisons;
the default is `true`. `__MH_PERF__` still removes the panel, collector and diagnostic
call sites, including split chunks, when explicitly disabled. The flag participates
in the build identity. Retained idle instrumentation does not create sample data or
read the performance clock without an active capture; its branch calls still exist.
To verify after building packages:

```sh
node scripts/verify-performance-build.mjs
pnpm --filter @motionharness/core exec vitest run tests/performance.test.ts
pnpm --filter @motionharness/studio exec vitest run tests/performance-panel.test.tsx
```

Use the same scene and browser settings for comparisons; check instrumentation
cost against a disabled build before treating collected timings as a baseline.

The gear beside the monitor's bottom-right zoom controls contains preview resolution
(full, half or quarter), frame rate (project, 30, 15 or 8 fps, capped at project FPS)
and “Frame-by-frame playback”, which defaults off and can be enabled explicitly.
These browser preferences do not change project settings, keyframes, timeline
stepping/snapping or exports. Resolution changes Canvas/GPU/texture drawing density
while preserving logical dimensions and
editing coordinates; DOM layout complexity is unchanged. The timeline's More button
appears only when tools overflow. The slow-preview hint appears above the monitor's
zoom controls and retracts after recovery. In local Studio, its close button
hides the hint for the current project across playback and reopening.

With frame-by-frame playback enabled, playback samples at the selected preview FPS and waits for complete
receipts matching time, revision, build and generation. Mixed preview PCM is prepared
in a bounded queue; an audio-thread cursor consumes only intervals released by complete
frames, so a blocked UI cannot leave sound running ahead indefinitely. Lightweight
resampling follows preparation speed without additional pitch preservation. Actual
stops and resumes use 3ms gain ramps; continuous frame and PCM boundaries do not fade.
With it disabled, audio (or a monotonic clock for silent projects) drives real-time
playback, allowing skipped preview frames while still presenting complete frames.
Standard stops at its exact project end in either playback mode, including the
audio of a final partial frame. In Pro, turn off **Loop playback** in the monitor’s Preview settings to stop at the project end. The preference is stored in the browser.
