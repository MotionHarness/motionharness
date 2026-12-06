# MotionHarness

[English](README.md) · [简体中文](README.zh-CN.md)

MotionHarness 面向视频后期与 AI 辅助动效创作：Standard 默认用普通浏览器场景创作、预览和导出，不要求 React 或可编辑图层；Pro 用 React 组件（`@motionharness/sdk`）开放图层、参数、音轨与关键帧编辑。两种工程独立保存，源码、作品数据与素材原件分离，动画由统一的绝对秒制时间驱动。

[架构与概念](docs/ARCHITECTURE.md) · [声音与共享时间](docs/architecture/audio-and-time.md) · [创作语义](docs/architecture/authoring-semantics.md) · [mh-author Skill](products/cli/skills/mh-author/SKILL.md)

参与开发请阅读[贡献指南](CONTRIBUTING.md)与[行为准则](CODE_OF_CONDUCT.md)。版本变更见[更新日志](CHANGELOG.md)，缺陷和改进建议使用仓库的 Issue 表单，安全问题按[私下报告说明](SECURITY.md)处理。

## 快速开始

使用 npm 全局安装 CLI（需要 Node.js 22.15+ 和 Chrome/Chromium；Linux 请通过包管理器安装 FFmpeg）：

```sh
npm install -g @motionharness/cli
mh doctor
mh new ./my-project
mh open ./my-project
```

- `mh new <新目录>` 默认创建 Standard 工程；`--type pro` 创建独立 Pro React 工程。
- `mh open <工程目录>` 打开指定工程的本地 Studio。
- `mh studio home` 打开 Studio 首页，管理最近工程与工作区工具。
- `mh render <输出文件> --project <工程目录>` 支持导出 PNG、APNG、PNG 序列（ZIP）、WAV 混音、MP4（H.264 / H.265）、ProRes MOV（422 / 422 HQ / 4444 / 4444 XQ）、GIF 与动态 WebP。

## 许可

- SDK 自有代码（`products/sdk`）采用 **MIT**（见 [products/sdk/LICENSE](products/sdk/LICENSE) 与 [licenses/MIT.txt](licenses/MIT.txt)）。
- CLI、Studio、编辑内核及本仓库其他 MotionHarness 自有模块采用 **GPL-3.0-only**（见 [LICENSE](LICENSE) 与 [licenses/GPL-3.0-only.txt](licenses/GPL-3.0-only.txt)）。
- `products/cli/release/media` 下的媒体工具重建配方沿用其限定范围的 **0BSD** 授权（见 [products/cli/release/media/LICENSE](products/cli/release/media/LICENSE)）。
- 第三方依赖、字体、素材及改编组件保留各自原有许可；各模块的 `NOTICE`、`THIRD_PARTY_NOTICES.md`、`OPENFX_LICENSE`、`SHADCN_PROVENANCE.md` 及字体许可须完整保留。此前已按 Apache-2.0 发布版本的既有授权不受影响。

完整授权范围与声明见 [NOTICE](NOTICE) 及各包根目录下的 `LICENSE` / `NOTICE`。

## 开发

SDK 与 CLI 的 Node.js 最低版本为 22.15，仓库使用 pnpm 10.33.0。开发构建还需要 Rust，并执行 `rustup target add wasm32-unknown-unknown`，用于生成浏览器共享编辑内核。CLI 发行目标为 macOS（Apple Silicon 和 Intel）、Windows 10/11 x64 和 Ubuntu 24.04（x64 / Arm64）；浏览器优先使用 Chrome/Chromium，找不到时回退到 Microsoft Edge。Windows Rust 构建需要 Visual Studio C++ Build Tools 和 Windows SDK。

开发过程产生的临时数据与日志统一写入 Git 忽略的 `.tmp/`。

Standard 和 Pro 均支持导出 MP4（H.264、H.265）、ProRes MOV（422、422 HQ、4444、4444 XQ）、GIF 和动态 WebP（具体选项取决于 FFmpeg 实测可用的编码器；ProRes 需要 FFmpeg 7+）。macOS 和 Windows 发行包内置独立的 **GPL** FFmpeg／ffprobe（`GPL-2.0-or-later`，含 `libx264` 与 `libx265`），对应上游源码、许可和重建脚本随包保存在 `licenses/media`。Linux 使用系统工具，可用 `sudo apt install ffmpeg` 安装。各平台均可用 `MH_FFMPEG`／`MH_FFPROBE` 指定兼容的替代程序。

单帧 PNG、APNG、PNG 序列（ZIP）和 48 kHz / 24 位立体声 WAV 混音不需要 FFmpeg。

