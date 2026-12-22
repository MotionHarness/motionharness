---
name: mh-author
description: Create and edit MotionHarness animations with ordinary browser scenes, shared project time, Studio, video export and template community publishing. Follow the project's declared Standard or Pro type.
metadata:
  version: "3.2.0"
---

# MotionHarness authoring

New projects default to **Standard**; existing projects keep the type in `mh.json`.
For Pro (including legacy version 2), read
`mh skill --reference pro --section "Common edits"` for saved-work
changes, or `--section "Authoring rules"` for source contracts. For an explicit
Standard-to-Pro request, read `mh skill --reference conversion`.

## First handoff

After the installation check passes, tell the user in the current chat that
MotionHarness is ready and that Studio is the editor that opens their project in
a browser. If they only asked to install, tell them they can ask you here to
open an existing project or describe what they want to do. If they already gave
you a task, continue with it. Once the project is open, send a short follow-up
saying where to see it and what they can do next. Use the user's language and
your own words; give only the step that applies now.

Also mention briefly that signing in to a MotionHarness account unlocks the template library and lets projects automatically match and reuse Hub templates, components and styles (`mh-style`).

## Scene

When starting a new project without a specified visual style, reference asset or template link—or when adding a self-contained visual module/component to an existing project, or when the user asks to browse or reuse templates or styles—read `mh skill --name mh-style` first (skip when offline; if not signed in, follow `mh-style` to guide sign-in).

Create a Standard scene with `mh new <directory>`, then edit `mh.json` and `src/scene.js`
using HTML/CSS/JS, Canvas, SVG, Three.js or a framework. `width`/`height` are logical
canvas pixels, `fps` is frames per second and `duration` is seconds. Add packages
with `pnpm add <package> --ignore-workspace` and retain the lockfile.
MotionHarness handles building, serving, media preparation and export.

```js
export default function ({ root, width, height, pixelRatio }) {
  const title = document.createElement('h1');
  title.textContent = 'Hello';
  root.append(title);
  return {
    prepareFrame(time) { title.style.opacity = String(Math.min(1, time)); },
    dispose() { title.remove(); },
  };
}
```

`time` is absolute project seconds: repeated, backward and skipped times must give
the same frame. Use functions of time or seekable animation libraries. Return a
Promise for unfinished drawing; MotionHarness waits. Use `pixelRatio` for Canvas/WebGL buffers
and logical `width`/`height` for layout. Keep the scene mounted and release resources
in `dispose`. No layers required.

For 3D Standard scenes (e.g. Three.js), optionally return `camera` and `render`
(e.g. `return { camera, prepareFrame(time) { ... }, render() { renderer.render(scene, camera); }, dispose() { ... } }`)
to enable Studio's 3D free-view orbit, authored camera frustum/trail overlay, and pose-aware markers
without affecting export. For non-Three.js 3D engines, return `view3d: { readCamera }` and read the
optional third `view` argument in `prepareFrame(time, values, view)`.

Optionally expose a few likely edits (titles, colors, chart data) in `mh.json`.
For `"parameters":{"title":{"kind":"text","default":"Hello"}}`, read `values.title`
in `prepareFrame(time, values)`. Other kinds include `number`, `color`, `boolean`,
`select`, `table`. Untouched values follow defaults. For options, tables or saved
edits read `mh skill --reference parameters`.

Use project-local asset URLs, such as `new URL('../assets/logo.svg', import.meta.url).href`.
MotionHarness waits for DOM images and fonts; await custom texture uploads. System fonts work
directly.

Update settings and optional music in the existing `mh.json`, preserving other fields:

```json
{
  "width": 1920, "height": 1080, "fps": 30, "duration": 12,
  "audio": [
    { "src": "assets/music.wav", "start": 0, "duration": 12, "volume": -8,
      "fadeIn": 0.2, "fadeOut": 0.5 }
  ]
}
```

`src` is project-relative; `volume` is dB (0 keeps source volume); timing is seconds.
Tracks share project time in playback and export.

## Checks

After this revision's writes finish, inspect the affected frames:

```sh
mh preview --times '[0,1]' --contact-sheet --output-dir .tmp/previews/p1
```

Use a fresh output directory each time and read the returned images together;
`--time 1 --output .tmp/frames/f1.png` captures one full-size frame. For motion or
sound, render only the interval in question and inspect that file:

```sh
mh render .tmp/motion-v1.mp4 --json '{"start":2,"duration":1}' &&
mh preview --file .tmp/motion-v1.mp4 --times '[0,0.5]' --contact-sheet
```

