# Native authoring replay onto the Rust mainline

The SDK and preview changes were replayed onto `fb5ec39` (including the Rust
daemon/WASM migration `19ffefd`). Editing algorithms remain in the shared Rust
crate. TypeScript adapters call the kernel; React rendering and author callbacks
remain JavaScript. Deleted Node Host and TypeScript mutation implementations were
not restored.

## Contract mapping

| Authoring contract | Rust implementation / host integration | Evidence |
| --- | --- | --- |
| Standard CSS easing, outgoing keyframe easing, premultiplied color interpolation | `animation.rs`, `color.rs` | Native authoring tests, SDK tests, shared document vectors |
| Explicit mixed-media asset acceptance | `values.rs`, `migration.rs`, native asset replacement and capability schemas | Native + WASM tests and real asset workflows |
| Top-left geometry, pixel pivots, `composition-percent`, `fixedFraction` | `geometry.rs`, `values.rs`, native capability registry | SDK/WASM geometry comparisons and real pointer/edit/export test |
| Effect `intensity`, blend `enabled`/`mode`, portable color validation | `effects.rs`, `selection.rs`, `values.rs` | Native/WASM mutation tests and all fifteen effects exported |
| Fixed/fit sequence spacing and explicit override mode | `collections.rs`, thin TS adapter | Shared contract vectors and generated-track rendering tests |
| Explicit parameter ownership | Unified `Layer` binding metadata; native computed-driver rules | SDK type checks, geometry dragging, baking and reset tests |
| Raw bitmap inputs, atomic preview, coalesced scrubbing | Browser frame scope and Studio | GPU export/recovery, preview scheduling and pointer tests |

`Layer` is still the sole entry point. `binding="box"` binds a structured geometry
or transform; `bindings="parameters"` binds independent numeric fields. Binding
ownership is declared, not inferred from equal values. This preserves the Rust
mainline's structured-geometry gestures without restoring `GeometryLayer`.

Custom controls reuse one validated, immutable render snapshot across native
fields. Each write still goes through fresh scope/version checks and the native
kernel. This avoids repeating full WASM document validation per field per frame.

## Test provenance

The 69 mutation vectors and 91 easing values in `domain-contract.json` were
updated using the independent, pre-rebase TypeScript implementation at
`0bcb9d3` and the current SDK. The Rust code under test did not generate its own
expected mutation results. Capability expectations were updated for the declared
new names and fields. Both native Rust and WASM consume the shared vectors.

Additional tests compare Rust/WASM geometry against SDK helpers, cover mixed
media, invalid portable colors, blend switch/track validation, outgoing easing, and
canonical asset-accept ordering. Integration verifiers retain mainline's shared
native CLI harness and observe the visible preview buffer, not a parked buffer.

A CSS `color-mix()` typo and alpha suffixes appended to already-normalized colors
were found during integration and corrected. No compatibility renderer, mutation
fallback, per-animation host rule or pre-rendered animation cache was added.

## Verified integrated checkpoint

- SDK: 54 tests; Core: 142 tests; Studio: 247 tests; Renderer: 61 tests.
- Native CLI Rust: 28 passed; one Chrome unit is explicitly opt-in. Real Chrome
  is exercised by the native integration and export tests instead.
- Shared edit-kernel native authoring tests: 3 passed; WASM consumes the same
  mutation vectors and additional SDK geometry/validation comparisons.
- Native authored actions/controls/bake, sessions, package, assets/preview, export,
  daemon, Checkpoint and project-opening suites passed.
- Real geometry, all fifteen effects, GPU graphs, bake, property follow, path
  follow/trim and motion verifiers passed with export and package/reopen checks.
- Runtime-stress light/baseline/stress and diagnostic-build isolation passed.
- iPhone native-daemon exports at 0, 0.8, 2.15, 3.5, 4.85, 6.2 and 7.9 seconds
  are pixel-identical to the accepted pre-replay PNGs; playback measured 24.6 presented frames/s (P95 47.5 ms).
- Final isolated pointer scrubbing made 119 presentations for 120 moves, settled
  to the final target in 3 ms, and reported no page errors; P95 presentation gap
  was 66.7 ms (maximum 80.4 ms).

The pre-replay branch is retained locally as
`codex/native-sdk-before-rust-replay`. PR #20 is updated on the same feature
branch using a lease-protected push after verification.

## Build and test boundary fixes

The shared test suite also checks generic renderer contracts in Node without
DOM libraries. Generic types now have the canonical type-only
`@motionharness/sdk/host/render` export, separate from browser frame ports; the
renderer contract test remains strict and passes without DOM ambient types.

The explicit Core build task now retains its SDK build dependency. This prevents
a warm WASM build from racing SDK artifact generation. The Turbo graph test
asserts the dependency, and `pnpm test --suite=shared` passes as a whole.
