# Third-party notices for @motionharness/studio

MotionHarness-authored code and UI assets retain their repository attribution.
React and React DOM are MIT-licensed peer dependencies. `@motionharness/core`
and `@motionharness/ui` retain their own dependency notices; `@motionharness/sdk`
supplies type declarations only.

Community contacts and QR images come from the host's configured service. No
community QR screenshots or fixed group contacts are bundled in this package.

The shared shadcn/ui-derived controls and their attribution live in
`@motionharness/ui` (`SHADCN_PROVENANCE.md`).

## Runtime dependencies

| Dependency | Version | License |
| --- | --- | --- |
| @floating-ui/dom | 1.8.0 | MIT |
| lucide-react | 1.47.0 | ISC |

## Compiled CSS build inputs

`dist/studio.css` and `dist/view.css` are compiled and minified from
`src/styles/foundation.css`, incorporating utility/animation CSS generated from
the following MIT-licensed packages:

- **Tailwind CSS** (`tailwindcss` 4.3.3) — Copyright (c) Tailwind Labs, Inc. (MIT)
- **tw-animate-css** (`tw-animate-css` 1.4.0) — Copyright (c) 2025 Wombosvideo (MIT)

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Brand artwork

MotionHarness's symbol, geometric Latin wordmark and textures are maintained in
`branding/`; `scripts/build-brand.mjs` produces the runtime module and texture
CSS from those inputs. The fixed Chinese brand lettering was rendered using
OPPO Sans 4.0, copyright © 2019–2024 OPPO. No font software is bundled. See
[OPPO's terms](https://www.coloros.com/article/A00000074/) and
`branding/README.md` for the source record and font attribution.
