# MotionHarness

MotionHarness 面向视频后期人员：Standard 默认用浏览器场景创作、预览和导出，不要求 React 或可编辑图层；Pro 用 React 组件开放图层、参数与关键帧编辑。两种工程独立保存，动画均由工程绝对秒制时间驱动。

[架构与概念](docs/ARCHITECTURE.md) · [声音与共享时间](docs/architecture/audio-and-time.md)

参与开发请阅读[贡献指南](CONTRIBUTING.md)。缺陷和改进建议使用仓库的 Issue 表单，安全问题按[私下报告说明](SECURITY.md)处理。

创作指引见 [mh-author Skill](products/cli/skills/mh-author/SKILL.md)。

## 许可

SDK 自有代码采用 MIT；CLI、Studio 和公开本地模块的自有代码采用 GPL-3.0-only。完整许可与授权范围见 [LICENSE](LICENSE) 和各包的 `LICENSE`。后端、官网、内部看板、部署运维资料、专利、templates 与 examples 不在此次授权范围内。第三方依赖、字体、素材及改编组件继续适用各自的许可；各模块的 `THIRD_PARTY_NOTICES.md`、OpenFX 与字体许可、shadcn/ui 来源声明均须保留。此前已经按 Apache-2.0 发布版本的既有授权不受此次变更影响。

## 开发

SDK 与 CLI 的 Node.js 最低版本统一为 22.15，仓库使用 pnpm 10.33.0。开发构建还需要 Rust，并执行 `rustup target add wasm32-unknown-unknown`，用于生成浏览器共享编辑内核。CLI 发行目标为 macOS（Apple Silicon 和 Intel）、Windows 10/11 x64 和 Ubuntu 24.04（x64 / Arm64）；浏览器使用 Chrome/Chromium，找不到时回退到 Microsoft Edge（Windows 上的 Edge 尚未实机验收）。Windows Rust 构建需要 Visual Studio C++ Build Tools 和 Windows SDK。

本机真实服务配置与凭据保存在 Git 忽略的 `.local/`，临时数据与日志写入 `.tmp/`。

Standard 和 Pro 都可以导出 MP4（H.264、H.265）、ProRes MOV（422、422 HQ、4444、4444 XQ）、GIF 和动态 WebP。这些选项取决于 FFmpeg 实测可用的编码器；ProRes 需要 FFmpeg 7 或更新版。macOS 和 Windows 发行包内置 LGPL FFmpeg／ffprobe，对应源码、补丁和构建方法随包保存在 `licenses/media`。Linux 使用系统工具，可用 `sudo apt install ffmpeg` 安装。各平台均可用 `MH_FFMPEG`／`MH_FFPROBE` 指定兼容的替代程序。

单帧 PNG、APNG、PNG 序列（ZIP）和 WAV 混音不需要 FFmpeg。APNG 是一个可循环播放的无损动画；PNG 序列包含按顺序编号的帧和帧率清单。WAV 输出所选区间的 48 kHz、24 位立体声混音。

```sh
pnpm install --frozen-lockfile
pnpm check:pr --dry-run
pnpm check:pr
```

- `pnpm build` 构建共享包和原生 CLI。
- `pnpm check:pr` 根据 Git 变更选择公开模块及必要依赖方，执行构建、类型检查和相关测试。`--dry-run` 查看计划，`--base <引用>` 指定比较起点。PR CI 使用同一个入口，范围与限制见[贡献指南](CONTRIBUTING.md)。
- `pnpm check` 构建、类型检查、常规测试、独立 SDK 消费及发行规则检查。
- `pnpm check --browser` 增加新 React 创作、编辑、实时修改和 Checkpoint 验收。
- `pnpm check --capture` 再运行真实 PNG/MP4 输出、取消和故障恢复。
- 动效工程使用 `mh open <工程目录>` 打开 Studio。`mh new <新目录>` 默认创建 Standard；`--type pro` 创建独立 Pro 工程。
- `pnpm prepare:public --out .tmp/public-candidate` 生成完整本地产品的公开源码候选，具体边界和独立验收见[公开候选说明](docs/public-repository.md)。
- `pnpm release:cli:npm --candidate --out .tmp/mh-candidate` 构建当前平台的 npm 安装候选，不自动发布。

构建图由 Turbo 管理。浏览器验收、原生构建和独立消费顺序执行，避免多个进程同时清理共享产物。`pnpm check --dry-run` 查看计划。

### Linux 源码开发

Linux 使用上面的 Node.js、pnpm 和 Rust 工具链，并安装 Chrome 或 Chromium。
`pnpm build` 构建共享包、浏览器 WASM 编辑内核和开发版原生 CLI。Ubuntu 24.04（x64 / Arm64） 也可直接用 npm 安装发行包。

```sh
pnpm build
products/cli/target/debug/MotionHarness new .tmp/demo --type pro --sdk "file:$(pwd)/products/sdk"
products/cli/target/debug/MotionHarness open .tmp/demo
```

原生 CLI 和浏览器验收脚本优先使用 `MH_BROWSER_PATH` 指定的可执行文件或 PATH 命令名；
未设置时从 PATH 查找 Chrome/Chromium，macOS 还会查找系统和用户的 Applications 目录，Windows 还会查找 LOCALAPPDATA 和 Program Files 下的标准安装位置。
都找不到时再按同样顺序查找 Microsoft Edge。`mh doctor` 的 `browser` 字段报告实际使用的浏览器及其来源。
不需要把某台机器的安装路径写入源码。无效的显式设置会报错，不会静默换用其他浏览器。

容器需允许浏览器创建本地 Unix socket 并正常启动；仅完成构建或 `mh doctor` 不能替代
Studio、预览与导出的实际浏览器验收。代理网络可通过标准 `HTTP_PROXY` / `HTTPS_PROXY` /
`NO_PROXY`（及小写形式）或 `CARGO_HTTP_PROXY` 配置，Turbo 会将它们传给 Rust 构建。

## 使用统计

配置了统计服务的发行版本默认启用使用统计，并在首次使用时告知。可通过 `mh telemetry disable` 或本地 Studio 的使用统计设置关闭。CLI 与 Studio 共用持久选择，关闭会停止采集和后续上传并清理未发送队列。具体字段、稳定随机安装 ID 与数据保存方式见[使用统计说明](docs/telemetry.md)。

## 模块

| 位置 | 职责 |
| --- | --- |
| products/sdk | Standard 场景类型、Pro React 组件契约与统一秒制时间接口 |
| products/cli | 原生命令、固定 host、工程保存/历史/交付及导出 |
| packages/core | 实例数据、关键帧、迁移、帧准备与资源生命周期 |
| packages/studio | Studio 界面；目录名是内部实现路径 |
| packages/builder | 正常 TSX 编译、浏览器声明发现的构建产物 |
| packages/renderer | 独立维护的浏览器 Element Capture、Canvas/WebCodecs 导出与输出契约；源码与测试保留，当前 CLI 生产依赖和发行包排除该包 |
| packages/project-format | 当前工作工程包、ZIP 路径和完整性校验 |

本轮不兼容旧 MotionHarness/MHC 创作模型。组、组件与素材实例支持共享时间重映射，声音支持基础编辑、混音和导出；复杂转场和调音台留待后续需求。SDK、npm CLI、平台 CLI 包与 Rust 的公开版本保持一致；内部包不属于该发布序列。

正式版本通过 tag 触发各平台的原生构建，在同一个 Ubuntu 任务中验证各包可下载后再发布 CLI 入口。配置与续跑说明见 [发布 CI](docs/release-ci.md)。
