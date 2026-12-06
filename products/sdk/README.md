# MotionHarness SDK

## Standard browser scenes

Standard uses a default factory returning `prepareFrame(time)` and `dispose()`, without a React dependency. Optional TypeScript contracts are exported from `@motionharness/sdk/standard`. See the [Standard authoring guide](https://github.com/MotionHarness/motionharness/blob/main/products/cli/skills/mh-author/SKILL.md). The component and parameter APIs below belong to Pro projects.

## Pro React components

`@motionharness/sdk` is the public React authoring package for MotionHarness. It exports `defineComponent`, `field`, `defineComposition`, `Instance`, `Layer`, `useTime`, `Image`, `Video`, `Canvas`, `useFrame`, and font/asset APIs.

Components declare parameter contracts while keeping standard React props and Hooks semantics. Persistent instances are initialized and owned by the host, and saved values are never overwritten by source default changes. Animations are driven exclusively by MotionHarness absolute seconds; asynchronous drawing coordinates through the frame-readiness API.

`Image` automatically detects GIF assets and evaluates frames from original frame durations in MotionHarness time rather than relying on browser autoplay. It shares `startFrom`, `playbackRate`, `holdAt`, and `loop` with `Video`; `loop` defaults to `false` and holds the final frame after playback ends. Original GIF files remain untouched while decoded frames stay in scene-local cache. `useAsset` and asset thumbnails return a static poster; use `Image` for animated playback.

```tsx
<Image asset={gif} startFrom={0} playbackRate={1} loop />
<Image asset={gif} holdAt={0.35} />
```

Standard motion helpers `spring`, `inertia`, `oscillate`, and seeded `noise` take MotionHarness seconds directly. Parameters such as stiffness and damping can be exposed as component fields; each evaluation computes the full trajectory from current inputs without hidden simulation state. Use `editable={false}` for purely computed `Layer`s, or place physics offsets in `Layer offset` to preserve base transform editing while the host handles selection bounds and write-back.

To follow existing motion for tilt or drag effects, use `sampleVelocity(time, source)` and `dampedFollow(time, source, { from, damping })`, where `source` is `(localSeconds) => number`. Velocity is in source units per second and `damping` is the per-second response rate. `start` defaults to `0` and `step` defaults to `1/60` s, independent of output FPS. Damped responses rebuild on a fixed grid so seeking to any timestamp is deterministic. Before `start`, velocity is zero and response stays at the initial value (`from ?? source(start)`).

For overshoot and settle behavior, use `springFollow(time, source, { from, stiffness, damping, mass })` or `springFollowState` (which also returns velocity). Springs preserve momentum and overshoot when underdamped; `dampedFollow` settles monotonically. Each fixed interval solves analytically against its interval target so position and velocity remain continuous across sample boundaries.

Inside component `computed` callbacks, call `context.sampleNumber(name, localSeconds)` to read numeric parameters listed in `dependencies` (including keyframes, loops, and upstream computed outputs). Only required upstream dependencies are evaluated, and temporal feedback cycles are rejected. Host caching invalidates automatically when inputs change without emitting dense keyframes. These helpers provide lightweight trajectory responses rather than rigid-body or collision physics.

The SDK contains no Builder, Studio, data engine, or export Renderer. The root entrypoint ships public JavaScript and TypeScript declarations; host protocols are exposed via `/host` and `/values` subpaths.

Run `pnpm install && pnpm build && pnpm test` from the repository root to verify the SDK. A standalone TSX consumer example is maintained in [tests/authoring-consumer.tsx](https://github.com/MotionHarness/motionharness/blob/main/products/sdk/tests/authoring-consumer.tsx). Both the SDK and CLI require Node.js 22.15+; the workspace uses pnpm 10.33.0.

## Feedback & Issues

Report bugs and feature requests on [GitHub Issues](https://github.com/MotionHarness/motionharness/issues). For security vulnerabilities, see [SECURITY.md](https://github.com/MotionHarness/motionharness/blob/main/SECURITY.md).

### Pro quick controls

A root component can offer a simplified Studio interface with a control whose
`placement` is `"standard"`. Inspector, toolbar, and overlay controls keep their
existing placements. Quick controls use the same scoped, versioned `commit`
and `invoke` APIs; they do not maintain a second copy of project data.

```tsx
const Poster = defineComponent({
  id: 'poster',
  parameters: { gap: field.number({ label: 'Spacing', default: 24 }) },
  controls: {
    layout: {
      label: 'Layout',
      placement: 'standard',
      parameters: ['gap'],
      component: ({ values, commit }) => (
        <button onClick={() => void commit([
          { type: 'edit', parameter: 'gap', value: 48 },
        ])}>
          Increase spacing (current: {values.gap})
        </button>
      ),
    },
  },
  component: ({ gap }) => <div style={{ display: 'flex', gap }}>...</div>,
});
```

Studio shows these root controls in the Pro Quick Controls tab, bound to the root
when selection changes. The persisted placement name stays `standard` for existing
projects; it does not create a Standard project or switch project types. These
controls belong to Studio chrome and are not included in rendered output.

Quick controls can call the `renderField(reference, name)` prop
for Studio-owned text, number, color, or asset editors. Bind the owning component
parameter in `parameters` before rendering any child fields. The host enforces
that scope and provides import, replacement, reset, and undo through its existing
project operations.

Quick controls are for common edits to a finished Pro template. Choose fields from the
changes a user is likely to make: text, images/video, chart data, visibility of
main content, and a small set of overall appearance choices. Do not generate the
panel by enumerating every parameter or layer. For many similar items, let the
user choose an item and edit only that item's content. Keep shader/material
internals, individual lights, transform coordinates, animation progress and
per-layer fine tuning in PRO; an "all parameters" accordion duplicates the full inspector. Preserve the full parameter contracts and PRO editability.
This is an authoring preference, not a field-count limit or a validation gate.

Panel rule: authors choose fields, groups and layout; Studio owns input styling.
Prefer `renderField` for ordinary parameters. Custom HTML text/number inputs,
textareas and selects also receive the host theme's input surface and text color,
overriding template inline skins. Do not hard-code dark fills, invent surface
variables, or reuse the transport's smoked readout; that treatment is reserved
for the playback time display. Color swatches, sliders and scene content keep
their own appearance.

Controls also receive an optional `locale` (`zh-CN` or `en` in Studio) for their
section headings and help text. Keep authored values unchanged and declare field
label translations with `labelTranslations` so native editors follow the UI language.

Use the public `ControlPanel` and `ControlGroup` React components for grouped
controls. Studio owns their card border, header, collapse indicator, spacing and
theme; author code supplies labels, descriptions and children. No Studio CSS
class names are required. `ControlGroup` uses native `details`/`summary`, starts
expanded, supports `defaultOpen={false}` (or controlled `open`/`onToggle`), and
preserves its expansion while parameters change. These are editor controls;
render them in the control component, outside the composition artwork.

```tsx
import { ControlPanel, ControlGroup } from '@motionharness/sdk';

function StandardPanel(props) {
  return <ControlPanel>
    <ControlGroup label="Wallpaper">
      {props.renderField(props.values.screen, 'image')}
    </ControlGroup>
    <ControlGroup label="Screen content" description="Edit both screens together.">
      {props.renderField(props.values.outer, 'text', {
        label: 'Clock text',
        linked: [{ reference: props.values.inner, parameter: 'text' }],
      })}
    </ControlGroup>
  </ControlPanel>;
}
```

`renderField` accepts an optional presentation `label` and additional `linked`
parameter bindings. Text, number, color, checkbox and select editors can commit
the same value to several fields in one atomic operation; reset restores all
of those fields together, and undo restores the whole edit. Every target must
belong to the control's declared parameter scope. Use the leading field's value
and schema as the editor presentation. Linked numeric edits commit together when
the interaction completes; individual fields retain their live preview behavior.
Asset editors keep the host's import and replacement flow. Avoid reimplementing
native parameter widgets just to link fields or change a label.

Quick-control groups can link to the full inspector without duplicating its fields. Pass `proTargets` and `onOpenPro={props.openPro}` to `ControlGroup`:

```tsx
<ControlGroup label="Card" onOpenPro={props.openPro}
  proTargets={[{ label: 'Card text', reference: props.values.card, parameter: 'title' }]}>
  {props.renderField(props.values.card, 'title')}
</ControlGroup>
```

One target renders a `PRO ↗` button; several targets render a chooser. A target
contains an instance `reference` and optional parameter name. `openPro` opens
the Pro property inspector, selects that instance, reveals its timeline row and focuses its
property when visible. Navigation changes only editor view state, not authored
data, keyframes or undo history. Focused input is committed first; invalid input,
obsolete source callbacks and missing/out-of-scope targets keep the current view.
For a selected-item panel, compute its PRO target from the same selected item.

Component lists may declare named creation presets. Preset values are validated
at discovery, and Studio lists them alongside the default creation entry:

```tsx
cards: field.componentList({
  label: 'Cards',
  component: Card,
  presets: {
    featured: { label: 'Featured card', values: { fontSize: 48 } },
  },
})
```

A `list` operation with `operation: "add", preset: "featured"` creates a new
instance using those initial values. Existing instances retain their values when
the source preset changes. Presets cannot replace component ownership references;
use component composition for nested structure. Default animation remains the
component's animation contract; changing a preset value does not rewrite its keys.

### Basic graphics

Studio also provides **Components → Add text** without changing project source.
This creates a host-owned `mh.text` instance on the root canvas, above authored
content. It uses the ordinary parameter, keyframe, timing and saved-instance
mechanisms. Canvas text can be reordered among other canvas text; placing it
inside an authored component is not supported. Import a font original when the
project needs to retain that font across devices; the initial system font uses
CSS `sans-serif`. Authored text components and lists continue to use the SDK
interfaces below.

`Graphic` provides text, rectangle, and ellipse variants as an ordinary React
component. `basicGraphicPresets` supplies the same named creation defaults used by
Studio's component panel:

```tsx
graphics: field.componentList({
  label: 'Graphics',
  component: Graphic,
  presets: basicGraphicPresets,
})
```

Render the list with `graphics.map(ref => <Instance key={ref.$instance} value={ref} />)`.
Its independent position, size, scale, rotation and anchor fields support canvas manipulation; color, opacity, font size,
and corner radius can be keyframed. Text is rendered as React text, preserves line
breaks, and supports weight and alignment. Place it in a positioned parent for
absolute placement. Media and container components are separate capabilities.

### Image and video components

Bind an imported original to a reusable editable media definition:

```tsx
import photo from './photo.png';
import { defineMediaComponent, field } from '@motionharness/sdk';
const Photo = defineMediaComponent({ id: 'photo', asset: photo });
// In the containing component's parameters:
photos: field.componentList({ label: 'Photos', component: Photo })
```

The definition exposes asset replacement, editable geometry, contain/cover/fill,
opacity, source offset, playback rate, looping and hold controls. Image definitions
accept image originals (including deterministic GIF); video definitions accept
video originals. Both use the existing MotionHarness resource and frame preparation ports.
The source must provide a real default original; the factory never fabricates a
placeholder asset hash. Use distinct stable IDs for different media definitions.

### Containers and repeated layout

```tsx
const GraphicGroup = defineContainerComponent({
  id: 'graphic-group',
  component: Graphic,
  presets: basicGraphicPresets,
  initialItems: [{ kind: 'rectangle' }, { kind: 'ellipse' }],
});
```

The container exposes its own geometry, clipping and opacity plus a typed child
list. Free layout leaves child coordinates untouched; cells-row, cells-column and cells-grid modes
place each child in a cell using cell width/height and gap. Cell layout does not
rescale child content. Child geometry remains relative to its positioned cell;
percent geometry continues to use composition dimensions, when explicitly converted with `composition-percent` geometry. Duplicate list items to repeat content and use editable child
start times (or the existing stagger command) for time offsets. List items retain
independent identities, parameters and animations; this is not a second object tree.

Basic graphic text also exposes line height and top/center/bottom alignment;
rectangle and ellipse variants expose stroke color/width. Media definitions expose
horizontal/vertical crop offsets (percentage points around the center), content
scale and corner radius. Content scale affects the inner image/video, while the
outer geometry remains the editable frame and clips overflow. These scalar style
parameters use the same MotionHarness keyframe evaluation as other declared fields.

Basic text can display a literal string or a formatted numeric `counter` value
(with decimals, grouping, prefix and suffix). Animate `counter` with regular
keyframes. Enabling `revealEnabled` reveals that result using the keyframable
`reveal` progress and character/word/line units. Character units preserve Unicode
grapheme clusters. Optional cursor blinking reads local MotionHarness time, never a timer.
No extra keyframes are generated by enabling these controls; the caller controls
the animation explicitly through the existing parameter contract.

For portable font-backed text, use `defineTextComponent({ id: 'brand-title', font })`
with an imported font original. It shares Graphic's text, geometry, typewriter
and counter controls, adds an editable font asset field, and resolves it through
`useFont`. Studio's existing project/local-font picker edits that field; preview
and export use the same prepared original. The component keeps its own geometry
ownership, so adding the font binding does not disable canvas editing.

All basic graphic, font-backed text, media and container definitions expose an
`effects` field. Studio's effect catalog and stack editor use that declaration.
Effects render inside the editable geometry boundary. `EffectStack` additionally
accepts `"100%"` for width/height to fill an explicit parent box, including a
parent-sized Layer; other CSS size strings remain unsupported.

Fields may declare `visibleWhen: { mode: ['text'], enabled: [true] }` to keep
Studio's single-instance inspector focused. Conditions are combined with AND;
values within each condition are alternatives. Dependencies must be declared,
static boolean/select fields. Visibility is presentation only: hidden values and
keyframes remain saved, render normally and remain addressable by CLI commands.

### Parameter label translations

Fields and select options can declare `labelTranslations: { en: 'Media start time' }` alongside their default `label`. Studio selects an explicitly declared label for its current locale and otherwise uses `label`. This metadata changes presentation only: parameter identifiers, option values, defaults and saved instance values remain unchanged. Author labels without this metadata are displayed verbatim, even if their text matches a built-in label. Discovery validates that locale keys and translated labels are non-empty strings and copies the metadata into the serializable contract.

### Global parameters

Select the composition root in Studio's layer tree to edit its declared parameters
in the Props inspector. The Global panel edits project settings.
Use ordinary root parameters for background, lighting, spacing, or other
composition-wide controls; the same values drive React preview and export.
The CLI starter declares an editable `background` color and uses it in the
root element's style. Existing authored projects are not rewritten: expose a
root parameter explicitly if a hard-coded style should become editable.

### Independent base animation

Use `basicTransformParameters({ animations: { y: ..., opacity: ... } })` for a slide-and-fade.
Each property has separate times, values and easing. Render with `Layer` and
`basicTransformValue(values)`, with `bindings="parameters"` for editable ownership. `basicSizeParameters(width,height)` adds explicit
width/height and an aspect lock. React auto layout and intrinsic size can be retained.
Anchor X/Y values are local pixels from the layer's top-left corner in saved data,
keyframes, Studio and CLI edits. They may be negative or extend beyond the layer.
The default is `(0, 0)`; set explicit pixel defaults for another pivot, for example
`defaults: { anchorX: 125, anchorY: 40 }` for the center of a 250 × 80 box.
Resizing the box does not rescale its saved anchor. React auto layout remains intact.
The canvas anchor handle and nine-point presets compensate position at the current
frame. Direct numeric anchor edits are available for animation.

There is one `Layer` and one factory for each component kind. No compatibility
aliases are provided. `Layer` without bindings renders computed/presentational
values. `bindings="parameters"` binds independent fields by name; a mapping can
bind specific fields. A bound computed field remains read-only until explicitly
baked. Numeric equality never decides ownership.

Use an additive `offset` for motion that accompanies an editable base transform:

```tsx
<Layer bindings="parameters" value={basicTransformValue(values)}
  offset={{ rotation: values.tilt }}>
  <Card />
</Layer>
```

`offset.x/y` are parent-space pixels added to base position; `offset.rotation` is
degrees added about the same anchor. Scale, skew, dimensions and opacity retain
their base values. `applyTransformOffset(base, offset)` returns this final pose
for connection endpoints or other dependent drawing. Keep the physical transform
on this Layer so its selection outline follows the displayed card.
Numeric parameter edits address the base. Canvas gestures use the displayed pose
and subtract the offset captured at gesture start before writing changed base
channels. With base rotation 10° and offset 3°, dragging the displayed angle to
20° saves 17°; entering 20° in the base parameter displays 23°. Offsets are derived
presentation values, never implicit keys. Animate only intentional base channels;
constant defaults and generated physical responses need no duplicate tracks.
Offsets are evaluated again from the edited inputs. Anchor compensation uses the
displayed offset, but changing keyed X/Y can also change a motion-derived offset:
that response is recomputed, so a dynamic offset does not promise frozen pixels
after an anchor edit. The host does not invert an arbitrary dependency formula.

### Layer time ranges

Component instances use `{ start, duration?, offset? }` in the containing group's content seconds. `start` is the visible start, `duration` is the visible length, and `offset` is input time at the window start (default `0`). Input time is `u = groupTime - start + offset`; content time is `timeRemap(u)`, or `u` without a curve. Parameters, `useTime()` and children use content time. Visibility uses `groupTime - start` against `[0, duration)`. Moving a group changes its start once, carrying its members without rewriting their local tracks. Left trimming increases start and offset by the same amount and shortens duration; right trimming only changes duration. Keys outside the visible window remain intact. Group membership follows declared component references and native sounds; it is not a separate transform-following link.

Instance timing is editable by default. Set `editableTiming: false` on a component or component-list field to prevent editing its timing in Studio/CLI. `Instance` receives a reference through `value`; it has no custom time prop. The root content instance can also remap time; the output camera keeps the independent project clock.

### Bitmap inputs for Canvas and GPU effects

`Canvas`, `GpuCanvas` and `ThreeCanvas` retain the active MotionHarness instance on their
presentation surface, including when rendered through a React portal. Set `renderOnly`
on a shared drawing or compositing surface to exclude it from Studio picking and
selection outlines. It still draws normally and keeps its authored browser events.
Without `renderOnly`, Studio can pick a surface presented as a single instance.
The layer tree comes from declared editable instances, not from drawing surfaces;
keep a drawing helper in ordinary JSX if it needs no layer row. A panel-only
instance remains available through the layer tree. Use a bound `Layer` around an
object's own 2D bounds for dragging; Studio does not pick individual WebGL meshes
or Canvas pixels.

`Canvas` accepts a React 19 ref. For a raw bitmap input, explicitly set
`textureOptions={{ source: { source: 'bitmap' } }}` for its named `source` input on `GpuCanvas`:

```tsx
const bitmap = useRef<HTMLCanvasElement>(null);
const bitmapOptions = { source: 'bitmap' } as const;
// Inside the Scene:
<Canvas renderOnly ref={bitmap} width={560} height={300} draw={drawParticles} />
<GpuCanvas inputs={{ source: bitmap }} width={560} height={300}
  textureOptions={{ source: bitmapOptions }} graph={graph} />
```

Bitmap mode accepts image, video and canvas elements at their intrinsic pixel
size, following `drawImage` and `texImage2D`. Use the same options with
`await frame.texture(ref.current, { source: 'bitmap' })` inside `Canvas.draw`.
The frame scope waits for tracked GIF/video/Canvas producers, checks Scene
ownership and rejects feedback cycles. CPU consumers receive an owned snapshot;
GPU consumers can directly retain a managed GPU output from the same frame.
Snapshots never clear the authored source. Texture lifetime and device recovery
remain host responsibilities.

CSS backgrounds, borders, transforms, crop and descendants belong to the default
DOM capture mode. Bitmap options reject DOM crop/resize/exclusion fields at type
checking and at runtime. Apply crop, transforms and compositing with ordinary
Canvas calls or explicit shader passes when working with raw pixels.

### Multi-input GPU graphs with standard GLSL

`GpuCanvas` accepts complete GLSL ES 3.00 fragment shaders. Write `#version
300 es`, precision, uniform declarations, an output and `main()` normally. The
host supplies a fullscreen vertex stage with `in vec2 vUV`: normalized UVs use
WebGL's bottom-left origin. Both shader sources are compiled unchanged. An optional
`vertexShader` can supply other varyings: it must generate a fullscreen triangle
from `gl_VertexID` (three vertices, no vertex buffers). Use one fragment output at
location 0. Use `Canvas mode="webgl2"` for general mesh rendering. Numeric values
(including integer, boolean, vector, matrix and numeric-array uniforms) and named
`sampler2D` inputs are bound explicitly; no time or resolution uniforms are injected.
Use `useTime()` and ordinary component props for their values.

```tsx
const shader = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D background;
uniform sampler2D mask;
uniform float strength;
out vec4 color;
void main() {
  vec4 c = texture(background, vUV);
  color = vec4(c.rgb, c.a * mix(1.0, texture(mask, vUV).r, strength));
}`;
// Both refs point to explicit source content, outside the output's subtree.
<GpuCanvas width={1280} height={960}
  inputs={{ background: backgroundRef, mask: maskRef }}
  graph={{ passes: [{
    id: 'glass', fragmentShader: shader,
    uniforms: { strength },
    textures: { background: { input: 'background' }, mask: { input: 'mask' } },
  }], output: { pass: 'glass' } }} />
```

Full shaders use **straight RGBA inputs and outputs by default**. The host converts
at the boundaries to/from its premultiplied internal targets. Set
`alphaMode: 'premultiplied'` when the entire pass uses premultiplied samples/output,
for example for alpha-correct blur. This avoids those conversions. Colors use the
existing sRGB-encoded channel values; no automatic linear-light conversion occurs.
RGBA8 targets may introduce rounding. Standard GLSL `textureSize` reports physical
texture dimensions, including export density. Active uniforms without bindings
fail with their names instead of inheriting another instance's values.

Each pass names its texture dependencies (`{ input: name }` for source refs,
`{ pass: id }` for intermediate results). `size: { width, height }` specifies logical
output pixels; export density applies to every intermediate. Passes may be listed
in any order. The host detects cycles and missing references, schedules reachable
work, releases intermediates after the last consumer and presents only the final
result. Full shaders do not have implicit primary-input, mix or bypass behavior;
express blending in GLSL and select the desired graph output in JavaScript.

There are at most 32 passes and 64 declared inputs. Physical sizes and sampler
counts must fit the device. Texture sampler arrays and uniform blocks are not
supported by the binding interface. CPU/DOM inputs are captured after their
producers finish; same-frame managed GPU outputs can reuse GPU textures. Failed,
cancelled or stale frames cannot replace a completed output; context loss rebuilds
the device and retries with prepared inputs.

### Explicit background content

Give a background element a React ref and use it as an ordinary graph input. Its
internal layout can use flex, grid, positioning and z-index normally. Place the
consumer outside that input subtree, so the source never includes its own result.
If needed, `textureOptions={{ background: { region: { x, y, width, height } } }}`
crops in the source element's local coordinates (top-left, logical pixels).

```tsx
<div style={{ position: 'relative' }}>
  <div ref={backgroundRef} style={{ display: 'flex' }}>
    <Wallpaper /><Clock />
  </div>
  <div style={{ position: 'absolute', inset: 0 }}>
    <GpuCanvas inputs={{ background: backgroundRef }}
      width={1280} height={960} graph={glassGraph} />
  </div>
</div>
```

This captures the referenced content, not an inferred DOM paint-order backdrop.
For multiple glass controls, share an explicit background ref or graph result.
Self-feedback, cross-Scene refs and cyclic producer dependencies produce errors.

### Replaceable image/video fields

`field.asset({ label: 'Wallpaper', accept: ['image', 'video'], default: image })`
allows either kind in one field. Studio's picker and upload replacement, CLI
validation and saved documents use the declared accepted kinds. Render with
`Image` or `Video` according to the reference's `kind`; an asset reference always
retains its actual kind. Changing the accepted set still requires normal schema
migration; simply reordering the same accepted set does not.

### Native inputs inside custom controls

Custom controls can compose the host's existing inputs with the `renderField`
render prop: `renderField(childReference, 'wallpaper')`. The same asset picker,
color editor and numeric editor are used as in PRO. The field must be within the
control's declared parameter/child scope. Changes retain the control's build,
revision and time checks; computed fields are read-only. Use ordinary JSX and
`commit([...])` for explicitly linked edits to multiple child fields.

### Explicit authoring contracts

- CSS easing names use CSS curves and outgoing (left-key) interval easing.
  `quad-in`, `quad-out` and `smooth` are explicitly mathematical alternatives.
- Sequence `spacing: 'fixed'` preserves item duration/stagger; `spacing: 'fit'`
  uses a total duration and rejects a nonpositive item window. No silent cap.
- `useSequenceProgress({mode:'scale'|'override', value})` makes composition explicit;
  the presence of a keyframe never changes that operation.
- Colors accept portable hex and rgb()/rgba() forms, plus transparent/black/white.
  Other syntax is rejected on declaration/edit. All accepted forms use the same
  premultiplied-sRGB interpolation; `var()` and currentColor are not portable values.
- `field.asset({accept:'image', ...})` retains the image kind in inferred component
  props. `AssetReference<'image'>` names it explicitly when needed. Texture/frame
  effects accept image references; video/font references fail at compile time.
- CSS/SVG effects expose effect-specific `intensity`. Pixel result mixing belongs
  in a GPU shader using explicit textures and GLSL `mix()`. `blend-mode` has only
  `enabled` and `params.mode`; it has no intensity field or intensity track.
- `computed` declarations can name `dependencies`; derived values are evaluated
  in dependency order, with cycle errors. Their parameters need not be animatable
  unless they will later be baked to editable tracks.
- Layer scales follow CSS: negative values mirror, zero collapses, and animation
  may cross zero. This applies to structured and independent editable transforms.
  Numeric edits/reset remain available; only inverse-dependent canvas gestures
  are disabled when the corresponding layer or ancestor matrix is singular.
  Proportional linked edits cannot recover a ratio from a zero source axis:
  unlink the axes for independent numeric edits, or reset their scale.
- DOM refs point to presentation elements. `Canvas.draw` receives the actual
  drawing context and `output` presentation canvas. A texture returned by
  `frame.texture` has `lifetime:'frame'`; await its `snapshot()` to retain an owned
  ImageBitmap and close that bitmap when finished. Drawing state is frame-local.
- DOM wrappers forward refs, events, aria-* and data-*; declared geometry owns
  transform/pivot/opacity/size, while ordinary styling remains ordinary CSS.
- `oscillate.phaseCycles`, text units `whitespace-token`/`newline`, and counter
  rounding `half-away-from-zero` explicitly name their units/semantics. Counter
  decimal/group separators are configurable.
- A reusable component can declare `fonts: [fontDefinition]`; discovery collects
  them for preparation, so its consumer need not repeat the registration.
- Host integration protocols live at `@motionharness/sdk/host`, separate from the
  root authoring interface. GPU uniform values also accept Float32Array,
  Int32Array and Uint32Array.

### Explicit structured layer bindings

`<Layer value={geometry} binding="box" />` uses the declared geometry field for
canvas editing, with the same top-left and pixel-pivot semantics as CSS.
`<Layer value={transform} binding="placement" />` binds a structured transform.
For independent numeric fields, use `bindings="parameters"` or an explicit axis
mapping. Omitting a binding renders normally without guessing ownership from
equal values. Computed fields remain read-only until baked. These forms share
one `Layer` entry point; no separate geometry or legacy layer implementation is
required.

Generic scene/job/render contracts live in the type-only
`@motionharness/sdk/host/render` entry. It has no React or DOM type dependencies,
so Node renderers can use it with ES/Node libraries only. Browser frame ports and
providers remain in `@motionharness/sdk/host`.

### Three.js / React Three Fiber

The optional `@motionharness/sdk/three` entry exports `ThreeCanvas`. Install the
tested peer versions `three@0.180.0`, `@react-three/fiber@9.8.1` and, for TypeScript,
`@types/three@0.180.0`. Use React/React DOM 19 and a matching current MotionHarness host.
Plain 2D projects do not need these peers. Close and reopen the project after adding them.

For editable colors, use `materialColor` from the same entry:
`<meshStandardMaterial {...materialColor(color)} />`. It converts every supported
MotionHarness CSS color (including eight-digit keyframe colors) into Three-compatible RGB,
`opacity` and `transparent`. Three.Color has no alpha channel and does not parse
eight-digit hex. For emissive/shader colors use `materialColor(color).color` and
apply its opacity explicitly where your effect needs it. The helper never patches
Three.js or changes color interpolation.

```tsx
import { useTime } from '@motionharness/sdk';
import { ThreeCanvas } from '@motionharness/sdk/three';

function Ring({ speed = 0.5 }) {
  const time = useTime();
  return <mesh rotation={[0, time * speed, 0]}>
    <torusGeometry args={[1, 0.15, 24, 96]} />
    <meshStandardMaterial color="#35e986" metalness={0.6} roughness={0.3} />
  </mesh>;
}
// Within an ordinary composition component:
<ThreeCanvas width={640} height={360} camera={{ position: [0, 0, 5] }}>
  <ambientLight intensity={0.5} />
  <directionalLight position={[3, 4, 5]} intensity={2} />
  <Ring />
</ThreeCanvas>
```

ThreeCanvas accepts `camera`, `orthographic`, `shadows`, `linear`, `flat` and
ordinary canvas DOM attributes/ref. Width/height default to composition dimensions
and use logical pixels. The host owns DPR, the renderer/context and frame loop;
`gl`, `frameloop`, `dpr`, `size`, `events`, `performance` and `onCreated` overrides
are rejected. Configure scene objects using normal R3F components and `useThree`.
The first release does not connect R3F pointer/raycast events or WebXR.

`useTime`, `useAsset`, parameter sampling and ordinary React context work inside
the 3D tree. `defineComponent`/`Instance` can render R3F content with independent
saved parameters and local start/offset. Use a Three.js `group` for its transforms;
DOM `Layer` belongs outside ThreeCanvas. 3D units and radians keep their standard
meaning. Studio edits declared fields; it does not provide a 3D gizmo. 2D layer
order does not override Three.js depth ordering.

Simple animations use `useTime()` in JSX. Heavy per-frame work may use R3F's
`useFrame` from `@react-three/fiber`. Its clock is the containing ThreeCanvas's
local time; nested MotionHarness instances use MotionHarness `useTime()` for their own local time.
The R3F clock does not run on wall time. Delta is zero on the first/repeated frame
and signed elapsed seconds between subsequent draws, including negative seeks.
Calculate final state from absolute time; incremental physics, independently
created clocks and temporal-feedback effects are not made seekable automatically.
Global R3F frame effects are not advanced across unrelated scenes.

For a managed image, use standard `useLoader(TextureLoader, useAsset(image))`.
ThreeCanvas waits for its default Suspense boundary, descendant effect setup and
registered MotionHarness async frame work before advancing R3F and presenting a completed
frame. An explicitly nested author Suspense boundary retains normal React fallback
semantics: that fallback is authored content. Unregistered asynchronous work or
async R3F `useFrame` callbacks are not a completion signal; use MotionHarness `useFrame` for
awaitable preparation. Resource failures reach the frame barrier; incomplete frames
do not replace the last completed preview. Preparation has a 20-second timeout.

A ref points to the prepared presentation canvas. It can be sampled by Canvas or
GpuCanvas with `source: 'bitmap'`; consumers wait for the same-frame 3D producer.
The host rebuilds the R3F root on WebGL context loss, so create GPU-dependent
resources in effects and release them in cleanup. JSX resources follow R3F ownership;
external primitives, loader caches, cloned textures and custom postprocessing targets
retain their normal explicit ownership. Standard positive-priority R3F frame callbacks
can render a composer; the same frame barrier covers that draw.

GLTF/GLB original management, animated video/GIF textures, physics and WebXR are not
included in this first integration.

## Audio-driven editable scenes

By default, add native audio clips to content groups through Studio or the CLI so users can duplicate, trim, delete, and reparent them. Use `defineAudioComponent({id, asset})` only when audio is part of a component contract (for example, a template's fixed soundtrack). Source-declared audio still supports ordinary parameter edits and open timing windows, while structural edits go through component lists or source contracts. Volume, pan, and mute participate in the same instance and keyframe model; the host handles decoding, monitoring, and mixed export. Custom media components may declare `audio` / `video` field bindings; `Video` remains muted by default unless its embedded audio is explicitly enabled.

When authoring audio-driven motion, declare independently editable visual instances and parameters from the first draft—Studio reads declared components directly rather than promoting plain JSX wrappers into layers:

```tsx
import {
  defineComponent, defineComposition, defineAudioComponent, field, Instance,
  Layer, basicTransformParameters, basicTransformValue,
} from '@motionharness/sdk';
import voice from './assets/voice.wav';

const Voice = defineAudioComponent({id: 'voice', asset: voice});
const Title = defineComponent({
  id: 'title',
  parameters: {
    text: field.text({label: 'Title', default: 'Turn ideas into motion'}),
    ...basicTransformParameters({animations: {
      y: {keyframes: [{time: 0, value: 24}, {time: 0.4, value: 0}]},
      opacity: {keyframes: [{time: 0, value: 0}, {time: 0.4, value: 1}]},
    }}),
  },
  component: values => <Layer bindings="parameters" value={basicTransformValue(values)}>
    <h1>{values.text}</h1>
  </Layer>,
});
const Scene = defineComponent({
  id: 'scene',
  parameters: {
    title: field.component({label: 'Title', component: Title, timing: {start: 0.6}}),
    voice: field.component({label: 'Voiceover', component: Voice}),
  },
  component: ({title, voice}) => <div style={{width: '100%', height: '100%', display: 'grid', placeItems: 'center'}}>
    <Instance value={title}/><Instance value={voice}/>
  </div>,
});
export default defineComposition({id: 'narration', component: Scene, width: 800, height: 450, fps: 30, duration: 3});
```

Duration and cue offsets should come from actual source media and cues supplied by the user or agent. Keep original audio pacing by default and align visual windows or keyframes to speech/beat markers. Place jointly retimed elements in the same time group; reserve root-group remapping for whole-composition speed changes rather than individual cues.

All groups and instances support shared time remapping, and `useTime()` reads the remapped content seconds. Public types include `TimeRemap`, `TimeRemapKeyframe`, `TimeMarker`, and `MarkerUpdate`. Curves clamp to endpoints outside their range, and frozen audio outputs silence. `resample` varies pitch with speed and supports reverse/nonlinear curves; `preserve` supports forward piecewise-linear speed changes and silent holds and explicitly rejects unsupported curves.

AI markers follow the `TimeMarker` / `MarkerUpdate` contract. Beyond project and source times, `timeSpace: "none"` represents a general note without a timestamp, target, anchor, or screenshot, and `timeSpace: "object"` represents an untimed note bound to a stable `target` (instance, component, parameter, or native `timing` / `time-remap` track). Canvas markers record project time and global canvas pixel coordinates in `anchor`. `requestVersion`, original `context`, agent progress notes, and completion state are owned by the shared edit kernel—authoring code does not write them directly. After verifying edits, an agent confirms completion via `mh marker complete` (`onResolve: "delete"` removes the marker on confirmation unless retained), or records intermediate status with `mh marker edit --json '{"operation":"progress",...}'`. See the [AI marker contract](https://github.com/MotionHarness/motionharness/blob/main/docs/architecture/audio-and-time.md#ai-标记接口) for full schemas and examples.

Values in marker `context` reflect stored data rather than evaluated frame values, and list-level `revision`/`buildId` never replace per-marker `requestVersion`. Reject stale-version completions by re-reading the marker and handling updated instructions. After installing the CLI, read the full workflow via `mh skill --reference audio --section "Reading and editing markers"`.

Speech transcription and beat analysis are supplied by the agent; the SDK and CLI include no audio-analysis models. Use `mh audio context` to inspect source audio, clips, and time paths, and `mh marker edit/list` to read and update markers. The bundled `mh-author` skill includes `pro/assets/narrated-scene.tsx` as a complete narrated scene example.

When generating project schemas, the host reserves component ID `mh.audio` (even in projects without audio); authored components must not use this ID. Native audio contracts are exposed only through `@motionharness/sdk/host`. Documents upgrade to version 2 when using audio or time-remap curves, and version 3 when using `curveSlice`; the schema version intentionally stays upgraded after removing those features so older readers do not misinterpret newer data.

Pro split requests use AI markers with `intent: {kind: "pro-edit", controls?: ["content", "transform", "appearance", "animation"]}`. `controls` expresses the requested editing capabilities rather than parameter names or automatic conversion directives; free-form notes stay in `notes`. Follow the [Pro conversion guide](https://github.com/MotionHarness/motionharness/blob/main/products/cli/skills/mh-author/pro/conversion.md) to adapt and verify source code, then complete the marker via `mh marker complete` with the host `handoff` result. Local inter-project paths stay under `.mh` and never enter SDK animation data or portable `.vmg` archives.

## License

`@motionharness/sdk` is licensed under [MIT](https://github.com/MotionHarness/motionharness/blob/main/products/sdk/LICENSE). See `LICENSE`, `NOTICE`, and `THIRD_PARTY_NOTICES.md` included with this package.
