# MotionHarness standalone media tools

The MotionHarness-authored rebuild materials identified in LICENSE are licensed
under 0BSD so recipients can use, modify and redistribute the recipe. Upstream
media sources and modified FFmpeg retain their respective licenses. The native
MotionHarness application is licensed under GPL-3.0-only.

This recipe builds FFmpeg and ffprobe as separate executables for macOS arm64,
macOS Intel x64, or Windows x64. MotionHarness starts them with ordinary CLI arguments and media
streams; it does not link their libraries into the Rust host. Only the explicitly
listed external libraries are enabled. GPL, nonfree, version3, networking and
automatic dependency discovery are disabled. dav1d supplies software AV1 input
decoding, so media inspection does not depend on an AV1-capable GPU. FreeType is used under the FTL.
Parts of this software are copyright © The FreeType Project (www.freetype.org).
All rights reserved.

Prerequisites: Node 22.15+, C/C++ compiler (Apple Clang on macOS; MinGW-w64 GCC on
Windows via MSYS2), CMake 3.25+, Ninja, Meson and make. Intel macOS and Windows
also need NASM on PATH; Windows also needs bash and GNU tar. Build tools are not
installed or run on an end user's machine.

```sh
node products/cli/release/media/build.mjs --work .tmp/media-build
```

All source archives are pinned by URL and SHA-256 in sources.json. Supply
`--source-cache <directory>` to rebuild offline from the archives supplied with
MotionHarness. The recipe builds its own pkgconf and static libraries without
using Homebrew/MSYS2 media libraries. The upstream FFmpeg tag archive's VERSION
file is generated as `9.0.2`. The included, hash-checked patch lets FFmpeg's
Kvazaar wrapper accept even output dimensions. It aligns the internal input
buffers to Kvazaar's 8-pixel blocks and replicates edge pixels, matching the
upstream CLI. The HEVC conformance window preserves the authored output size;
the composition is not resized. Both the original sources and the patch accompany every binary.

The result includes `media/ffmpeg[.exe]`, `media/ffprobe[.exe]`, the binary hashes,
configure line and compiler versions in media-build.json, and complete upstream
archives, notices and this rebuild recipe under licenses/media. Those materials
are embedded in the CLI along with the tools, so recipients receive the sources
even when using the single-file distribution offline. The full upstream source
archives include optional components that are disabled in the shipped build.

Windows also includes the installed MinGW CRT, headers, winpthreads and GCC
runtime notices (including the GCC Runtime Library Exception) under
`licenses/media/notices/toolchain`. Their file hashes and MSYS2 package versions
are recorded in build.json. The media library sources remain the pinned archives;
the compiler is an unmodified external build prerequisite.

FFmpeg and its LGPL components remain under their respective licenses. Users
can rebuild the standalone tools and select them with MH_FFMPEG and MH_FFPROBE;
these overrides do not require changing the immutable host cache or a vendor
signature. No restriction in MotionHarness's license removes the rights granted
by third-party licenses. Corresponding sources and notices are not substitutes
for separately assessing codec patents, trademarks or distribution contracts.

The browser renderer and its AAC WASM extension are not part of this build. They
remain separately maintained in packages/renderer. Native CLI 0.0.25 did ship
that extension: its exact FFmpeg revision and rebuild/replacement materials still
need verification, as recorded in packages/renderer/THIRD_PARTY_NOTICES.md.
Removing it from later releases does not resolve that earlier distribution.
