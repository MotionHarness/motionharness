# Core third-party notices

This internal package implements document rules, commands, animation, Scene
Runtime, Graphics and effects extracted from the SDK and Kit. Browser entries use React/ReactDOM (MIT) and the pinned html2canvas 1.4.1 rasterizer (MIT). Their packages retain their own license files. The pure root entry does not load these browser dependencies. SDK types
refer to React declarations. Development tools retain their own licenses:

| Development dependency | Version | License |
| --- | --- | --- |
| TypeScript | 5.9.3 | Apache-2.0 |
| Vitest | 4.1.11 | MIT |
| @types/react | 19.2.14 | MIT |

Audio processing dependencies:

| Dependency | Version | License |
| --- | --- | --- |
| @soundtouchjs/core | 2.1.1 | MPL-2.0 |
| Mediabunny | 1.60.0 | MPL-2.0 |

SoundTouchJS is used through its public PCM Stretch API; source and notices: https://github.com/cutterbl/SoundTouchJS . Media container parsing and decoding use Mediabunny: https://github.com/Vanilagy/mediabunny . No speech or beat-analysis model is included.
