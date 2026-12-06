# Renderer third-party notices

MotionHarness-authored capture and surface implementation is subject to the accompanying LICENSE notice. This package declares its dependencies instead of copying their source into its tarball.

This package is source-only. Its `prepack` command blocks normal npm/pnpm
packaging while the AAC corresponding-source and replacement checks below are
unresolved. The native CLI release dependency audit also rejects this package
and the AAC extension. Local development does not establish redistribution
clearance; do not bypass these guards to publish a browser build.

| Dependency | Version | License |
| --- | --- | --- |
| Mediabunny | 1.60.0 | MPL-2.0 |
| @mediabunny/aac-encoder | 1.60.0 | MPL-2.0; bundled FFmpeg AAC encoder LGPL-2.1-or-later |
| React / React DOM (peer dependencies) | 19.x | MIT |
| MH Core (internal dependency) | Workspace version | Existing MH license notices |

The independent browser package preserves its dependency declarations and license materials. Native CLI releases after the browser-export separation exclude this package and the AAC extension; version 0.0.25 did include them. TypeScript, Vitest, jsdom, Testing Library and React type declarations are development dependencies with their own license files. Browser audio exports load the AAC extension. Its pinned FFmpeg AAC-LC implementation supplies the documented 1024-sample encoder delay. Source: https://github.com/Vanilagy/mediabunny/tree/v1.60.0/packages/aac-encoder .

The FFmpeg library license is included in `licenses/FFmpeg-LGPL-2.1.txt`. The unmodified AAC extension package includes its bridge source and rebuild instructions in README.md; its upstream compiled artifact is retained as shipped by Mediabunny. FFmpeg upstream source is available from https://git.ffmpeg.org/ffmpeg.git and the extension source/rebuild recipe from https://github.com/Vanilagy/mediabunny/tree/v1.60.0/packages/aac-encoder . The embedded module identifies libavcodec as Lavc62.23.103; the extension's README does not pin the corresponding FFmpeg commit. The exact corresponding FFmpeg source revision and the ability to rebuild and replace the LGPL module must be verified for any distribution; the upstream repository link alone does not establish that these obligations have been met.
