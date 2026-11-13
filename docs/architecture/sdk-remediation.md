# SDK contract remediation

Status: all 18 review items implemented and verified (2026-09-25).
This ledger covers the sixteen review findings and two additional naming/units
observations. The table links each decision to implementation and focused evidence.
Historical iPhone migration/visual acceptance is recorded separately in
[rust-authoring-replay.md](rust-authoring-replay.md).

## Investigation before changing geometry and layout

- Independent scalar tracks are an explicit product requirement in
  `docs/ARCHITECTURE.md`: x/y/rotation/opacity must remain
  independently editable. Composite transform/geometry contracts are earlier
  authoring mechanisms, not a reason to preserve multiple component factories.
- Pixel anchors were deliberately introduced by `0e595c6` and documented in
  `docs/TIMELINE_INTERACTIONS.md`. They remain stable when width/height changes.
  Keep pixel pivots; do not revert them to normalized fractions. Path attachment
  fractions are a different operation and must be named explicitly.
- Composition-relative percentages are evaluated without measuring browser layout.
  This supports deterministic CLI geometry edits, but does not have CSS percentage
  semantics. Standard React/CSS layout and editor coordinates must not share an
  ambiguous `percent` name.
- Zero scale is singular: Studio's `inverseLinear`, resize and anchor gestures
  require an inverse. Negative scale is invertible when both axes are nonzero.
  Implemented behavior: finite signed scales are valid rendering and editable
  values, including animated zero crossings. Only inverse-dependent gestures are
  disabled, with a reason and numeric editing/reset available. No epsilon replaces
  zero. A singular parent prevents all screen-space gestures; a singular layer
  prevents resize/anchor dragging, while move/rotation stay available. Selection
  outlines retain collapsed layers. Small nonzero matrices are normalized before
  inversion instead of being rejected by an absolute determinant threshold.
  A linked proportional edit from zero has no defined ratio: it gives an explicit
  unlink/reset instruction, rather than guessing a 1:1 ratio. Independent numeric
  edits remain available.
- Container cells wrap independently positioned children. Fixed cells preserve
  each child's coordinates and avoid implicit scaling. This is a real layout
  use case, but `row/column/grid` currently conceal the fixed-cell contract.
  Use explicit fixed-cell layout names and normal CSS flex/grid for the cell
  placement. Ordinary content layout remains ordinary JSX/CSS.

## Changes and acceptance ledger

| # | Completed decision | Implementation | Focused evidence |
| --- | --- | --- | --- |
| 1 | One layer and GPU entry; unified graphic/media/container factories; no compatibility renderer | SDK `index.ts`, `authoring-runtime.ts`, `basic-*.ts` | `contracts.test.mjs`, `basic-*.test.mjs`, Core `composition-gpu.test.ts` rejects removed shader forms |
| 2 | CSS easing names have CSS meanings; mathematical names stay explicit | SDK `easing.ts`, Rust `animation.rs` | SDK easing reference vectors; Rust `authoring.rs` |
| 3 | Easing belongs to the outgoing interval, including step-start at the boundary | Core `keyframes.ts`, Rust `animation.rs` | `composition-contract-semantics.test.ts`, Rust authoring tests |
| 4 | Explicit fixed/fit staggering; impossible fit windows fail without switching policy | SDK `sequence.ts`, Rust `collections.rs` | SDK `sequence.test.mjs`, Core `composition-sequence.test.ts` |
| 5 | Explicit inherit/scale/override progress composition | SDK `useSequenceProgress`, Rust sequence edits | Core `composition-sequence.test.ts` includes animated progress |
| 6 | CSS top-left coordinates, local pixel pivots, `composition-percent`, path/fixed-point fractions explicitly distinguished | SDK `geometry.ts`, Rust `geometry.rs` | SDK geometry tests, WASM comparison tests, native geometry verifier |
| 7 | Signed/zero scales throughout editable values, numeric panels and animation; gesture restrictions only at inverse operations | SDK values/basic/media; Rust values; Studio canvas/parameter/value-graph code | SDK geometry/repeat, Core geometry/transform, Studio numeric/gesture tests; `verify-signed-scale.mjs` |
| 8 | Effect strength is `intensity`; pixel-result mixing uses explicit GLSL. Blend mode has `enabled` and `mode`, with no redundant intensity | SDK effects/rendering, Rust effect validation/edits, Studio effect panel | SDK effects, native/WASM authoring, Studio panel, all-effects native PNG verifier |
| 9 | One portable color subset with early rejection; premultiplied sRGB interpolation | SDK `color.ts`, Rust `color.rs` | SDK/Core/Rust color vectors and invalid-color tests |
| 10 | Field/command types reject invalid combinations; effect instances and tracks retain their effect-specific parameter/value types; image-only effect assets and accepted-kind asset fields are typed | SDK authoring types and mapped `EffectSpec`/`EffectInstance` types | `authoring-consumer.tsx` compile assertions, runtime/native validation tests |
| 11 | Explicit scalar or structured bindings; no value-equality ownership inference | SDK `Layer`, runtime binding metadata | SDK basic-property tests and Core structured/computed layer tests |
| 12 | Canvas ref names its presentation element; draw receives context; borrowed textures have explicit lifetime and owned snapshots | SDK frame contracts/runtime, Core frame/texture scopes | Core canvas/texture/frame and GPU lifecycle tests |
| 13 | DOM presentation components forward matching React refs/attributes; owned geometry and resource properties are explicit | SDK Layer/Canvas/GpuCanvas/Image/Video/Mask/EffectStack | Consumer types and DOM forwarding regression tests |
| 14 | Fixed-cell layouts are named `cells-row`, `cells-column`, `cells-grid`; ordinary layouts use JSX/CSS | SDK `basic-container.ts` | `basic-container.test.mjs` checks layout, child identity and time |
| 15 | Computed dependency order, cycles and read-only ownership are explicit | SDK declarations, Core `computed.ts`, Rust driver validation | Core contract-semantics/keyframe/bake tests |
| 16 | Author SDK separated from host protocols and DOM-free renderer contracts | SDK root, `/host`, type-only `/host/render` exports | SDK consumer tests and renderer Node contract compilation |
| 17 | Explicit tokenization, counter rounding/separators, phase units and reusable-component fonts | SDK text/counter/motion/fonts | SDK text/counter/motion/font/graphic tests |
| 18 | One complete GLSL ES 3 interface; standard typed numeric uniform arrays | SDK GPU types/runtime, Core GPU graph/session | Consumer compile checks, graph/lifecycle tests and native GPU verifier |

