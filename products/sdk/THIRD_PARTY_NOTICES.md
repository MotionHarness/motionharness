# SDK third-party notices

This source package contains MotionHarness document types, component and extension
contracts, and development tests. The package tarball contains public JavaScript,
type declarations, package metadata, documentation, and license notices. It does
not vendor the CLI, Studio editor, engine, browser exporter, or their runtime
dependencies.

The optional Three.js adapter uses `its-fine` for React context bridging. WebGPU
types support the upstream Three.js declarations; they do not add a WebGPU renderer.
React is a peer dependency. Three.js and React Three Fiber are optional peers and
are not imported by the SDK root entry. These dependencies retain their licenses.

| Dependency / optional peer | Tested version | License |
| --- | --- | --- |
| its-fine | 2.1.1 | MIT |
| @webgpu/types | 0.1.72 | BSD-3-Clause |
| React / React DOM | 19.2.8 | MIT |
| @react-three/fiber | 9.8.1 | MIT |
| Three.js / @types/three | 0.180.0 | MIT |

| Development dependency | Version | License |
| --- | --- | --- |
| TypeScript | 5.9.3 | Apache-2.0 |
| @types/react | 19.2.14 | MIT |

These tools are obtained when a contributor installs development dependencies.
Their packages and transitive dependencies retain their own license files;
they are not copied into the SDK source archive. The separately distributed
official MH installation package includes its own third-party notices.
