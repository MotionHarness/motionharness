<h1 align="center">MotionHarness</h1>

<p align="center"><strong>万千动态，由你导演。</strong></p>

<p align="center">
  面向 AI Agent 的开源动效工作台。<strong>支持任意 Web 技术栈，创作约定很短。Agent 可以按想要的画面选工具，和你一起完成最后 10% 的精修。</strong>
</p>

<p align="center">
  <a href="https://motionharness.top/"><strong>官网 motionharness.top</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#motionharness-宣传片">观看宣传片</a> ·
  <a href="README.md" lang="en">English</a>
</p>

<p align="center">
  <a href="https://motionharness.top/">
    <img src="https://motionharness.top/bp/media/promo-film-poster.webp" width="100%" alt="帧驭 MotionHarness 官网">
  </a>
</p>

<p align="center">
  <a href="#为什么是-motionharness">为什么是 MotionHarness</a> ·
  <a href="#作品示例">作品示例</a> ·
  <a href="#standard-与-pro">Standard 与 Pro</a> ·
  <a href="#motion-hub-模板社区">Motion Hub</a> ·
  <a href="#开源与贡献">开源与贡献</a>
</p>

## 为什么是 MotionHarness？

我们做片时发现，Agent 已经能做出我们愿意剪进成片的动效。大多数时候，初稿和结构调整交给 Agent 就够了，我们真正想亲手调的，往往是最后几处细节。

<p>
  <img src="docs/readme/workflow.zh-CN.svg" width="640" alt="做片分工示意。约 90% 交给 Agent 出稿，最后约 10% 由你精修。"><br>
  <sub>我们做片时的分工示意，具体比例随项目而变。</sub>
</p>

我们想让 Agent 按镜头选工具，也想省掉每次都要搭预览和导出的功夫。改稿时，能直接指着画面说哪儿要改，也能找回前一版。

- **Standard 支持任意 Web 技术栈。** Agent 可以按画面需要组合 Canvas、SVG、Three.js、GSAP 或 CSS。创作约定很短，场景通过 `prepareFrame(time)` 按绝对秒数准备画面，MotionHarness 负责逐帧定位、预览和导出。
- **把上下文留给创作。** 我们拿实际创作任务测了上百轮，累计用了 50 多亿 token，也在一轮轮测试里精简了文档和 CLI。预览、导出和打包这些重复的活，Agent 可以用 `mh` 直接做，把上下文留给画面和你的修改意见。
- **人随时可以接手。** 我们希望 Agent 放手去做，也希望人改起来顺手。AI 标记把时间、画面位置和备注一起交给 Agent。想反复手调的元素，可以在 Pro 工程里按需开放参数和关键帧，做完还能把工程留作模板。

## MotionHarness 宣传片

https://github.com/user-attachments/assets/05584ca3-a0ae-46bf-bd94-65ea2654fbd6

