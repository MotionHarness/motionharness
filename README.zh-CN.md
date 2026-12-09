<h1 align="center">MotionHarness</h1>

<p align="center"><strong>万千动态，由你导演。</strong></p>

<p align="center">
  面向 AI Agent 时代的开放式动效工作台——<strong>不限技术栈，以极短上下文释放模型审美，用人机协作完成最后 10% 的精修。</strong>
</p>

<p align="center">
  <a href="https://motionharness.top/"><strong>官网 motionharness.top</strong></a> ·
  <a href="#安装-motionharness">安装</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#motionharness-宣传片">观看宣传片</a> ·
  <a href="README.md" lang="en">English</a>
</p>

## 为什么是 MotionHarness？

当下的 SOTA 模型已经具备极高的代码与动效审美，**90% 的动效创作，并不需要一套厚重的传统编辑器。**

<img src="docs/readme/workflow.zh-CN.svg" width="640" alt="做片分工示意。约 90% 交给 Agent 制作，最后约 10% 由你精修。">

把 Agent 塞进封闭的编辑器和私有框架里，往往适得其反：冗长的 API 和脚手架不仅消耗大量 Token、拖慢生成速度，更会**污染上下文，拉低 SOTA 模型原本的审美上限**。而如果放任 Agent 自己从零创造工具制作视频，又会陷入每次重复造轮子、难以精准描述画面修改位置、多轮迭代无法对比回溯的困境。

**MotionHarness 不做束缚 AI 的封闭编辑器，而是做 Agent 的轻量化跑道、人类的趁手导演台：**

- **Standard 开放架构，不限任何技术栈**：不绑定特定动画库或专有 DSL，只保留极简的核心契约 `prepareFrame(time)`。Canvas、SVG、Three.js、GSAP 或原生 CSS，Agent 擅长什么就用什么，把创意空间完整留给模型。
- **极短上下文，守住模型审美**：即使 Agent 已经拥有了独自编写工具的能力，但完整和快速的工具链能让 Agent 在更短的上下文内制作出同样的作品，进而提升 Agent 审美。我们通过**上百轮真实场景、累计 50 亿+ Token 的实测与收束**，持续精简文档与 CLI 工具链——减少重复造轮子与无效试错，让上下文保持干净。**越复杂的动效，吐字越少、出片越快、审美越稳。**
- **为人机高频协作而生**：Agent 也许不需要工具，但人始终需要。MotionHarness 用**确定性时空坐标的 AI 标记**和**按需拆分的 Pro 模式**，让人类把精力集中在最后 10% 的精准微调与商业复用上。

## 安装 MotionHarness

需要 **Node.js 22.15 或更新版本**和 **Chrome 或 Chromium**。可以让编程 Agent 安装，也可以在本机终端使用 npm。

### Agent 调用

**安装前，建议在 Agent 的权限设置里允许它在沙箱外运行本机安装命令。** 如果只装在 Agent 的沙箱里，本机终端可能找不到 `mh`，导致 Studio 无法打开。

把下面的提示词复制给你的编程 Agent。

```text
请安装 MotionHarness（帧驭）的 CLI：npm install -g @motionharness/cli。
运行 mh doctor，并阅读 mh skill。
如果 Studio 没有自动打开，请运行 mh studio home。
后续我会提供相关的需求，用于创建可编辑的动画工程。
```

### npm 调用

在本机终端运行安装命令。

```sh
npm install -g @motionharness/cli
```

如果首次安装后 Studio 教程没有自动打开，运行下面的命令。

```sh
mh studio home
```

