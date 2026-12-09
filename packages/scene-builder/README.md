# MotionHarness Scene Builder

Standalone Rust scene builder (`rlib`, `cdylib`, and CLI binary) powered by Rolldown, Oxc, and Lightning CSS for Standard and Pro MotionHarness projects, delegating Pro typechecking to the official native TypeScript 7 (`tsc`) binary in a cancellable child process run in parallel with bundling.

## Isolation

This crate declares its own `[workspace]` and `Cargo.lock` so `rolldown`'s `serde_json/arbitrary_precision` feature remains isolated from `chromiumoxide`-based host runtimes. Native hosts load the compiled shared library dynamically via the `mh_scene_build_v1` C ABI (`mh-project-store::build_cache::RolldownDylibBackend`).

## Protocol

Outputs the unified `BuildArtifactManifest` v1 JSON schema for both standalone host runtimes (`frame.js`, `capture.js`, `discovery.js`) and prebuilt CLI shells (`prebuiltHosts: true`, `mode: "platform"`), and exposes `mode: "sdk-reference"` (`sdk_reference`) for pure-Rust Oxc `.d.ts` SDK symbol inspection without Node.js or JS TypeScript. Custom `vite.config.*` files are explicitly rejected. For Pro projects, hosts provide `typecheckerPath` (or set `MH_TYPECHECKER_PATH`) pointing to the bundled TypeScript 7 native `tsc` binary.