```sh
pnpm install --frozen-lockfile
pnpm check:pr --dry-run
pnpm check:pr
```

- `pnpm build`：构建共享包、WASM 编辑内核和开发版原生 CLI。
- `pnpm check:pr`：根据 Git 变更选择公开模块及必要依赖方，执行构建、类型检查和相关测试。`--dry-run` 查看计划，`--base <引用>` 指定比较起点。PR CI 使用同一个入口，范围与限制见[贡献指南](CONTRIBUTING.md)。
- `pnpm check`：构建、类型检查、常规测试、独立 SDK 消费及发行规则检查。
- `pnpm check --browser`：增加 React 创作、编辑、实时修改和 Checkpoint 浏览器验收。
- `pnpm check --capture`：再运行真实 PNG/MP4 输出、取消和故障恢复验收。
- `pnpm release:cli:npm --candidate --out .tmp/mh-candidate`：构建当前平台的 npm 安装候选，不自动发布。

构建图由 Turbo 管理。浏览器验收、原生构建和独立消费顺序执行，避免多个进程同时清理共享产物。`pnpm check --dry-run` 可查看执行计划。

### 源码构建运行示例

```sh
pnpm build
products/cli/target/debug/MotionHarness new .tmp/demo --type pro --sdk "file:$(pwd)/products/sdk"
products/cli/target/debug/MotionHarness open .tmp/demo
```

原生 CLI 和浏览器验收脚本优先使用 `MH_BROWSER_PATH` 指定的可执行文件或 PATH 命令名；未设置时自动查找 Chrome/Chromium（macOS 查找系统和用户 Applications 目录，Windows 查找 `LOCALAPPDATA` 和 `Program Files`），都找不到时按相同顺序查找 Microsoft Edge。`mh doctor` 的 `browser` 字段报告实际使用的浏览器及其来源。无效的显式设置会直接报错，不会静默换用其他浏览器。

容器需允许浏览器创建本地 Unix socket 并正常启动；代理网络可通过标准 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`（及小写形式）或 `CARGO_HTTP_PROXY` 配置，Turbo 会将它们透传给 Rust 构建。

## 使用统计

源码构建默认**不**采集或上传使用统计，仅当显式配置 `MH_TELEMETRY_ENDPOINT` 时生效。配置了统计服务的发行版本默认启用匿名使用统计，并在首次使用时告知。

可随时通过 `mh telemetry disable` 或本地 Studio 的使用统计设置永久关闭，也可通过 `MH_TELEMETRY_DISABLED=1`、`DO_NOT_TRACK=1` 或 `MH_TELEMETRY_ENDPOINT=""` 按进程禁用。CLI 与 Studio 共用持久选择，关闭会停止采集和后续上传并清理未发送队列。具体字段、稳定随机安装 ID 与数据保存方式见[使用统计说明](docs/telemetry.md)。

## 模块

| 位置 | 职责 |
| --- | --- |
| `products/sdk` | 公开 Standard 场景类型、Pro React 组件契约与统一秒制时间接口（MIT） |
| `products/cli` | 原生 Rust CLI、本地 daemon、工程保存/历史/交付及导出（GPL-3.0-only） |
| `packages/edit-kernel` | 共享 Rust 编辑与校验内核，同时编译到原生 CLI 与浏览器 WASM（GPL-3.0-only） |
| `packages/core` | 实例数据、关键帧、迁移、帧准备、音频时间映射与资源生命周期 |
| `packages/studio` | Studio 编辑器界面与共享模板社区视图 |
| `packages/ui` | 共享 React UI 控件、明暗主题与玻璃/表面视觉系统 |
| `packages/builder` | TSX/Vite 构建工具与浏览器声明发现 |
| `packages/project-format` | 工作工程包格式、ZIP 路径安全与完整性校验 |
| `packages/bridge/davinci` | 可选 DaVinci Resolve 桥接组件（`@motionharness/bridge-davinci`） |
| `packages/renderer` | 独立维护的浏览器 Element Capture、Canvas/WebCodecs 导出与输出契约（当前原生 CLI 发行包排除该包） |

SDK、npm CLI、平台 CLI 包、Rust CLI 与 DaVinci 桥接组件保持统一的公开版本序列；内部工作区包不单独发布。正式版本通过 tag 触发各平台的原生构建，在同一个 Ubuntu 任务中验证各包可下载后再通过 OIDC 发布 CLI 入口，配置与续跑说明见 [发布 CI](docs/release-ci.md)。
