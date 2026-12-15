# Familiar authoring semantics

MotionHarness's public authoring surface should transfer existing React and graphics knowledge.
The host owns deterministic frame preparation and editable instance persistence.
Authors own normal component composition, layout, GLSL algorithms and explicit inputs.
No old renderer is embedded in either the new host or authored projects.

The composition browser viewport uses the document's logical width and height.
CSS viewport units and media queries, and JavaScript `window.innerWidth` and
`window.innerHeight`, use those dimensions in native Studio, export and layer
snapshots. Resizing the editor or increasing export resolution does not change
layout. The host changes drawing density and presentation scale separately.

Live Standard and Pro monitors use one scene by default. An optional local
double-buffering preference retains a separate completed scene while the next
one prepares. With a single scene, intermediate asynchronous updates can be
visible; a successful frame receipt still requires completed work and current
version checks. Changing this preference releases and rebuilds the preview.
This presentation choice adds no author API or project fields. Explicit frame
capture and export still wait for the frame-preparation barrier independently
of the live monitor preference.

Standard and Pro share local preview resolution, frame-rate and sequential-playback
preferences. Resolution changes the existing drawing-density input, preserving
logical dimensions, viewport layout and project data. Preview rate only controls
which times the host requests; it does not change project FPS or export sampling.
These settings add no author API, scheduling callbacks or project-format fields.

Standard scenes can expose optional [parameters](../../products/cli/skills/mh-author/standard/parameters.md)
in `mh.json`. The factory receives an initial snapshot in `context.values`.
Read the current snapshot in `prepareFrame(time, values)` on every call, including
repeat visits to the same time. Standard tables use plain rows. Edits pin the whole table.

The host records which values follow source defaults. Standard saves that list
on the scene and Pro on each instance. An explicit edit pins a value even when
it equals the default. Resetting a linked or pinned field resumes following.
Pro limits this to ordinary scalar fields. Initial overrides, animation tracks,
computed outputs, media bindings and unmarked legacy values keep their saved data.

Standard audio parameter edits keep the current compiled scene when the default
Vite pipeline confirms that it does not depend on `mh.json`. Configuration imports
(including raw/URL assets and workers) and custom Vite configurations keep the full
build path. This is a host optimization: ordinary source edits, the scene API and
the saved project format keep their existing semantics. Playback, Checkpoint
validation and each frozen export combine immutable built media URLs with that
document's saved audio parameters. The build identity describes that immutable
runtime; the source snapshot hash and document revision advance on audio saves.
A completed frame can advance its document
receipt without running the scene again only when its visual inputs and time
are unchanged; unfinished seeks still prepare and acknowledge the current target.

## API audit and decisions

| Surface | Decision | Rationale |
| --- | --- | --- |
| React components and refs | Retain | Ordinary composition and explicit resource references |
| Editable parameters and MotionHarness time | Retain and document | Required for timeline editing and deterministic export |
| Multi-input GPU graph | Retain host scheduling | Named inputs and dependency graphs describe actual render dependencies |
| Complete GLSL ES 3.00 fragment shaders | Implemented as the advanced interface | Keep `main`, declared uniforms, `sampler2D` and `texture` unchanged |
| `effect` shorthand and separate graph component | Removed | One `GpuCanvas` interface and one execution path |
| DOM-order backdrop inference | Removed | Direct-child/absolute/zero-z-index restrictions leak implementation details |
| Explicit background ref | Use ordinary graph input | The author supplies the content to sample; normal React layout remains valid |
| Mixed image/video asset field | Retain | Explicit accepted-type set, actual asset kind remains unchanged |
| Keyframe multi-selection | Retain explicit key references | Batch edits affect the selected keys without storing links between tracks |
| Persistent keyframe groups | Removed | Hidden membership made selection and editing scope unpredictable |

Selection edits identify every target through `keys`; paste uses copied key snapshots.
Selecting or moving one key does not select or move keys on other parameter tracks. Multi-selection, batch
move/scale, copying, easing and removal remain atomic. Layer ownership and layer
groups are independent of keyframe selection.

Keyframe group metadata and commands are unsupported. Existing projects containing
that metadata require an explicit project migration; opening a project does not
silently change its data.

## Background composition

Place background content in a React element and reference it as a texture input.
Place the effect outside that input subtree. The source may use normal flex/grid,
transforms or stacking; the capture renders that subtree, not everything geometrically
behind it. A crop is expressed in the source element's local coordinates.

For several glass controls, reference the same background element instead of making
them sample one another. If the required background includes another GPU effect,
reference that completed output. The host waits for dependencies and rejects cycles.
There is no DOM-order `before` convention or automatic screenshot of the page.

## Three.js renderer boundary

The optional SDK `/three` entry supplies `ThreeCanvas` for ordinary R3F JSX.
The host owns the frame loop and its background WebGL surface; the SDK adapter
bridges React context and current MotionHarness runtime values into the R3F root. Descendant
commit/effect setup, default Suspense loading and registered MotionHarness frame work finish
before root-local R3F callbacks and rendering. Completed output participates in
the same preview/export barrier and bitmap producer dependencies as Canvas.

Persistent `Instance` passes its renderer environment through the existing data
evaluator. R3F instances retain field/keyframe/start/offset semantics, while DOM
stacking wrappers are omitted inside the 3D tree. 2D layer order has no effect on
3D depth ordering. DOM Layer remains outside ThreeCanvas; Three groups keep world
coordinates and radians. No additional object tree or editing-kernel format is used.

