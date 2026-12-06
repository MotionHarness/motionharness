# shadcn/ui foundation

UI components under src/components are adapted from the official shadcn/ui
new-york-v4 registry, retrieved using `pnpm dlx shadcn@latest view` on 2026-09-22.
The exact upstream source hashes are in shadcn-registry-sources.json.
Reference: https://ui.shadcn.com/docs/installation/manual
Upstream: https://github.com/shadcn-ui/ui (MIT license).

Changes: relative ESM imports and local cn helper; configurable theme-aware
portal containers and labels; MotionHarness visual tokens and density. Tailwind is
compiled in this workspace package, without global preflight. Generated rules
are scoped to [data-mh-ui] and stop at [data-mh-scene].

Copyright (c) 2023 shadcn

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
