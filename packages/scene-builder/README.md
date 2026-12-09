# MotionHarness Scene Builder

Standalone Rust scene builder (`rlib`, `cdylib`, and CLI binary) powered by Rolldown, Oxc, Lightning CSS, and `tsrs` for controlled Standard and Pro MotionHarness projects.

## Isolation

This crate declares its own `[workspace]` and `Cargo.lock` so `rolldown`'s `serde_json/arbitrary_precision` feature remains isolated from `chromiumoxide`-based host runtimes. Native hosts load the compiled shared library dynamically via the `mh_scene_build_v1` C ABI (`mh-project-store::build_cache::RolldownDylibBackend`).

## Protocol

Outputs the unified `BuildArtifactManifest` v1 JSON schema shared with `@motionharness/builder`'s Vite compatibility path, distinguishing capability mismatches (`compat_required`) from genuine author or SDK errors (`error`).
