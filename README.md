<h1 align="center">MotionHarness</h1>

<p align="center"><strong>Horsepower by AI, Direction by you</strong></p>

<p align="center">
  An open motion graphics workspace for the age of AI agents. <strong>Use any tech stack, make the most of the model's eye for design with minimal context, and polish the final 10% together.</strong>
</p>

<p align="center">
  <a href="https://motionharness.top/?lang=en"><strong>motionharness.top</strong></a> ·
  <a href="#install-motionharness">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#motionharness-launch-film">Launch film</a> ·
  <a href="README.zh-CN.md" lang="zh-CN">简体中文</a>
</p>

## Why MotionHarness?

Today's state-of-the-art models can write excellent code and have a strong eye for motion graphics. **For 90% of motion work, you can do without a heavyweight traditional editor.**

<img src="docs/readme/workflow.svg" width="640" alt="Illustrative workflow. An agent creates about 90% and you refine the final 10%.">

Putting an agent inside a closed editor or a proprietary framework often backfires. Long API references and boilerplate burn tokens and slow generation. They also **clutter the context and can dull the model's visual judgment**. Leaving agents to build their own tools from scratch to make videos means rebuilding the same tools, struggling to describe exactly where a shot needs a change, and losing track of what changed from one round to the next.

**MotionHarness keeps the workspace open so AI can work freely. It gives agents a lightweight runway and puts the director's controls within reach.**

- **Standard has an open architecture. Use any tech stack.** Agents can use Canvas, SVG, Three.js, GSAP, or plain CSS, whichever they know best. The only core contract is `prepareFrame(time)`, so agents have the whole web stack to draw from without learning a specific animation library or proprietary DSL.
- **Keep context short and preserve the model's eye for design.** Even when agents can build their own tools, a complete, fast toolchain lets them produce the same animation with less context, which helps them make better visual choices. We ran **over a hundred rounds of tests on real-world tasks, using more than five billion tokens** to pare down the docs and CLI. That means less reinventing the wheel, less wasted trial and error, and cleaner context. **The more complex the animation, the more this helps agents generate fewer tokens, finish faster, and keep the look consistent.**
- **Built for the back-and-forth between you and your agent.** An agent may be fine on its own. People still need tools. MotionHarness gives you **AI markers with exact times and pixel coordinates** and **Pro controls you expose as needed**, so you can put your energy into refining the last 10% and reusing that work on commercial projects.

## Install MotionHarness

You'll need **Node.js 22.15 or later** and **Chrome or Chromium**. Install with a coding agent or run npm in your terminal.

### Install with an agent

**Before installing, we recommend allowing your agent to run the install command on your computer outside its sandbox.** If it installs MotionHarness only inside the sandbox, your local terminal may be unable to find `mh`, which can prevent Studio from opening.

Copy this prompt and send it to your coding agent.

```text
Install the MotionHarness CLI: npm install -g @motionharness/cli.
Run mh doctor and read mh skill.
If Studio did not open, run mh studio home.
I will share the requirements for an editable animation project next.
```

### Install with npm

Run the install command in your terminal.

```sh
npm install -g @motionharness/cli
```

If the Studio tutorial doesn't open after your first install, run this command.

```sh
mh studio home
```

