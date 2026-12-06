# Core third-party notices

This workspace package implements document rules, commands, animation, scene
runtime, graphics and effects for MotionHarness. Browser entries use React and
React DOM (MIT) as peer dependencies. SDK types refer to React declarations.

## Runtime dependencies

| Dependency | Version | License |
| --- | --- | --- |
| @noble/hashes | 2.0.1 | MIT |
| @soundtouchjs/core | 2.1.1 | MPL-2.0 |
| @soundtouchjs/interpolation-strategy-lanczos (transitive) | 2.1.1 | MPL-2.0 |
| mediabunny | 1.60.0 | MPL-2.0 |

- `@noble/hashes` is copyright (c) 2022 Paul Miller (MIT): https://github.com/paulmillr/noble-hashes
- SoundTouchJS is used through its public PCM Stretch API (MPL-2.0): https://github.com/cutterbl/SoundTouchJS
- Media container parsing and decoding use Mediabunny (MPL-2.0): https://github.com/Vanilagy/mediabunny

## Embedded WASM edit kernel

Building `@motionharness/core` compiles `packages/edit-kernel` (`mh-edit-kernel`)
to WebAssembly (`wasm32-unknown-unknown`) and embeds the resulting module into
`dist/generated/edit-kernel.js`. Its statically linked Rust crate dependencies
are pinned in `packages/edit-kernel/Cargo.lock` and include:

- `anyhow` (1.0.104) — MIT OR Apache-2.0
- `equivalent` (1.0.2) — Apache-2.0 OR MIT
- `hashbrown` (0.17.1) — MIT OR Apache-2.0
- `indexmap` (2.14.2) — Apache-2.0 OR MIT
- `itoa` (1.0.18) — MIT OR Apache-2.0
- `memchr` (2.8.3) — Unlicense OR MIT
- `serde` / `serde_core` (1.0.229) — MIT OR Apache-2.0
- `serde_json` (1.0.151) — MIT OR Apache-2.0
- `zmij` (1.0.23) — MIT

CLI release builds collect crate license notices for both `products/cli` and
`packages/edit-kernel` under `licenses/rust/`.

## Development dependencies

| Development dependency | Version | License |
| --- | --- | --- |
| TypeScript | 5.9.3 | Apache-2.0 |
| Vitest | 4.1.11 | MIT |
| @types/react | 19.2.14 | MIT |