2 分 08 秒 · [在 B 站观看](https://www.bilibili.com/video/BV1uUW36kEpC/) · [看官网交互演示](https://motionharness.top/home/#act1)

> 这支宣传片全部用 MotionHarness 制作。我们特意把风格差得很远的镜头放在一起，想让你看看 Agent 在同一套工作台里有多少发挥空间。

## AI 做的动画，你也能上手改

> 做一段 8 秒的像素城市开场，主角从左边走进来。

这是官网演示里的第一条需求。Agent 可以用 Canvas 绘制街景、用 Three.js 搭三维镜头，或用 GSAP 编排动作。预览、标记、版本管理和导出都在 MotionHarness 里完成。 [看像素夜城演示](https://motionharness.top/home/#act1)

- **3.25 秒有一处画面想改？** 在 Studio 停到那一帧，点选或框住目标，写一句哪里要改。AI 标记会带上时间和画布坐标。在 Pro 工程里，也可以直接标记图层或参数。 [看 AI 标记演示](https://motionharness.top/home/#act2)
- **想让主角晚半拍入场？** 用 AI 标记框住主角，让 Agent 在 Pro 工程里开放这段动作的参数和关键帧。你可以自己选中图层，拖动入场关键帧，再通过曲线调整速度。手调结果保存在作品数据里，绘制逻辑留在源码中。 [看 Pro 编辑演示](https://motionharness.top/home/#act5)
- **想试一版剪纸风格，又怕改坏？** 可以先保存一个检查点，试完再恢复当时的源码、作品数据和素材。Studio 的「版本」也能查看你和 Agent 对作品数据做过的编辑，并撤销或重做。 [看版本管理演示](https://motionharness.top/home/#act3)

## 快速开始

准备 **Node.js 22.15 或更新版本**和 **Chrome 或 Chromium**。本地创建、预览、导出和打包均免费，无需 MotionHarness 账号或模型 API Key。想和 Agent 一起做，可以直接用你已有的编程 Agent。

| 你想先做什么 | 从这里开始 |
| --- | --- |
| 让 Agent 做一段自己的动效 | [复制提示词发给 Agent](#让-agent-做第一段动画) |
| 在本机跑通预览和导出 | [用终端生成第一段视频](#直接用终端体验) |
| 先看看有哪些现成效果 | [浏览作品示例](#作品示例) |

### 让 Agent 做第一段动画

把这段发给能在本机运行命令、读写工程文件的编程 Agent，例如 Codex、Claude Code 或 Kimi Code。

```text
请用 npm install -g @motionharness/cli 安装 MotionHarness，运行 mh doctor 检查环境，再运行 mh skill 读取内置创作指南。
在 ./weekend-plans 创建一个 Standard 工程，做一段 5 秒、16:9 的「周末计划」片头。深底浅字，让标题从下方轻轻滑入。
确认预览后，用 mh open ./weekend-plans --local-only 打开 Studio，并把 Studio 地址发给我。
```

1. 在 Studio 播放初稿，把播放头拖到标题出现后的一帧。
2. 在画面下方点「点选标记」，再点一下画面上的标题。写下「把背景改成浅色，文字改成黑色」，按回车保存。
3. 在右侧「修改单」点击「复制读取提示词」。如果看到「本次手动读取」，先展开它。把提示词发给同一个 Agent，改完后回 Studio 查看结果。

![Studio 中的「周末计划」示例，时间线与修改单显示了已完成的画面标记](https://motionharness.top/guide-media/studio-overview-zh.webp)

想在修改完成后留着标记对照，可以在标记详情选「依然保留」。如果想在发送新消息时自动附上待处理标记，可从工程菜单接入「标记自动同步」。目前有 Codex、Claude Code 和 Kimi Code 的 Hook。 [图文教程](https://motionharness.top/guide/#agent) · [标记自动同步](https://motionharness.top/guide/#hook)

### 直接用终端体验

按顺序执行下面的命令。用 Ubuntu 的读者可以先运行 `sudo apt install ffmpeg`，为最后一步准备视频编码器。

```sh
npm install -g @motionharness/cli
mh doctor
mh new ./my-motion
mh open ./my-motion --local-only
mh render ./first-motion.mp4 --project ./my-motion
```

`my-motion` 是一个自带标题入场动画的 Standard 工程，`first-motion.mp4` 是生成的视频。试着把 `./my-motion/src/scene.js` 里的 `title.textContent` 改成自己的标题，保存后回 Studio 看变化。`mh.json` 设置画布尺寸、帧率和时长。在终端可以用 `mh preview --time 1 --output frame.png --project ./my-motion` 检查 1 秒处的画面。

`--local-only` 将运行中的 Studio 服务限制为本机访问。浏览器没有自动打开时，打开回执里 `urls` 列表的第一个地址。也可以运行 `mh studio home` 从首页管理最近工程。 [安装与打开问题](https://motionharness.top/guide/faq/) · [CLI 命令参考](products/cli/README.md)

<details>
<summary>支持的平台与依赖</summary>

| 项目 | 要求 |
| --- | --- |
| 操作系统 | macOS（Apple Silicon / Intel）、Windows 10/11 x64、Ubuntu 24.04（x64 / Arm64） |
| Node.js | 22.15 或更新版本。Intel Mac 使用 x64 版 Node.js |
| 浏览器 | 优先使用 Chrome 或 Chromium，也可使用 Microsoft Edge |
| 工程依赖 | 需要安装工程依赖时（例如新建 Pro），使用 pnpm 10 或更新版本 |
| 视频编码 | macOS 和 Windows 安装包附带 FFmpeg。Ubuntu 使用系统 FFmpeg |

</details>

## 作品示例

| 品牌开场 | 调查叙事 | 原理讲解 |
| --- | --- | --- |
| [![小球跃上 MotionHarness 标志](https://preview.motionharness.top/published/7srrtyF9/thumbnail)](https://motionharness.top/templates/t/XGxyCrHd/?version=3) | [![软木板上的调查线索](https://preview.motionharness.top/published/gkQmsh6j/thumbnail)](https://motionharness.top/templates/t/Hi25BP4a/?version=1) | [![用软色三维结构展示磁轴原理](https://preview.motionharness.top/published/JXCixKDM/thumbnail)](https://motionharness.top/templates/t/7gCNgwYq/?version=1) |
| **MotionHarness 品牌开场** · Standard<br>小球沿标志上行，最后一跳落成橙点。 | **线索板追踪 · 调查叙事模板** · Pro<br>镜头跟着线索移动，可替换照片和文字。 | **磁轴原理** · Pro<br>用三维结构讲清一个机械原理。 |

点击封面可打开模板的固定版本，查看作者与许可。登录 MotionHarness 后可以在线体验或导入工程。 [浏览更多作品](https://motionharness.top/templates/)

## Standard 与 Pro

Standard 用来快速试画面、做初稿。想亲手打磨几个关键元素，或把这段动画留给后续项目复用，可以用 Pro。

<img src="docs/readme/standard-frame.zh-CN.svg" width="640" alt="Standard 通过 prepareFrame(time) 把 Web 场景接入 MotionHarness 的预览和导出。">

| 工程类型 | 适合做什么 | 技术栈与编辑方式 |
| --- | --- | --- |
| **Standard**（默认） | 日常创作、试风格和做初稿 | 用任意 Web 技术栈编写浏览器场景，在 Studio 播放、定位、标注和导出 |
| **Pro** | 对关键元素做精细手调，或做成可复用的模板 | 用 React 和 `@motionharness/sdk` 按需开放编辑控件，在 Studio 调图层、参数、音轨、关键帧和缓动曲线 |

### 为什么先用 Standard，再按需做 Pro？

我们早期把一版宣传片拆成了 180 多个图层，几乎每层都有关键帧。预览慢了，真正改片时却常常只想调一个元素的入场或缓动。现在我们通常先用 Standard 出稿。需要手调时，点 Studio 顶栏的 **PRO**，框选想调整的元素，再把生成的提示词交给 Agent。Agent 会创建一份独立的 Pro 工程，按需开放所选元素的参数和关键帧。两份工程各自保存。

### 源码与参数分开保存

两种工程都将源码、作品数据和素材原件分开保存。动画以绝对秒数驱动，预览和导出遵循同一套时间规则。在 Pro 里手调参数或关键帧，Studio 会把结果写入作品数据，Agent 可以接着改场景代码，减少双方互相覆盖的机会。常用的动画也可以留作模板，下次在 Studio 换文案、调参数就能继续用。 [Agent 创作指南](products/cli/skills/mh-author/SKILL.md) · [SDK](products/sdk/README.md) · [工程与创作语义](docs/architecture/authoring-semantics.md)

想直接试用 Pro，可以新建一个带编辑控件的示例。打开后选中标题图层，在参数面板换一行文字，再试着拖动它的入场关键帧。

```sh
mh new ./my-pro-motion --type pro
mh open ./my-pro-motion --local-only
```

<details>
<summary>看一个最小的 Standard 场景</summary>

用下面的内容替换 `my-motion/src/scene.js`，标题会在一秒内淡入。`prepareFrame(time)` 接收从工程开头算起的秒数，所以直接跳到 0.5 秒也会看到同样的半透明标题。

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

[Standard 创作指南](products/cli/skills/mh-author/SKILL.md)

</details>

## 导出与交付

在 Studio 右上角点「导出」，选 MP4，再点「开始导出」。还要交给同事或 Agent 继续改，就在工程菜单选「导出工程（.vmg）」。对方可以用 MotionHarness 打开这个包，接着编辑。

| 格式 | 用途 |
| --- | --- |
| MP4（H.264 或 H.265） | 播放或分享视频 |
| ProRes MOV（422、422 HQ、4444、4444 XQ） | 用作剪辑素材，其中 4444 和 4444 XQ 支持透明叠加 |
| PNG、PNG 序列（ZIP）、APNG、GIF、动态 WebP | 静帧、序列或循环动图 |
| WAV（48 kHz、24 位立体声） | 声音混音 |
| `.vmg` | 打包当前源码、作品数据和所用素材原件，方便接手编辑。检查点历史保存在本地原工程中 |

可以在终端打包 `my-motion` 示例，再把 `.vmg` 解到新目录打开。

```sh
mh pack ./motion.vmg --project ./my-motion
mh unpack ./motion.vmg ./my-motion-copy
mh open ./my-motion-copy --local-only
```

使用 Linux 发行包导出 MP4、MOV、GIF 或 WebP 时，请安装系统 FFmpeg（Ubuntu 可用 `sudo apt install ffmpeg`）。ProRes 需要 FFmpeg 7 或更新版本。 [导出选项](products/cli/skills/mh-author/standard/rendering.md)

## Motion Hub 模板社区

让有价值的创意流动起来。你可以在 Motion Hub 按用途和视觉风格筛选，先看看标题怎么入场、镜头怎么转，再决定是借用它的风格，还是基于这份工程继续做。 [浏览 Motion Hub](https://motionharness.top/templates/)

1. **在线体验。** 公开目录可直接浏览。登录后就能在详情页播放、暂停和定位预构建的模板，无需下载工程。部分模板还可打开「云端 Studio 预览」，直接在浏览器里试调参数、查看画面。这些操作无需 Agent 参与。
2. **借用风格。** 选「以该风格继续创作」，把提示词发给 Agent。它可以参考配色、材质、字体、版式和运动节奏，用你的内容做一份新工程。
3. **从模板接着做。** 选「使用该模板建立工程」，把包含固定版本链接的提示词发给 Agent，或在本地 Studio 的模板社区创建工程。从这个版本开始换文案、素材，再编辑和导出。

想请 Agent 找风格时，可以让它先读 `mh skill --name mh-style`。它从推荐模板中挑选匹配的参考，先看预构建画面抽取的参考帧，需要弄清复杂效果时再读取相关源码。模板导入与风格参考使用 MotionHarness 账户。 [风格指南](products/cli/skills/mh-style/SKILL.md) · [模板导入与投稿命令](products/cli/skills/mh-author/hub.md)

也可以从 Studio 首页的「投稿工作台」提交自己的 Standard 或 Pro 工程，附上许可和素材署名。审核通过后，其他人可以预览并下载可编辑的工程。付费模板是后续规划。

## 审阅与后期

- **云端审阅。** 登录后可以把工程上传到自己的云端空间，生成审阅链接给客户或同事看画面、提评论。回到本地运行 `mh cloud pull`，把评论带回 Studio 成为 AI 标记，继续改稿。 [云端审阅教程](https://motionharness.top/guide/#review)
- **DaVinci Resolve。** 可选桥接组件支持在 macOS 上把 MotionHarness 动效发送到 DaVinci Resolve Studio。在 MotionHarness 修改后，可以按原规格更新已关联的剪辑素材。 [桥接安装与支持范围](packages/bridge/davinci/README.md)

## 开源与贡献

我们很想知道 MotionHarness 在你的实际项目里用起来怎么样。哪些地方顺手，哪些地方卡住了，都欢迎告诉我们。

本仓库包含创作 SDK、本地 CLI 和 Studio、共享编辑内核、项目格式和可选的 DaVinci Resolve 桥接组件。Motion Hub 目录、账户和云端审阅由官方在线服务提供，本仓库包含对应的客户端功能。

- 报告缺陷、提出功能建议前，可以先查找已有问题。报告时附上 MotionHarness 版本、系统、复现步骤、预期结果和实际结果。 [GitHub Issues](https://github.com/MotionHarness/motionharness/issues)
- 贡献代码、测试或文档。 [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md)
- 安全漏洞请按文档私下报告。 [安全策略](SECURITY.md)
- 查看发布记录。 [更新日志](CHANGELOG.md) · [GitHub Releases](https://github.com/MotionHarness/motionharness/releases)

## 许可

- SDK 自有代码（`products/sdk`）采用 **MIT**。 [SDK 许可](products/sdk/LICENSE) · [MIT 全文](licenses/MIT.txt)
- CLI、Studio、编辑内核及本仓库其他 MotionHarness 自有模块采用 **GPL-3.0-only**，另有明确许可的材料按其声明。 [仓库许可](LICENSE) · [GPL-3.0-only 全文](licenses/GPL-3.0-only.txt)
- `products/cli/release/media` 下的独立媒体工具重建配方沿用限定范围的 **0BSD** 授权。 [重建配方许可](products/cli/release/media/LICENSE)
- 第三方依赖、字体、素材及改编组件保留各自的许可和来源声明。此前按 Apache-2.0 发布版本的既有授权继续有效。 [许可范围、商标与第三方声明](NOTICE)

## 开发

在公开仓库的根目录准备 Node.js 22.15+ 和 pnpm 10.33.0。构建原生 CLI 和 WASM 编辑内核需要 Rust 工具链，用 `rustup target add wasm32-unknown-unknown` 安装 WASM 目标。Windows 原生构建需要 Visual Studio C++ Build Tools 和 Windows SDK。Linux 原生构建需要 C/C++ 编译和链接工具。

```sh
git clone https://github.com/MotionHarness/motionharness.git
cd motionharness
pnpm install --frozen-lockfile
pnpm check:pr --dry-run
pnpm check:pr
```

- `pnpm build` 构建共享包、WASM 编辑内核和开发版原生 CLI。
- `pnpm check:pr` 按 Git 变更选择构建、类型检查与测试，与 PR CI 共用入口。用 `--dry-run` 查看计划，`--base <引用>` 指定比较起点。 [贡献检查说明](CONTRIBUTING.md#按变更范围验证)
- `pnpm check` 运行全仓构建、类型检查、常规测试、独立 SDK 消费与发行规则检查。加 `--browser` 可验证浏览器创作、编辑、热更新和检查点。加 `--capture` 可验证实际 PNG 和 MP4 输出、取消和故障恢复。
- `pnpm release:cli:npm --candidate --out .tmp/mh-candidate` 在本地组装当前平台的 npm 安装候选。

临时工程、日志和验收产物统一放在 Git 忽略的 `.tmp/` 中。Turbo 管理构建顺序，`pnpm check --dry-run` 可查看任务计划。

### 源码构建运行示例

```sh
pnpm build
products/cli/target/debug/MotionHarness new .tmp/demo --type pro --sdk "file:$(pwd)/products/sdk"
products/cli/target/debug/MotionHarness open .tmp/demo --local-only
```

上面的路径示例适用于 macOS 和 Linux。Windows 原生程序名为 `MotionHarness.exe`。可用 `MH_BROWSER_PATH` 指定浏览器的可执行文件或 PATH 中的命令名，运行 `mh doctor` 查看实际选用的浏览器。

macOS 和 Windows 发行包自带独立的 FFmpeg 和 ffprobe（**GPL-2.0-or-later**，含 `libx264` 与 `libx265`）。对应源码、许可与重建脚本随包放在 `licenses/media` 下。Linux 使用系统 FFmpeg 和 ffprobe。各平台均可用 `MH_FFMPEG` 和 `MH_FFPROBE` 指定兼容程序。单帧 PNG、APNG、PNG 序列和 WAV 由 MotionHarness 直接写出。

## 模块

| 位置 | 职责 |
| --- | --- |
| `products/sdk` | Standard 场景类型、Pro React 组件契约与秒制时间接口（MIT） |
| `products/cli` | 原生 Rust CLI、本地宿主、工程与检查点管理、打包及导出 |
| `packages/edit-kernel` | 原生 CLI 与浏览器 WASM 共用的 Rust 编辑和校验内核 |
| `packages/core` | 实例求值、关键帧、迁移、帧准备、音频时间映射与资源生命周期 |
| `packages/studio` | Studio 编辑器和共享模板浏览界面 |
| `packages/ui` | 共享 React 控件、主题与界面样式 |
| `packages/builder` | TSX/Vite 构建与浏览器组件声明发现 |
| `packages/project-format` | 可编辑工程包格式与完整性校验 |
| `packages/bridge/davinci` | 可选 DaVinci Resolve 桥接组件 |
| `packages/renderer` | 独立于原生 CLI 维护的浏览器渲染器，使用 Element Capture、Canvas 和 WebCodecs |

SDK、CLI、平台安装包和 DaVinci 桥接组件采用统一版本号。版本标签触发跨平台构建和 npm 发布。 [架构与概念](docs/ARCHITECTURE.md) · [声音与共享时间](docs/architecture/audio-and-time.md) · [发布 CI](docs/release-ci.md)

## 使用统计

配置了统计接收服务的发行版默认启用匿名使用统计，并在首次使用时说明。源码构建只有显式配置 `MH_TELEMETRY_ENDPOINT` 才启用统计。CLI 和本地 Studio 共用一项持久选择，可用 `mh telemetry disable` 或 Studio 设置关闭。单进程也可通过 `MH_TELEMETRY_DISABLED=1`、`DO_NOT_TRACK=1` 或 `MH_TELEMETRY_ENDPOINT=""` 禁用。 [采集字段与保存方式](docs/telemetry.md)