Follow the [quick start](#quick-start) to make your first animation.

<p align="center">
  <a href="https://motionharness.top/?lang=en">
    <img src="https://motionharness.top/bp/media/promo-film-poster.webp" width="100%" alt="MotionHarness official website">
  </a>
</p>

<p align="center">
  <a href="#why-motionharness">Why MotionHarness</a> ·
  <a href="#examples">Examples</a> ·
  <a href="#standard-and-pro">Standard and Pro</a> ·
  <a href="#motion-hub">Motion Hub</a> ·
  <a href="#open-source-and-contributing">Open source and contributing</a>
</p>

## MotionHarness launch film

https://github.com/user-attachments/assets/05584ca3-a0ae-46bf-bd94-65ea2654fbd6

2:08 · Mandarin · [Watch on Bilibili](https://www.bilibili.com/video/BV1uUW36kEpC/) · [Open the interactive walkthrough](https://motionharness.top/home/?lang=en#act1)

> We made this deliberately style-hopping launch film **entirely with MotionHarness** to show how much of the agent's visual range the toolchain leaves intact.

## Edit the animation AI made

> Make an 8-second pixel city opening, with the character walking in from the left.

That's the first prompt in the MotionHarness walkthrough. The agent can pick Canvas for the street, Three.js for a 3D shot, or GSAP to choreograph the motion. MotionHarness takes care of preview, markers, versions, and export so the agent can skip the repetitive setup. [Watch the pixel city walkthrough](https://motionharness.top/home/?lang=en#act1)

- **Something looks off at 3.25 seconds?** Pause on the frame in Studio, click the spot or draw a box around it, and write one sentence. An **AI marker** automatically gives the agent the exact timestamp and pixel coordinates. In Pro you can also mark a specific layer or parameter. One click leaves less to explain and more room to create. [See AI markers in action](https://motionharness.top/home/?lang=en#act2)
- **Want the character in half a beat later, or a different easing curve?** Mark the element and ask the agent to expose just its keyframes and parameters in **Pro**. If you've used traditional motion graphics software, you can get right to work with layer controls, draggable keyframes, easing curves, and drag-to-adjust values. Your adjustments are saved separately from the drawing code. [See Pro editing in action](https://motionharness.top/home/?lang=en#act5)
- **Want to try a paper-cut style without losing your work?** Save a Checkpoint and try it. You can restore the source, project data, and assets from that point in one click. Studio's **History** sidebar logs each round of edits so you can compare, undo, or redo changes. [See how versions work](https://motionharness.top/home/?lang=en#act3)

## Quick start

You'll need **Node.js 22.15 or later** and **Chrome or Chromium**. Creating, previewing, exporting, and packaging projects locally is completely free, with no MotionHarness account or model API key required. Use your existing coding agent if you'd like to work with one.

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
| **MotionHarness brand intro** · Standard<br>The ball climbs the mark and lands as the orange dot. | **Investigation clue board** · Pro<br>The camera follows the clues. Replace the photos and text with your own. | **Magnetic switch explainer** · Pro<br>A 3D model shows how the mechanism works. |

Select a cover to open the fixed template version and see its author and license. Sign in to MotionHarness to try the interactive preview or import the project. [Browse more examples](https://motionharness.top/templates/?lang=en)

## Standard and Pro

MotionHarness has two sides. Standard gives AI room to explore a look with minimal context. Pro lets you fine-tune the elements that matter for commercial work and turn them into reusable templates.

<img src="docs/readme/standard-frame.svg" width="640" alt="Standard connects web scenes to preview and export in MotionHarness through prepareFrame(time).">

| Project type | What it's for | Stack and editing |
| --- | --- | --- |
| **Standard** (default) | Covers 90% of day-to-day creation and experimentation with minimal context | Use any frontend stack, including HTML, CSS, JavaScript, SVG, Canvas, WebGL, Three.js, and GSAP, with a small core contract. Adjust [optional parameters and chart data](products/cli/skills/mh-author/standard/parameters.md), preview, place markers, compare versions, and export in Studio |
| **Pro** | Polish the final 10% by hand and reuse templates on commercial projects | Use React and `@motionharness/sdk` to expose controls as needed. Edit layers, parameters, audio tracks, keyframes, and easing curves in Studio |

### Why start in Standard and use Pro as needed?

Early on, we had the agent split every element in an animation into hundreds of layers with keyframes. The project ran slowly, and it cost a lot of tokens. We found that for 90% of the structural changes, it was quicker to ask the agent directly.

Here's the workflow we recommend. Make the first version in Standard, click **PRO** in the Studio toolbar and draw a box around the elements you want to fine-tune, then send the generated prompt to your agent. The agent creates a separate Pro project and exposes keyframes and parameters for just the elements you selected. Your original Standard project stays intact.

### Source code and parameters stay separate

Both project types store source code, project data, and original assets separately. Animations run on absolute time in seconds, with the same deterministic timing rules for preview and export.

- **Keep hand edits and code changes from overwriting each other.** In Pro, edits to parameters and keyframes are saved outside the source that the agent changes.
- **Reuse your work without an agent.** Once you've exposed the controls you need, you can keep the project as a commercial template. For the next delivery, just change the parameters and copy.

Create a sample project to try Pro parameter and keyframe editing directly.

```sh
mh new ./my-pro-motion --type pro
mh open ./my-pro-motion --local-only
```

[Agent authoring guide](products/cli/skills/mh-author/SKILL.md) · [SDK](products/sdk/README.md) · [Authoring semantics](docs/architecture/authoring-semantics.md)

<details>
<summary>See a minimal Standard scene</summary>

Implement `prepareFrame(time)` with absolute time in seconds and you can use preview, markers with time and position, frame-accurate seeking, and video export. Replace `my-motion/src/scene.js` with the code below to fade the title in over one second. Jump straight to 0.5 seconds and the title will still be half-transparent.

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

Click **Export** in the top-right corner of Studio, choose MP4, then click **Start export**. To hand the project to another person or agent for further editing, choose **Export project (.vmg)** in the project menu. They can open the package in MotionHarness and keep editing.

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

Motion Hub helps good ideas reach more projects. Browse by purpose or visual style and see how a title comes in or how a scene transitions before you decide to borrow the style or build on the project. [Browse Motion Hub](https://motionharness.top/templates/?lang=en)

1. **Try it in the browser.** The catalog is public. Sign in to play, pause, and seek through a prebuilt preview without downloading the project. Some templates also offer a **Cloud Studio Preview** where you can adjust parameters in the browser and see the result. These previews run without an agent.
2. **Use the style as a reference.** Select **Continue in this style** and send the copied prompt to your agent. The agent can draw on the palette, materials, typography, layout, and pacing to build a new project with your content.
3. **Build on the template directly.** Select **Create project from template** and give your agent the prompt with the fixed version link, or create a local project from the template in Studio. Then replace the text and media, refine the animation, and export.

If you want the agent to find a style, ask it to read `mh skill --name mh-style`. It picks a match from recommended templates, captures reference frames from the prebuilt preview, and reads the relevant source only if it needs implementation details. Template imports and style referencing use a MotionHarness account. [Style guide](products/cli/skills/mh-style/SKILL.md) · [Template import and submission commands](products/cli/skills/mh-author/hub.md)

Submit your own Standard or Pro project from the **Publishing workspace** in Studio Home, with a license and any required asset credits. Once approved, other creators can preview and download the editable project. Paid templates are planned.

## Review and post-production

- **Cloud review.** Sign in, upload a project version to your private cloud workspace, and share a review link so clients or teammates can watch it and leave comments. Run `mh cloud pull` to bring those comments into the local project as AI markers. [Cloud review tutorial](https://motionharness.top/guide/?lang=en#review)
- **DaVinci Resolve.** The optional bridge can send a MotionHarness animation to DaVinci Resolve Studio on macOS. After revising it in MotionHarness, you can update the linked media when its specifications match. [Bridge installation and support](packages/bridge/davinci/README.md)

## Open source and contributing

Our tests can only cover so many real-world workflows. Your feedback from making actual projects matters to us.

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

The example paths are for macOS and Linux. The Windows executable is `MotionHarness.exe`. By default `mh` uses managed CEF (override with `MH_CEF_RUNTIME_DIR`). When CEF lacks H.264 support, projects using local H.264 MP4 footage automatically switch to a compatible Chromium browser. See the [CLI guide](products/cli/README.md) for browser selection and download controls. Set `MH_RENDER_ENGINE=cef` or `chromium` to pin an engine. Run `mh doctor` to check the initial engine.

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

The SDK, CLI, platform packages, and DaVinci bridge share a release version. Version tags trigger cross-platform builds and npm publication. [Architecture and concepts](docs/ARCHITECTURE.md) · [Audio and shared time](docs/architecture/audio-and-time.md) · [Release CI](docs/release-ci.md)

## Telemetry

New installations start with usage telemetry off. If a collection endpoint is configured, the first Studio tutorial offers a choice before the walkthrough. Local Studio and CLI share the saved preference. Use Studio settings or `mh telemetry enable` and `mh telemetry disable` to change it. Source builds require an explicit `MH_TELEMETRY_ENDPOINT` to collect or send telemetry. To disable it for one process, use `MH_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or `MH_TELEMETRY_ENDPOINT=""`. [Event fields and retention](docs/telemetry.md)