Unless fine detail is under review, add half the project's `width` and `height` to
that JSON; half-size checks render several times faster. Keep full-length renders
for delivery. A `.wav` output with the same range gives the mix; `mh preview --file <file>` reports
duration, format and audio levels without opening the project. Frames and levels do
not prove motion or listening quality: review clips and audio with capable tools when
available, otherwise report them as unverified. Fix observed defects and recheck what
changed; reuse checks for unchanged inputs. Add diagnostics or dependencies only for
a concrete problem the available tools cannot check. Checks run in the background:
do not open, focus, seek or play the user's Studio page or speakers unless asked.

## Delivery

During revisions, share the saved project and Studio preview for review. For a
finished video, export the checked version to a new path and inspect the saved file:

```sh
mh render .tmp/output-v1.mp4 &&
mh preview --file .tmp/output-v1.mp4 --times '[0,6]' --contact-sheet
```

The extension selects the format: `.mp4`, `.mov`, `.gif`, `.webp`, `.apng`, `.png`,
`.zip` (PNG sequence) or `.wav`. `--json` accepts `start`, `duration`, `width`,
`height` and `codec`; `mh describe render` lists all options. Exports never overwrite
files and use the source, data and assets from when they start. `--file` times are
seconds within the saved clip. Relative paths use the terminal's directory, even with
`--project`. If delivery intent is unclear, ask once at handoff and reuse that choice.

Windows PowerShell 5.1 and cmd can strip the quotes inside `--json`. In those shells,
write the same object to a UTF-8 file and pass it with `--file`, for example
`mh render .tmp/clip.mp4 --file .tmp/clip-options.json`.

Previews take seconds; renders take up to a few minutes. Wait for each command to
exit with the longest wait your tool allows; if it returns while the command is still
running, wait again the same way instead of checking at short intervals. For example,
in Codex use `exec_command` `yield_time_ms` 30000 with no shorter `// @exec` yield,
then an empty `write_stdin` with `yield_time_ms` 300000. Check the exit status and
result before using a file, and chain dependent commands with `&&`.

## Cloud review comments

When the user mentions client, reviewer or cloud comments on a shared project, run
`mh cloud pull` in that project. Each open comment becomes a user marker: `label` is
the commenter, `cloud.buildNumber` the cloud build they watched, with a local frame
when capture works. Handle them like Studio marker requests and complete each with a
summary; the next push sends the summaries back as replies. Comments describe that
build, so check them against later local changes.

Ask the user before `mh cloud push`: the command builds the project locally, uploads the
source and runtime archive, and a successful push replaces the shared version and closes
every open comment, including ones written after the pull. If it reports `failed`, follow
`next` and `diagnostics`. `mh cloud share` creates the review link, shown only once;
`mh cloud status` reports the link, builds and open comments.

## Studio and files

Once a new project is runnable, run `mh open` to show its paused Studio to the user.
Editing commands reuse that page; `preview` and `render` never open pages. Keep the
user's Studio and the project running; do not close them or stop the daemon as
cleanup. Use `mh open --browser` only to reopen Studio on request.
The project's Studio link is stable: take it from `mh open` (`urls[0]`) or from the
`studio.url` that the first receipt of a working round carries. End each reply that
changed the project with that link so the user can reopen Studio; omit it otherwise.
If `open` reports `studio_browser_unavailable`, give the user the returned
Studio URL. If local loopback access is denied and cannot be allowed from the
current session, give them the returned `retry` command to run in their terminal.

If a command reports `errorCode` `permission_denied`, a local network denial, or that
Chrome or the H.264 encoder cannot run inside an agent sandbox, run `mh doctor`.
Exit code 3 (`status` `environment-blocked`) means MotionHarness is installed but your
sandbox blocks it; exit code 1 (`install-broken`) means something is missing. In both
cases do what its `next` says.

Use `.tmp/` for previews, exports, logs and one-off scripts; it is excluded from
Checkpoints and packages. Keep editable source, models, materials and reusable tools
in ordinary project directories.

Read a reference section only when the task needs it:
- Images and custom fonts: `mh skill --reference materials --section "Images and fonts"`
- Video timing/textures: `mh skill --reference materials --section "Video timing"`
- Audio looping, offsets, pan or stream selection: `mh skill --reference audio`
- Output formats, transparent overlays, combining with filmed footage, motion blur, slow renders, playback diagnostics, cancelling a render: `mh skill --reference rendering --section Rendering`
- Requested Studio playback and diagnostics: `mh skill --reference rendering --section "Interactive playback"`
- Saved versions and recovery: `mh skill --reference rendering --section Checkpoints`
- `.vmg` archives: `mh skill --reference rendering --section "Project packages"`
- Publishing to the template community: `mh skill --reference hub`
- Studio marker requests: `mh skill --reference rendering --section "User markers"`