装好后，可以跟着[快速开始](#快速开始)做第一段动效。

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

## MotionHarness 宣传片

https://github.com/user-attachments/assets/05584ca3-a0ae-46bf-bd94-65ea2654fbd6

2 分 08 秒 · [在 B 站观看](https://www.bilibili.com/video/BV1uUW36kEpC/) · [看官网交互演示](https://motionharness.top/home/#act1)

> 这支风格跳脱的宣传片**全部使用 MotionHarness 制作**，用来直观证明：这套工具链几乎不会束缚或稀释 Agent 的审美。

## AI 做的动画，你也能上手改

> 做一段 8 秒的像素城市开场，主角从左边走进来。

这是官网演示里的第一条需求。Agent 可以自由选择 Canvas 绘制街景、Three.js 搭三维镜头，或 GSAP 编排动作；MotionHarness 接管预览、标记、版本与导出，让它少做重复的工程脏活。 [看像素夜城演示](https://motionharness.top/home/#act1)

- **3.25 秒画面不对，懒得写小作文描述？** 在 Studio 停到那一帧，直接点选或框住目标，写下一句话。**AI 标记**会自动附带精确的时间戳与像素坐标交给 Agent（Pro 模式下可进一步精确到具体图层或参数）。点一下，少费口舌，多留创意。 [看 AI 标记演示](https://motionharness.top/home/#act2)
- **想让主角晚半拍入场，微调缓动曲线？** 不必把整个工程硬拆成上百个卡顿的图层。用 AI 标记框选要细调的元素，让 Agent 在 **Pro 模式**下按需开放关键帧与参数。图层管理、关键帧拖动、曲线调节、左右拖拽调参，传统动效软件用户零门槛上手。手调参数与绘制源码彻底隔离，互不冲突。 [看 Pro 编辑演示](https://motionharness.top/home/#act5)
- **想试一版剪纸风格，又怕改坏？** 保存一个检查点即可放心实验，随时一键恢复当时的源码、作品数据和素材。Studio 的「版本」侧栏清晰记录每一轮修改，支持随时对比、撤销或重做。 [看版本管理演示](https://motionharness.top/home/#act3)

## 快速开始

准备 **Node.js 22.15 或更新版本**和 **Chrome 或 Chromium**。本地创建、预览、导出和打包完全免费，无需 MotionHarness 账号或模型 API Key。走 Agent 路线时，直接使用你已有的编程 Agent。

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

MotionHarness 拥有一体两面的架构设计：Standard 负责用最短上下文放飞 AI 审美，Pro 负责对核心元素做商业级精修与模板沉淀。

<img src="docs/readme/standard-frame.zh-CN.svg" width="640" alt="Standard 通过 prepareFrame(time) 把 Web 场景接入 MotionHarness 的预览和导出。">

| 工程类型 | 核心定位 | 技术栈与编辑方式 |
| --- | --- | --- |
| **Standard**（默认） | 覆盖 90% 的日常创作与创意探索，最小化上下文开销 | 任意前端技术栈（HTML/CSS/JS、SVG、Canvas、WebGL、Three.js、GSAP 等），仅遵循极简核心契约；在 Studio 预览、时空标注、版本对比与导出 |
| **Pro** | 解决最后 10% 的精细手调，以及商业项目模板复用 | 基于 React 与 `@motionharness/sdk` 按需开放编辑控件；在 Studio 手调图层、参数、音轨、关键帧和缓动曲线 |

### 为什么推荐「先 Standard，再按需进 Pro」？

在早期实践中，我们尝试过让 Agent 把整段动画的所有元素都拆成上百个带关键帧的图层——结果不仅运行效率低、消耗大量 Token，而且 90% 的结构性改动其实直接交给 Agent 更高效。

更科学的流程是：在 Standard 中快速制作初版 -> 点击 Studio 顶栏的 **PRO** 并框选需要细调的关键元素 -> 将生成的提示词交给 Agent。Agent 会单独创建一份 Pro 工程，仅把你选中的元素拆解为专业级关键帧与参数，原 Standard 工程完整保留。

### 源码与参数彻底隔离

两种工程均将源码、作品数据与素材原件分开保存，且动画统一以绝对秒数驱动（预览与导出遵循同一套确定性时间规则）：

- **告别编辑冲突**：在 Pro 中手调参数与关键帧无需写回源码，从底层避免人类微调与 Agent 修改代码互相覆盖。
- **脱离 Agent 也能复用**：拆解好的工程可直接作为商业模板沉淀下来，后续交付只需修改参数与文案，无需再次调用 Agent。

想直接体验 Pro 的参数与关键帧编辑，可以新建一个示例工程：

```sh
mh new ./my-pro-motion --type pro
mh open ./my-pro-motion --local-only
```

[Agent 创作指南](products/cli/skills/mh-author/SKILL.md) · [SDK](products/sdk/README.md) · [工程与创作语义](docs/architecture/authoring-semantics.md)

<details>
<summary>看一个最小的 Standard 场景</summary>

只需要实现一个接收绝对秒数 `time` 的 `prepareFrame(time)`，就能接入完整的预览、时空标注、帧级定位与视频导出。用下面的内容替换 `my-motion/src/scene.js`，标题会在一秒内淡入；直接跳到 0.5 秒也能确定性地看到半透明状态：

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

在 Studio 右上角点「导出」，选 MP4，再点「开始导出」。还要交给同事或 Agent 继续改，就在工程菜单选「导出工程（.vmg）」，发给谁收到就能直接打开继续调。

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

测试环境无法覆盖所有真实创作场景，非常需要你的真实反馈。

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

新安装默认关闭使用统计。配置了统计接收服务时，首次进入新手教程可以选择是否开启。CLI 和本地 Studio 共用保存的偏好，可在 Studio 设置里更改，也可运行 `mh telemetry enable` 或 `mh telemetry disable`。源码构建需要显式设置 `MH_TELEMETRY_ENDPOINT` 才能采集和发送统计。单进程也可通过 `MH_TELEMETRY_DISABLED=1`、`DO_NOT_TRACK=1` 或 `MH_TELEMETRY_ENDPOINT=""` 禁用。 [采集字段与保存方式](docs/telemetry.md)
