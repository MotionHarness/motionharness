<h1 align="center">MotionHarness</h1>

<p align="center"><strong>Horsepower by AI, Direction by you</strong></p>

<p align="center">
  <a href="https://motionharness.top/?lang=en"><strong>motionharness.top</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#motionharness-launch-film">Launch film</a> ·
  <a href="README.zh-CN.md" lang="zh-CN">简体中文</a>
</p>

<p align="center">
  <a href="https://motionharness.top/?lang=en">
    <img src="https://motionharness.top/bp/media/promo-film-poster.webp" width="100%" alt="MotionHarness official website">
  </a>
</p>

MotionHarness is an open-source, agent-native motion graphics suite. Have a coding agent make the first draft, mark changes on the picture in Studio, or adjust layers, keyframes, and curves by hand. Render a video when it's ready, or hand over the editable project so someone else can keep working on it.

[Examples](#examples) · [Standard and Pro](#standard-and-pro) · [Motion Hub](#motion-hub) · [Open source and contributing](#open-source-and-contributing)

## MotionHarness launch film

https://github.com/user-attachments/assets/05584ca3-a0ae-46bf-bd94-65ea2654fbd6

2:08 · Mandarin · [Watch on Bilibili](https://www.bilibili.com/video/BV1uUW36kEpC/) · [Open the interactive walkthrough](https://motionharness.top/home/?lang=en#act1)

## Edit the animation AI made

> Make an 8-second pixel city opening, with the character walking in from the left.

That's the first prompt in the MotionHarness walkthrough. Your agent can draw the street in Canvas, build a 3D shot in Three.js, or choreograph the motion with GSAP. MotionHarness handles previews, markers, versions, and export. [Watch the pixel city walkthrough](https://motionharness.top/home/?lang=en#act1)

- **Want the character to be an orange cat?** Pause on the frame, draw a box around the character, and write your note. An AI marker gives your agent the time, the location on the canvas, and your request. In Pro you can also mark a layer or parameter directly. [See AI markers in action](https://motionharness.top/home/?lang=en#act2)
- **Want the character to come in half a beat later?** Ask your agent to expose that part of the animation in a Pro project. Select the layer, adjust the character's size, move the entrance keyframes, and shape the easing curve in Studio. Your adjustments are saved in the project data, and the drawing logic lives in the source. [See Pro editing in action](https://motionharness.top/home/?lang=en#act5)
- **Want to try a paper-cut look?** Save a Checkpoint first so you can restore the source, project data, and assets after trying it. The **History** tab also lets you review, undo, and redo changes you and your agent made to the project data. [See how versions work](https://motionharness.top/home/?lang=en#act3)

## Quick start

You'll need **Node.js 22.15 or later** and **Chrome or Chromium**. Creating, previewing, exporting, and packaging projects locally requires no MotionHarness account or model API key. For the agent workflow, use your own coding agent.

| What you want to do | Start here |
| --- | --- |
| Make an animation with your agent | [Copy a prompt for your agent](#make-your-first-animation-with-an-agent) |
| Try previewing and exporting locally | [Render your first video from the terminal](#try-it-from-the-terminal) |
| See what others have made | [Browse examples](#examples) |

### Make your first animation with an agent

Give this prompt to a coding agent that can run commands and edit project files on your computer, such as Codex, Claude Code, or Kimi Code.

```text
Install MotionHarness with npm install -g @motionharness/cli. Run mh doctor to check the setup, then run mh skill to read the built-in authoring guide.
Create a Standard project in ./weekend-plans for a five-second, 16:9 intro titled “Weekend plans.” Use light text on a dark background and have the title slide gently up into place.
Check the preview, run mh open ./weekend-plans --local-only, and give me the Studio URL.
```

1. Play the draft in Studio, then move the playhead to a frame where the title is visible.
2. Click **Pick marker** below the canvas, then click the title. Write “Make the background light and the text black,” and press Enter to save.
3. In the **Notes** panel, click **Copy marker prompt**. If you see **Read markers for this turn**, expand it first. Send the prompt to the same agent, then return to Studio to review the result.

![The Weekend plans animation in Studio, with a completed AI marker visible in the timeline and Notes panel](https://motionharness.top/guide-media/studio-overview-en.webp)

To keep the marker visible after the agent completes it, choose **Keep marker** in its details. To include pending notes automatically when you send a new message, enable **Automatic marker sync** from the project menu. Hooks are available for Codex, Claude Code, and Kimi Code. [Illustrated tutorial](https://motionharness.top/guide/?lang=en#agent) · [Automatic marker sync](https://motionharness.top/guide/?lang=en#hook)

### Try it from the terminal

Run these commands in order. On Ubuntu, run `sudo apt install ffmpeg` first to set up video encoding for the final step.

```sh
npm install -g @motionharness/cli
mh doctor
mh new ./my-motion
mh open ./my-motion --local-only
mh render ./first-motion.mp4 --project ./my-motion
```

`my-motion` is a Standard project with a sample title animation, and `first-motion.mp4` is the rendered video. Change `title.textContent` in `./my-motion/src/scene.js`, save the file, and return to Studio to see your title. `mh.json` sets the canvas dimensions, frame rate, and duration. To check the frame at one second from the terminal, run `mh preview --time 1 --output frame.png --project ./my-motion`.

`--local-only` restricts the running Studio service to this computer. If the browser doesn't open automatically, open the first address in the returned `urls` list. Run `mh studio home` to find recent projects from the home view. [Installation and opening help](https://motionharness.top/guide/faq/?lang=en) · [CLI reference](products/cli/README.md)

<details>
<summary>Supported platforms and dependencies</summary>

| Item | Requirement |
| --- | --- |
| Operating system | macOS (Apple Silicon and Intel), Windows 10/11 x64, or Ubuntu 24.04 (x64 and Arm64) |
| Node.js | 22.15 or later. Use x64 Node.js on Intel Macs |
| Browser | Chrome or Chromium, with Microsoft Edge as a fallback |
| Project dependencies | pnpm 10 or later when installing project dependencies, including for new Pro projects |
| Video encoding | FFmpeg is bundled on macOS and Windows. Ubuntu uses system FFmpeg |

</details>

## Examples

| Brand intro | Investigative storytelling | Explainer |
| --- | --- | --- |
| [![A ball jumps onto the MotionHarness logo](https://preview.motionharness.top/published/7srrtyF9/thumbnail)](https://motionharness.top/templates/t/XGxyCrHd/?version=3&lang=en) | [![A corkboard with clues from an investigation](https://preview.motionharness.top/published/gkQmsh6j/thumbnail)](https://motionharness.top/templates/t/Hi25BP4a/?version=1&lang=en) | [![A soft-colored 3D animation explains a magnetic switch](https://preview.motionharness.top/published/JXCixKDM/thumbnail)](https://motionharness.top/templates/t/7gCNgwYq/?version=1&lang=en) |
| **MotionHarness brand intro** · Standard<br>A ball climbs the mark and lands as the orange dot. | **Investigation clue board** · Pro<br>The camera follows new clues as they appear. Add your own photos and notes. | **Magnetic switch explainer** · Pro<br>A mechanism explained through moving 3D parts. |

Select a cover to open the fixed template version and see its author and license. Sign in to MotionHarness to try the interactive preview or import the project. [Browse more examples](https://motionharness.top/templates/?lang=en)

## Standard and Pro

| Project type | When to use it | How you edit |
| --- | --- | --- |
| **Standard** (default) | Create a scene in HTML, CSS, and JavaScript, using SVG, Canvas, or WebGL as needed | Edit the scene source yourself or with an agent. Play, seek, mark up, and export it in Studio |
| **Pro** | Adjust layers, parameters, audio tracks, keyframes, and easing curves in Studio | Use React and `@motionharness/sdk` to expose the controls you want. Studio saves parameter values and keyframes in the project data |

To try Pro directly, create a project with sample editing controls. In Studio, select a title layer, change its text in the parameter panel, and move one of its entrance keyframes.

```sh
mh new ./my-pro-motion --type pro
mh open ./my-pro-motion --local-only
```

If you already have a Standard draft, click **PRO** in the Studio toolbar and select the parts you want to edit by hand. Send the resulting prompt to your agent, which prepares a separate Pro project with controls for those parts. Each project opens and saves independently.

Both types keep source, project data, and original media in separate files. Animation uses absolute time in seconds, so you can jump straight to a frame. Preview and export follow the same timing rules. [Agent authoring guide](products/cli/skills/mh-author/SKILL.md) · [SDK](products/sdk/README.md) · [Authoring semantics](docs/architecture/authoring-semantics.md)

<details>
<summary>See a minimal Standard scene</summary>

Replace `my-motion/src/scene.js` with the following to fade a title in over one second. `prepareFrame(time)` receives seconds from the start of the project. Jump straight to 0.5 seconds and the title will still be halfway through its fade.

```js
export default function ({ root }) {
  root.style.cssText += ';display:grid;place-items:center;background:#141414;color:white;font:48px system-ui';
  const title = document.createElement('h1');
  title.textContent = 'Hello, MotionHarness';
  root.append(title);

  return {
    prepareFrame(time) {
      title.style.opacity = String(Math.min(1, time));
    },
    dispose() {
      title.remove();
    },
  };
}
```

[Standard authoring guide](products/cli/skills/mh-author/SKILL.md)

</details>

## Export and delivery

Click **Export** in the top-right corner of Studio, choose MP4, then click **Start export**. To hand the project to another person or agent for further editing, choose **Export project (.vmg)** in the project menu.

| Format | Use |
| --- | --- |
| MP4 (H.264 or H.265) | A video you can play or share |
| ProRes MOV (422, 422 HQ, 4444, or 4444 XQ) | Footage for an edit. The 4444 variants support transparent overlays |
| PNG, PNG sequence (ZIP), APNG, GIF, or animated WebP | A still, sequence, or animated image |
| WAV (48 kHz, 24-bit stereo) | An audio mix |
| `.vmg` | An editable project package with the current source, project data, and original assets in use. Checkpoint history stays with the original local project |

From the terminal, pack the `my-motion` example and reopen it in a new directory.

```sh
mh pack ./motion.vmg --project ./my-motion
mh unpack ./motion.vmg ./my-motion-copy
mh open ./my-motion-copy --local-only
```

On Linux, install system FFmpeg to export MP4, MOV, GIF, or WebP (`sudo apt install ffmpeg` on Ubuntu). ProRes requires FFmpeg 7 or later. [Export options](products/cli/skills/mh-author/standard/rendering.md)

## Motion Hub

Looking for an opening shot? Browse the Motion Hub template community by purpose or visual style. See how a title comes in or how a scene transitions before you decide to borrow the style or build on the project. [Browse Motion Hub](https://motionharness.top/templates/?lang=en)

1. **Try it in the browser.** The catalog is public. Sign in to play, pause, and seek through a prebuilt preview without downloading the project. Some templates also offer a **Cloud Studio Preview** where you can adjust parameters in the browser and see the result. These previews run without an agent.
2. **Use the style as a reference.** Select **Continue in this style** and send the copied prompt to your agent. The agent can draw on the palette, materials, typography, layout, and pacing to build a new project with your content.
3. **Build on the template directly.** Select **Create project from template** and give your agent the prompt with the fixed version link, or create a local project from the template in Studio. Then replace the text and media, refine the animation, and export.

If you want the agent to find a style, ask it to read `mh skill --name mh-style`. It picks a match from recommended templates, captures reference frames from the prebuilt preview, and reads the relevant source only if it needs implementation details. Template imports and style referencing use a MotionHarness account. [Style guide](products/cli/skills/mh-style/SKILL.md) · [Template import and submission commands](products/cli/skills/mh-author/hub.md)

Submit your own Standard or Pro project from the **Publishing workspace** in Studio Home, with a license and any required asset credits. Once approved, other creators can preview and download the editable project. Paid templates are planned.

## Review and post-production

- **Cloud review.** Sign in, upload a project version to your private cloud workspace, and share a review link so clients or teammates can watch it and leave comments. Run `mh cloud pull` to bring those comments into the local project as AI markers. [Cloud review tutorial](https://motionharness.top/guide/?lang=en#review)
- **DaVinci Resolve.** The optional bridge can send a MotionHarness animation to DaVinci Resolve Studio on macOS. After revising it in MotionHarness, you can update the linked media when its specifications match. [Bridge installation and support](packages/bridge/davinci/README.md)

## Open source and contributing

This repository contains the authoring SDK, the local CLI and Studio, shared components such as the editing kernel and project format, and the optional DaVinci Resolve bridge. The official MotionHarness online services provide the Motion Hub catalog, accounts, and cloud review. The repository includes the corresponding client features.

- Search existing issues, report a bug, or suggest a feature. For bug reports, include the MotionHarness version, operating system, steps to reproduce, and expected and actual behavior. [GitHub Issues](https://github.com/MotionHarness/motionharness/issues)
- Contribute code, tests, or documentation. [Contributing guide](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md)
- Report vulnerabilities privately. [Security policy](SECURITY.md)
- Find out what changed in each release. [Changelog](CHANGELOG.md) · [GitHub Releases](https://github.com/MotionHarness/motionharness/releases)

## License

- The MotionHarness-authored SDK (`products/sdk`) is licensed under **MIT**. [SDK license](products/sdk/LICENSE) · [MIT text](licenses/MIT.txt)
- The CLI, Studio, edit kernel, and other MotionHarness-authored workspace modules are licensed under **GPL-3.0-only**, with specific grants for material carrying its own license. [Repository license](LICENSE) · [GPL-3.0-only text](licenses/GPL-3.0-only.txt)
- The standalone media rebuild recipe in `products/cli/release/media` retains its scoped **0BSD** grant. [Rebuild recipe license](products/cli/release/media/LICENSE)
- Third-party dependencies, fonts, assets, and adapted components retain their original licenses and notices. Rights previously granted under Apache-2.0 for earlier distributed versions remain valid. [Licensing scope, trademarks, and third-party notices](NOTICE)

## Development

Use Node.js 22.15+ and pnpm 10.33.0 from the root of this repository. Building the native CLI and WASM edit kernel requires Rust with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`). Windows native builds require Visual Studio C++ Build Tools and the Windows SDK. Linux native builds require C/C++ compile and link tools.

```sh
git clone https://github.com/MotionHarness/motionharness.git
cd motionharness
pnpm install --frozen-lockfile
pnpm check:pr --dry-run
pnpm check:pr
```

- `pnpm build` builds the shared packages, the WASM edit kernel, and the development native CLI.
- `pnpm check:pr` selects builds, typechecks, and tests from your Git changes. PR CI uses the same entry point. Use `--dry-run` to see the plan or `--base <ref>` to select the comparison base. [Contribution checks](CONTRIBUTING.md#按变更范围验证)
- `pnpm check` runs the full workspace build, typechecks, tests, standalone SDK smoke test, and release rule checks. Add `--browser` for browser authoring, editing, live reload, and Checkpoint checks. Add `--capture` for PNG/MP4 export, cancellation, and recovery checks.
- `pnpm release:cli:npm --candidate --out .tmp/mh-candidate` assembles a local npm release candidate for the current platform.

Keep temporary projects, logs, and verification outputs in the Git-ignored `.tmp/` directory. Turbo coordinates the build graph. Run `pnpm check --dry-run` to inspect the task order.

### Running the local source build

```sh
pnpm build
products/cli/target/debug/MotionHarness new .tmp/demo --type pro --sdk "file:$(pwd)/products/sdk"
products/cli/target/debug/MotionHarness open .tmp/demo --local-only
```

The example paths are for macOS and Linux. The Windows executable is `MotionHarness.exe`. Use `MH_BROWSER_PATH` to specify a browser executable or a command on `PATH`. Run `mh doctor` to see which browser the CLI resolved.

macOS and Windows release packages include standalone FFmpeg and ffprobe (**GPL-2.0-or-later**, built with `libx264` and `libx265`). The package includes the corresponding sources, licenses, and rebuild scripts under `licenses/media`. Linux uses system FFmpeg and ffprobe. Use `MH_FFMPEG` and `MH_FFPROBE` to select compatible executables. MotionHarness writes PNG, APNG, PNG sequences, and WAV directly.

## Repository structure

| Path | Responsibility |
| --- | --- |
| `products/sdk` | Standard scene types, Pro React component contracts, and seconds-based timing APIs (MIT) |
| `products/cli` | Native Rust CLI, local host, project and Checkpoint management, packaging, and export |
| `packages/edit-kernel` | Rust editing and validation kernel shared by the native CLI and browser WASM |
| `packages/core` | Instance evaluation, keyframes, migrations, frame readiness, audio time mapping, and resource lifecycle |
| `packages/studio` | Studio editor and shared template browsing views |
| `packages/ui` | Shared React controls, themes, and styles |
| `packages/builder` | TSX/Vite tooling and browser component declaration discovery |
| `packages/project-format` | Editable project archive format and integrity validation |
| `packages/bridge/davinci` | Optional DaVinci Resolve bridge |
| `packages/renderer` | Browser renderer using Element Capture, Canvas, and WebCodecs, maintained separately from the native CLI |

The SDK, CLI, platform packages, and DaVinci bridge share a release version. Version tags trigger cross-platform builds and npm publication. [Architecture and concepts](docs/ARCHITECTURE.md) · [Audio and shared time](docs/architecture/audio-and-time.md) · [Release CI](docs/release-ci.md)

## Telemetry

Releases configured with a telemetry endpoint enable anonymous usage telemetry by default and show a notice on first use. Source builds enable telemetry only when `MH_TELEMETRY_ENDPOINT` is explicitly configured. CLI and local Studio share the same preference. Turn it off with `mh telemetry disable` or in Studio settings. To disable it for one process, use `MH_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or `MH_TELEMETRY_ENDPOINT=""`. [Event fields and retention](docs/telemetry.md)