Numeric ranges and external JSON still require runtime validation, as in ordinary
TypeScript APIs. The public effect union does not hide dynamic host validation
behind permissive author-facing index signatures. Native edits identify effects
by persisted IDs and validate against their actual type in Rust.

## Familiar usage and deliberate boundaries

```tsx
// CSS transform semantics: mirrors and collapse are valid, including animation.
<Layer value={{x: 100, scaleX: -1, scaleY: 0}} />

// CSS mix-blend-mode semantics: enabled is the only on/off switch.
const blend = createEffect({type: 'blend-mode', params: {mode: 'screen'}}, 'blend');
blend.enabled = false;
// Fractional result mixing is authored with GLSL mix(original, processed, amount).
```

Pixel pivots and composition-relative percentages remain intentional editing
coordinates, with distinct names. They are not aliases for CSS percentage units.
Fixed-cell containers preserve each child's local coordinates. Independent scalar
tracks remain necessary for timeline editing. Camera/viewport zoom and box
width/height retain positive ranges because their geometry is distinct from CSS
layer scale.

## DOM forwarding contract

Public DOM components accept the matching React ComponentPropsWithRef, excluding
only host-owned resource/time/context properties. ref points to the documented
presentation element; Canvas.draw receives the drawing context. Host-owned CSS
transform/opacity/size is bound explicitly; remaining CSS, events, aria-* and data-*
are forwarded. Resource registration and disposal remain host responsibilities.

## Verification commands and project evidence

The focused regressions are part of the shared suite (including compile-time
consumer assertions and DOM forwarding), and native CLI contract descriptions
are checked against the updated declared schemas. The registry digest and the
targeted capability fixture were changed only for signed scales and the missing
blend intensity field; expected mutation results were not regenerated from Rust.

```sh
pnpm test --suite=shared
pnpm test --suite=cli
cargo test --manifest-path packages/edit-kernel/Cargo.toml
node products/cli/tests/verify-signed-scale.mjs /tmp/mh-signed-scale
node products/cli/tests/verify-effects.mjs /tmp/mh-effects
node scripts/verify-sdk-projects.mjs /tmp/mh-sdk-projects /path/to/iphone-duo-project
```

The project verifier copies source/data into isolated workspaces. Both repository
examples pass preview, PNG export and package/reopen with identical decoded pixels.
For iPhone, it uses the same source/data with the current and previous SDK archives,
preserving user edits. At 0, 0.8, 2.15, 3.5, 4.85, 6.2 and 7.9 seconds, the current
SDK comparison changes at most 22 channels per frame, by at most 2/255. Reopened
exports differ by at most 2/255 as well. This is capture rounding tolerance, not a
claim that every iPhone export is byte-for-byte identical. All project previews
report no page errors.

The signed-scale verifier checks actual mirrored/collapsed CSS bounds and PNG
colors, an exact zero crossing, a Studio-origin transaction and undo, and
checkpoint/package/reopen. CLI-origin edits intentionally remain outside the
Studio undo stack, as specified by the mainline history model.

Final local results: shared workflow 16/16 tasks; SDK 57, Core 145, Studio 254,
Renderer 61 tests; Core/Studio test-inclusive typechecks pass. Native CLI Rust
28 passed with one explicitly opt-in Chrome unit; CLI integration/telemetry 23
passed. Shared Rust authoring tests 5 passed. The signed-scale and all-effects
native verifiers pass, along with both repository examples and the iPhone checks
above. No compatibility renderer or mutation fallback was introduced.

Asset-kind follow-up: `field.asset` infers its accepted kind(s), rejects incompatible
defaults, and carries the kind into component props. Texture/frame effects require
`AssetReference<'image'>`; text/media factories declare their supported asset kinds.
Template, example and iPhone import declarations were updated together. Their
current-SDK typechecks pass. All 29 emitted SDK JavaScript files are byte-identical
to the SDK archive used by the final signed-scale/effects/project render verifiers;
this follow-up changes declarations and compile-time checks only.