The containing ThreeCanvas clock is advanced in seconds; first/repeated deltas are
zero and reverse deltas are negative. MotionHarness `useTime` is the source of a nested
instance's own local time. No wall-clock API is patched, and stateful integrations
are not made seekable by scheduling alone. R3F global effects are not advanced.

MotionHarness color tracks can return `#RRGGBBAA`; Three.Color stores RGB and rejects that
syntax. `materialColor` explicitly produces ordinary RGB/opacity/transparent
material props without dropping alpha or modifying Three's parser. Shader and
emissive RGB inputs use its color member and apply alpha according to their effect.

WebGL context replacement recreates the R3F root; session disposal unmounts it
before releasing the host context. JSX resource disposal follows R3F. External
primitives, loader caches and custom targets preserve explicit ownership.
Platform builds skip unavailable optional entries and share installed Three/R3F
modules between adapter and author code. The SDK's Three.js entry documents the
supported authoring API and runtime boundaries.

## Editable motion and displayed geometry

Pro layer rows follow declared instances. A shared drawing surface can render
with `renderOnly` while Studio takes picking and outlines from each object's
bound `Layer`. DOM/SVG decorations can pass pointers through with ordinary CSS.
Studio uses the displayed frame and browser stacking and clipping. It neither
infers object bounds from pixels nor changes the project schema for selection.

Base position and rotation remain independent saved parameters and optional keys.
A numeric `Layer` can add a calculated `offset` in parent-space pixels and degrees
about the base anchor. Rendering, selection geometry and connection endpoints use
the final pose; `applyTransformOffset` shares the same composition with authored
drawings. The offset is presentation state, not a second persistent transform.

Numeric inputs address base parameters. Canvas gestures start from the displayed
pose, capture that frame's offset, and subtract it before committing changed base
channels through the existing editing kernel. They do not bake physical responses
or solve arbitrary computed formulas backwards. Unbound/computed base transforms
keep their existing read-only behavior. The project format and CLI edits retain
the same parameter ownership.
Dependency changes recompute offsets. An anchor edit compensates the displayed
transform, but its position edits can change the physical trajectory and therefore
the next evaluated offset. Pixel preservation is not guaranteed for that coupled
case; it must not be inferred from a test using a constant offset.

`springFollowState` reconstructs a changing target's damped response on a fixed
seconds grid using analytic spring steps and retained velocity. It supports rebound
without playback memory; `dampedFollow` remains a first-order smoothing operation.
Preview, seeking and export evaluate the same local-time curve. The host owns
bounded dependency caches; source/data edits invalidate those caches.

## Validation

Shared Rust rules validate stored documents: structure, parameter storage values,
references, tracks and time mapping. Saving succeeds after these rules, version
consistency and required asset checks; it does not certify author code or visual
correctness. Authors inspect and repair their work through preview.

Author `validate` callbacks and saved/frame scans have been removed. Computed
outputs still evaluate with the same time, dependencies and sampling in preview,
export, actions and bake. Their returned types, ranges and finite values are not
checked at runtime. Actual computation, drawing and encoding failures still fail
the operation and release resources. Bake results become stored keys and must
obey the ordinary stored-document rules.

Remove legacy `validate` declarations and validation type imports when migrating
TypeScript source. Old JavaScript callbacks and schema `validation` metadata are
ignored, including after save or package reopen. Ordinary edits do not create
browser execution pages or plan validation samples. Actions, bake, discovery and
build/Checkpoint trial rendering retain their execution environments.

Use full shader examples with declared uniforms and explicit input refs, including
multiple textures, different intermediate sizes and non-opaque pixels. Check shader
errors, stale/cancelled frames, graph cycles, resource release and context recovery.
Use ordinary background layout in the acceptance fixture. Check single-kind asset
compatibility and mixed-media selection. Keep generic fixture results and
project-specific visual comparisons as separate local verification evidence.

## Shared content time and audio

Every persistent instance can map its input time to content seconds. The input is
`parentContentTime - timing.start + timing.offset`; a native time-remap track
runs before parameter tracks, computed values, `useTime()` and children. Clip
activity uses the parent clock. The camera retains its independent project clock.
Curves hold their first/last value outside their keys. Negative content seconds
are valid. A frozen sound is silent; visual content remains at its held time.

Studio presents one project-time ruler: keyframes show their projected positions after move, trim or speed edits and remain editable there. Inline Retime Controls and the native time-map parameter in Motion Curves use the same shared operations. Internal local seconds are not a separate Studio editing mode.

Time edits preserve source keys. Project projections can contain several points
or held intervals; `time: null` is explicit ambiguity, not zero. Local editing and
explicit project occurrences share Rust/WASM validation. Clip move, trim and
stretch are distinct operations. See [audio and time](audio-and-time.md) for
window semantics, pitch processing, native audio ownership, video sound bindings,
Agent markers, compatibility and the current supported media-clock cases.

### Local native video preview experiment

Local Studio can opt in with `?mh-native-video=1`. The experiment requires a
single muted DOM video marked `data-mh-native-video="1x"` and an independent
1× source clock. Use the marker only for a video presented directly in the
scene whose frames are not read by other layers. It works with Standard's
`media.video()` and Pro's `<Video>` in single-buffer real-time preview.

The browser plays the original while Studio follows the project/audio clock.
A running video is an approximate preview. Pausing or leaving the experiment
requests an exact frame before it can be acknowledged. Frame-by-frame playback,
explicit captures and exports use exact frame preparation. The experiment does
not change saved project data or generate media artifacts.
