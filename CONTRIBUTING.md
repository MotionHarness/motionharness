# 为 MotionHarness 贡献

本指南面向 [MotionHarness/motionharness](https://github.com/MotionHarness/motionharness) 的外部贡献者。你可以贡献 SDK、原生 CLI、Studio、共享本地模块及其文档和测试。后端、官网、内部看板、部署运维资料、templates 和 examples 不在公开贡献范围内。本地创作、预览、导出与工程打包无需登录，也不依赖私有服务。

## 提交问题或建议

先搜索[已有 Issue](https://github.com/MotionHarness/motionharness/issues)。报告 bug 时，提供最小重现步骤、版本、平台、实际结果和预期结果。功能建议说明要完成的任务、现有障碍和可考虑的替代方案。涉及新接口、工程格式或跨模块行为的改动，先用 Issue 说明方案，便于确认范围。

安全问题先阅读 [SECURITY.md](SECURITY.md)，按其中说明选择报告方式。不要在公开 Issue 或 PR 中贴出尚未修复的漏洞利用细节、凭据或私有工程。

## 准备开发环境

先准备 Git、Node.js 和 pnpm。纯文档修改的 `check:pr` 运行轻量检查，不需要 Rust 或 Chrome。代码开发按检查计划准备额外工具。

- Git。
- Node.js 22.15.0 或更新版本。现有 CI 使用 22.15.0。
- pnpm 10.33.0，与仓库锁文件和 CI 保持一致。
- 计划需要原生 CLI 或 WASM 构建时，安装 Rust 和 rustup。现有 CI 使用 Rust 1.99.0，并安装 `wasm32-unknown-unknown` 目标。
- 计划需要浏览器验证或你要手动预览、导出时，安装 Chrome 或 Chromium。CLI 自动查找已安装的浏览器，也可通过 `MH_BROWSER_PATH` 指定可执行文件路径或 PATH 中的命令名。

Windows 原生构建还需要 Visual Studio C++ Build Tools 和 Windows SDK。Linux 原生构建需要 C/C++ 编译和链接工具。涉及 TLA+ 模型的修改还需要 Java 17 或更新版本。涉及视频编码的验收按[开发说明](README.md#开发)准备 FFmpeg；单帧 PNG 与贡献检查的原生冒烟验证不需要 FFmpeg。

1. 在 GitHub Fork 公开仓库。将下方 `YOUR-USERNAME` 替换为你的 GitHub 用户名，再克隆 Fork。

   ```sh
   git clone https://github.com/YOUR-USERNAME/motionharness.git
   cd motionharness
   git remote add upstream https://github.com/MotionHarness/motionharness.git
   git fetch upstream main
   git switch -c fix/short-description upstream/main
   ```

2. 安装指定版本的 pnpm。如果已安装 10.33.0，可跳过安装命令。

   ```sh
   npm install --global --ignore-scripts pnpm@10.33.0
   node --version
   pnpm --version
   ```

3. 在仓库根目录安装工作区依赖，然后查看本次变更的检查计划。

   ```sh
   pnpm install --frozen-lockfile
   pnpm check:pr --dry-run
   ```

`--dry-run` 输出 JSON 计划，列出变更文件、受影响的公开包、选择原因、工具需求和将执行的命令，不运行构建或测试。尚未修改文件时，计划不代表后续源码改动的验证范围。

如果计划需要 Rust，在仓库根目录配置与现有 CI 一致的工具链。

```sh
rustup toolchain install 1.99.0 --profile minimal
rustup override set 1.99.0
rustup target add wasm32-unknown-unknown --toolchain 1.99.0
```

如果计划需要浏览器，确认 Chrome 或 Chromium 已安装，或设置 `MH_BROWSER_PATH`。修改代码后重新查看计划，再运行检查。

## 按变更范围验证

在仓库根目录运行 `pnpm check:pr`。命令根据 Git 变更选择公开包及其依赖方，先构建所需产物，再顺序执行相应检查。本地检查包含暂存、未暂存和未跟踪文件。

默认基线优先使用 `origin/main`，其次使用本地 `main`。Fork 的默认分支可能落后于上游，提交前获取上游并显式指定基线。

```sh
git fetch upstream main
pnpm check:pr --base upstream/main --dry-run
pnpm check:pr --base upstream/main
```

`--base <git-ref>` 指定比较基线。`--head <git-ref>` 可指定要检查的提交，适合检查确定的提交范围。找不到可用基线或无法确定影响范围时，命令会明确报告并回退到全部公开模块检查。执行报告保存在根目录 `.tmp/contribution-checks/`。

检查计划按影响范围选择类型检查、模块测试、SDK 独立消费验证，以及 CLI 原生冒烟验证。原生冒烟覆盖 Standard 与 Pro 默认工程的创建、PNG 预览和导出、标题编辑、确定性定位及打包重开。纯文档和 Issue、PR 模板修改只运行轻量检查。

补充运行与你的改动直接相关的验证。不要把计划通过当作所有用户链路都已验证。

- 修复 bug 时，添加能重现该行为的定向回归测试。
- 修改预览、编辑、导出或工程格式时，实际操作受影响的链路，并按需验证保存、打包和重开。涉及工程迁移时，对比实际画面。
- 修改 SDK 契约时，同步核对编辑内核、Studio、文档和受影响的调用方。
- 纯文档修改可以跳过产品构建与行为测试，但需检查链接和命令。YAML 模板还需检查语法。

无需为每个 PR 默认运行全仓 `pnpm check` 或所有端到端测试。影响广泛、修改全局构建或测试配置、无法合理界定范围时，再扩大验证范围。能界定影响的跨模块改动仍采用定向检查。

### 验证协议变更

修改导出生命周期、导出与编辑并发、预览调度、构建激活或保存恢复协议前，阅读 [TLA+ 模型说明](specs/tla/README.md)。修改前后运行对应模型。常见组合如下，其他协议按模型说明中的源码映射选择。

| 改动 | 定向命令 |
| --- | --- |
| 导出状态、取消与后台导出并发 | `pnpm check:tla ExportLifecycle ExportAdmission BackgroundExport BuildActivation` |
| Standard 预览定位、调度与失败恢复 | `pnpm check:tla PreviewAdmission PreviewScheduler PreviewRecovery` |
| 源码激活、构建与素材回收 | `pnpm check:tla BuildActivation BackgroundExport` |
| 编辑请求、修订号与响应接受 | `pnpm check:tla EditProtocol BackgroundExport` |
| 保存、Checkpoint 与重开恢复 | `pnpm check:tla RecoveryJournal BackgroundExport` |

协议语义改变时，同步更新模型、假设和源码映射，并用代码回归测试连接真实反例与实现。`check:pr` 不代替 TLA+ 检查；相关模型由独立工作流检查。普通样式或文案修改可跳过模型检查。

### 手动打开本地构建

需要在 Studio 中验收时，先构建，再用开发版 CLI 创建独立的 Standard 工程。下列命令适用于 macOS 和 Linux，不需要私有模板或示例。

```sh
pnpm build
products/cli/target/debug/MotionHarness new .tmp/contributor-demo
products/cli/target/debug/MotionHarness open .tmp/contributor-demo
```

Windows 使用 `products/cli/target/debug/MotionHarness.exe`。如果设置了 `CARGO_TARGET_DIR`，将可执行文件路径改为该目录下的 `debug/MotionHarness`，Windows 文件名带 `.exe`。Pro 工程的创建和本地 SDK 用法见[源码开发示例](README.md#linux-源码开发)。

临时工程、脚本、日志、截图和验收记录统一放在仓库根目录 `.tmp/`，不要提交。先完成构建，再运行依赖构建产物的验证，避免并行任务清理同一份产物。

## 提交 Pull Request

保持一个 PR 对应一个可独立评审的问题。分支名使用 `fix/short-description`、`feat/short-description` 或 `docs/short-description` 等格式。推送分支到你的 Fork，再向 `MotionHarness/motionharness` 的 `main` 发起 PR。

使用 PR 模板说明问题、修改后的行为、相关 Issue 和验证结果。列出实际运行的命令与覆盖范围，并写明相关但未运行的检查及原因，包括环境受阻的检查。定向检查通过不能表述为全仓测试通过。

贡献沿用目标模块的现有许可。SDK 自有代码采用 [MIT](products/sdk/LICENSE)，CLI、Studio 与公开本地模块的自有代码采用 GPL-3.0-only，完整范围见根目录 [LICENSE](LICENSE)。保留适用的 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES.md` 及字体、素材、改编组件的来源和许可通知。新增第三方内容时，核对许可并补充对应通知。大文件使用 Git LFS，并在 `.gitattributes` 中保留跟踪规则。

实现约定见 [AGENTS.md](AGENTS.md)，模块职责见[架构说明](docs/ARCHITECTURE.md)，时间、坐标和创作接口约定见[创作语义](docs/architecture/authoring-semantics.md)。
