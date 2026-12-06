# npm 与 GitHub Release 发布 CI

`.github/workflows/release.yml` 仅由正式版本 tag（`vMAJOR.MINOR.PATCH`）触发，没有手动入口。SDK、CLI、可选达芬奇桥接组件的包版本、桥接运行时版本，以及 CLI 的 Cargo.toml/Cargo.lock 版本必须先在本地同步并提交。CLI 按自身版本安装对应桥接组件。CI 校验版本，不改写源码；桥接组件从 `0.0.22` 起加入同一发布流程。

```mermaid
flowchart TD
    A["本地工作区<br/>同步全部版本并提交"] --> B["推送 annotated tag：vX.Y.Z"]
    B --> C["ubuntu-24.04 / Node.js 22.15.0<br/>校验 tag 与源码版本<br/>查询 darwin-x64 媒体缓存"]
    B --> TC["ubuntu-24.04<br/>CLI 依赖类型检查"]
    TC --> M["macos-15 / arm64<br/>构建、审计"]
    C --> I["darwin-x64：缓存命中时 macos-15 交叉编译<br/>（x64 Node 经 Rosetta 运行审计）<br/>未命中时 macos-15-intel 原生构建"]
    TC --> W["windows-2022 / x64 + MSVC<br/>构建、审计"]
    TC --> A64["ubuntu-24.04-arm / arm64<br/>原生构建、审计、浏览器导出交付"]
    TC --> U["ubuntu-24.04 / x64<br/>构建、审计"]
    M --> PM["全部构建通过后，Ubuntu 发布任务：校验本平台产物<br/>发布 SDK、Mac arm64 平台包、达芬奇桥接包"]
    I --> PI["Ubuntu 发布任务：校验并发布 Mac Intel 平台包"]
    W --> PW["Ubuntu 发布任务：校验并发布 Windows 平台包"]
    A64 --> PA["Ubuntu 发布任务：校验并发布 Linux Arm64 平台包"]
    U --> PU["Ubuntu 发布任务：校验并发布 Linux x64 平台包"]
    subgraph LINUX["入口任务：ubuntu-24.04 / Node.js 22.15.0 + npm 11.21.0"]
        V["下载全部产物<br/>校验提交、版本、平台、实际包内容、校验和和 registry 状态"] --> Q{"七个依赖包均可下载<br/>且 SHA-512 一致？"}
        Q -- 是 --> E["发布 CLI 入口包"]
        Q -- 否 --> R["跳过 CLI 入口发布"]
    end
    TC --> I
    C --> M & W & A64 & U
    PM --> V
    PI --> V
    PW --> V
    PA --> V
    PU --> V
    M & I & W & A64 & U --> G["全部平台构建通过"]
    G --> PM & PI & PW & PA & PU
    T["GitHub Actions OIDC<br/>npm Trusted Publisher"] -. 短期凭证 .-> PM
    T -. 短期凭证 .-> E
    E --> GH["同一 tag 发布 GitHub Release"]
    E --> OK["等待入口可下载<br/>核验全部 npm latest"]
    GH --> Done["核验 GitHub Release 已公开<br/>记录两个渠道的发布结果"]
    OK --> Done
    R --> FAIL["保留成功包<br/>报告失败包，续跑未完成包"]
```

## 构建与校验

正式构建和候选包验证复用 `.github/actions/prepare-native-build`，准备锁定的 pnpm 和 Rust/WASM。macOS、Windows 构建还安装 CMake、Ninja、Meson 和原生 C/C++ 工具链（Windows 使用 MinGW-w64，Intel Mac 和 Windows 需要 NASM）。这些平台按 `products/cli/release/media/sources.json` 构建 FFmpeg／ffprobe，工具和对应源码、补丁及许可一起进入内嵌资源。Linux 包使用系统 FFmpeg／ffprobe，验收机通过 Ubuntu 软件仓库安装。各包的资源审计均拒绝浏览器 Renderer／AAC WASM。

`.github/workflows/media-cache.yml` 在 `main` 上媒体配方、构建工具准备动作或该工作流变动时运行，也可手动执行。它只为 Apple Silicon、Intel Mac 和 Windows 构建并审计 FFmpeg／ffprobe，写入供 tag 发布读取的共享缓存，不构建安装包，也不运行导出检查。安装包与导出链路的媒体验收在本地进行：构建候选包后运行 `node products/cli/tests/verify-bundled-media.mjs <候选包可执行文件> <验收目录>`。

Mac 两种架构和 Windows 按媒体配方摘要复用已审计的 FFmpeg／ffprobe。preflight 任务只查询 darwin-x64 缓存是否存在：存在时 darwin-x64 在 Apple Silicon（macos-15）上构建，Rust 以原生 arm64 编译器交叉编译 `x86_64-apple-darwin`，发布脚本和审计由 Rosetta 下的 x64 Node 执行，因此平台判断、媒体审计、`--version` 与 `doctor` 自检都针对实际的 x64 二进制；缓存缺失时退回 macos-15-intel 原生构建并重建媒体工具，避免在 arm64 主机上交叉构建 FFmpeg。缓存命中后仍校验配方、平台、二进制摘要与许可证，且跳过安装 CMake、Ninja、Meson、MSYS2 等仅用于重建媒体工具的软件。媒体缓存工作流在 main 写入共享缓存，tag 发布从默认分支读取；不能依赖上一个版本 tag 的缓存，因为 GitHub 不同 tag 相互隔离。缓存不代替发行审计，首次运行或配方变化时正常重建。JavaScript 构建统一走 Turbo，复用同一任务中类型检查阶段的构建结果，并排除仅测试所用的浏览器 Renderer。本次不引入没有默认分支来源的 Rust/Turbo 跨版本缓存。

各平台拉取 Git LFS 文件，按锁文件安装依赖，安装锁定的 Rust 工具链与 `wasm32-unknown-unknown`，预取 CLI 的 Rust 依赖。独立的 Ubuntu 任务在各平台构建之前，对 SDK、project-format、core、builder、ui、studio 执行类型检查；五个平台构建都等待它通过，类型错误会阻止全部包发布。所有平台构建均等待 preflight 和类型检查通过，构建脚本自身会再次校验 tag 与源码版本。各平台均复用 `build.mjs` 与 `packNpmRelease` 的正式构建、资源审计、原生二进制审计及 npm tarball 审计。入口包精确依赖五个平台的同一版本。正式发布任务不运行全仓测试；新 Linux Arm64 任务额外用刚构建的发行二进制验证 Standard / Pro 的浏览器导出交付。Arm64 runner 没有预装 Chrome，因此使用工作区锁定的 Playwright 工具安装 Chromium，并通过 MH_BROWSER_PATH 指定；浏览器和 Playwright 都不进入发行负载。

Apple Silicon 任务同时构建完整达芬奇桥接包，供两种 Mac 共用。OpenFX 1.4 头文件从官方仓库锁定提交 `a35599143c1b9b3b3e0c66eceaec7a3fd1b5c3e8` 获取，无需在 CI 安装 Resolve。包内包含 arm64/x86_64 的状态窗口、OFX 和权限程序，以及 OpenFX 许可；Linux 发布前再次核对三份 universal Mach-O、所有运行时脚本、组件与 CLI 版本、文件摘要及可执行权限。桥接包仍为可选安装，不并入主 CLI 负载。

CLI 发行配置使用 thin LTO（`codegen-units = 1`）：最终链接可并行，CLI crate 编译时间比 fat LTO 少约 40%，二进制约大 9%。构建任务限时 90 分钟；包含媒体源码编译的原生发行构建限时 75 分钟，其中 JavaScript 依赖构建与 Rust 编译各限时 30 分钟。首次构建会从锁定源码编译独立 FFmpeg／ffprobe，这部分时间也包含在发行构建上限内。CI 使用 runner 默认的工具安装目录、缓存和系统临时目录；发行产物与逐包发布日志集中写入工作区的 `.tmp/`，常规模块构建使用已有 dist/WASM 生成路径。各平台仅上传选定的 tarball、SHA-256 文件和构建报告，保留 30 天。

pnpm 固定为 10.33.0，通过 `npm install --global pnpm@10.33.0` 在远程 runner 中正常安装。Windows 的 JavaScript 构建脚本和 Rust 进程守卫都能解析标准启动脚本布局。资源审计在所有文件中拒绝实际项目路径，在项目自己的资源和包中额外拒绝用户目录路径；第三方原生依赖可保留自身公开构建目录，二进制内容不做改写。本地开发临时文件仍遵守项目 `.tmp/` 约定。

所有平台构建、审计通过后，独立的 Ubuntu 发布任务并行下载并发布各平台产物。构建使用同一个 fail-fast 矩阵，任一平台失败即取消其余构建，所有发布任务均跳过。类型检查与 preflight 先于构建完成。各发布任务和最终入口任务都读取实际 tarball，校验包清单、源码提交、版本、平台与二进制架构、SDK 导出、CLI 文件清单、SHA-256、SHA-512 integrity 及入口包的精确平台依赖。发布前查询每个包的指定版本与 `latest`，只有 HTTP 404 表示缺失；其他查询错误、已有版本内容冲突或会降低 `latest` 的版本都会阻止对应批次发布。已存在且 integrity 相同的包跳过。

Ubuntu Arm64 的 CI 为下载的 Chromium 精确路径加载 AppArmor 配置，允许它创建沙箱所需的用户命名空间；编译前先检查沙箱启动。该配置仅用于临时 runner，浏览器与发行包保持分离。配置依据 [Chromium 的 AppArmor 说明](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)。

## OIDC 发布授权

各包分别配置 npm **Trusted Publisher → GitHub Actions**：Organization or user 填 `MotionHarness`，Repository 填 `motionharness`，Workflow filename 填 `release.yml`，Environment name 留空，并启用 **Allow npm publish**。该身份与根 `package.json` 的 `repository.url` 一致。不需要额外的 `npm dist-tag` 权限，发布命令会为本次版本设置 `latest`。直接发布仍由 tag 自动触发；暂存后人工批准不是日常 CI 流程。详见 [npm 官方配置说明](https://docs.npmjs.com/trusted-publishers/)。

已有包从其他仓库迁移发布时，逐包把 Trusted Publisher 改为上述仓库，并在新仓库完成下一次正式发布后核对全部包；迁移期间不要从旧仓库推送正式 tag。

仅 Ubuntu 发布任务（五个平台发布任务与入口任务）具有 `id-token: write` 权限；执行依赖安装和编译的构建任务只有源码读取权限。该任务在 runner 中全局安装固定的 npm **11.21.0**，兼容 Node.js **22.15.0**，辅助脚本核对实际 npm 包的名称和版本。每个发布进程通过 GitHub OIDC 获取包专属短期凭证，各自使用独立缓存和日志；没有 `NPM_TOKEN` Secret。辅助脚本清理继承的长期 npm 凭证，并使用空的 npm 配置文件，日志对请求凭证、JWT 和 npm token 脱敏。

发行包的 `repository.url` 必须与授权仓库一致。SDK 和桥接组件的源码 manifest 声明仓库地址；CLI 平台包与入口包在第一次打包时就带上仓库元数据；CI 直接复用已审计 tarball，不再为补元数据解压、重压整个原生包。源码仓库公开时，发布使用 `--provenance` 附带来源证明。npm 不为私有仓库生成来源证明，仓库私有时发布命令改用 `--provenance=false`，仍通过 Trusted Publisher 的 OIDC 短期凭证发布。工作流从 `github.event.repository.visibility` 读取可见性，并写入 `MH_RELEASE_REPOSITORY_VISIBILITY`。仓库公开后，下一次发布自动附带来源证明。

发行构建从 GitHub 仓库 Variables 读取 `MH_API_BASE_URL`、`MH_HUB_SITE_URL`（可选，缺省时可由 `api.<domain>` 推导）、`MH_TELEMETRY_ENDPOINT` 和 `MH_COMMUNITY_CONFIG_URL`。第三方构建自行配置服务地址。未配置遥测地址时不上传统计。未配置社群地址时，Studio 顶栏不显示社群入群入口；仅在配置了 `MH_COMMUNITY_CONFIG_URL` 时显示并提供重试与对应站点兜底入口。未配置账户服务地址时，用户可通过 `--server` 或运行时 `MH_API_BASE_URL` 指定。

新的 Trusted Publisher 配置需在 **48 小时内完成首次成功发布**，之后绑定仓库身份且不再受首次验证时限影响。准备好构建流程后再保存配置，并立即执行首版验收。

## 新包首次初始化

Trusted Publisher 只能配置在已经存在的 npm 包上。首次发布新平台前，维护者需临时交互登录 npm，使用 `npm stage publish` 为 `@motionharness/cli-linux-arm64` 暂存一个初始化包，再为新包配置信任。

初始化包使用独立的 `0.0.0-ci-bootstrap.0` 版本与 `ci-bootstrap` tag，只包含用途说明，不批准为可安装发行版，也不占用本次正式版本。npm 创建 `0.0.0-stage` 条目后，即可配置 Trusted Publisher。实际 Linux 包由正式 tag 对应的流水线发布；已有包不重新初始化。此步骤使用 npm 的[暂存新包能力](https://github.blog/changelog/2026-10-02-npm-staged-publishing-now-supports-creating-new-packages/)。

新包的授权命令（需要维护者完成 npm 的浏览器身份验证）：

```text
npm trust github @motionharness/cli-linux-arm64 --repository MotionHarness/motionharness --file release.yml --allow-publish --yes
```

临时交互登录的 npm 配置和缓存只放在项目 `.tmp/`，完成初始化与授权配置后登出并清理；不要存为 Actions Secret。日常发布不需要本地 npm 登录，也不创建 bypass 2FA token。[npm trust 文档](https://docs.npmjs.com/cli/v11/commands/npm-trust/)

## 发布与续跑

本地同步全部版本，提交本次发版内容，再推送源码与 annotated tag。例如：

```powershell
git tag -a v<version> -m "Release <version>"
git push origin main refs/tags/v<version>
```

日常版本准备和发布等待使用 `products/cli/release/maintainer-release.mjs`，将占位符替换为实际版本：

```text
node products/cli/release/maintainer-release.mjs prepare <version>
# 提交发版改动，推送对应 annotated tag 后：
node products/cli/release/maintainer-release.mjs wait v<version>
```

`prepare` 更新 SDK、CLI、桥接组件的 package.json、CLI Cargo.toml 和桥接运行时版本，调用 pnpm 与 Cargo 更新锁文件，再校验版本及 Git 差异。`wait` 通过 GitHub REST API 匹配 tag 与提交，等待 Actions 和 npm 扫描，逐个核对公开 npm 版本、`latest` 和下载包的 SHA‑512。它还按同一 tag 核对 GitHub Release 已正式发布，并记录链接与发布时间。默认每 30 秒检查一次，最多等待 180 分钟，只打印状态变化和最终汇总。读取私有仓库使用已有 GitHub CLI 登录或具备 Actions 与 Contents 读取权限的 `GH_TOKEN`。npm 发布通过 CI OIDC 授权。核验结果保存在 `.tmp/mh-release/v<version>/result.json`，两个渠道都通过时退出 0。可用 `--run-id <id>` 等待指定的续跑，`--repo owner/repo` 指定仓库，`--timeout-minutes <n>` 调整超时。 [GitHub workflow runs API](https://docs.github.com/en/rest/actions/workflow-runs) · [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#get-a-release-by-tag-name)

npm 入口发布任务成功后，`github-release` 使用同一 tag 创建正式 GitHub Release，并由 GitHub 生成说明。如果仅 Release 创建任务失败，续跑该任务会复用已发布的 npm 包。若对应 Release 仍是草稿，先核对该 tag 的构建和 npm 发布结果，再发布草稿。

同一时刻仅运行一个版本的发布工作流，运行中的任务不会因新 tag 被取消。GitHub concurrency 只保留一个待运行任务，新 tag 可能替换尚未开始的待运行任务，因此应等当前版本完成后再推下一版本。

五个平台全部构建通过后才开始并行发布（Apple Silicon 发布任务还发布 SDK 和达芬奇桥接包）。构建失败时没有包进入 npm；发布阶段失败则保留已经成功的包，复用产物续跑失败任务。CLI 入口只在所有平台发布通过后运行。入口任务在全部平台任务成功后运行，自身不发布依赖包，最多等 45 分钟，从 npm 实际安装地址下载各压缩包并核对 SHA-512。未通过校验时不发布 CLI 入口，默认安装仍使用前一个版本。续跑时不重复上传已成功的包，但仍验证各依赖包可下载。平台任务的结果写入 `publication-<平台>` artifact，入口任务将八个包的汇总写入 Actions summary 与 `publication-results` artifact，失败时保留已发布的包。

npm 在新版本公开可用前执行自动扫描。`npm publish` 退出成功表示提交已接收，不保证版本立即可安装；维护者在 npm 版本页可看到 `Validating` 状态。通常等待约 5 分钟，包的内容、大小或高峰负载可能使等待超过 15 分钟。有时版本和 `latest` 已可见，但压缩包地址仍返回 404。入口最后发布也有自己的可用延迟；验收脚本会继续等待全部压缩包可下载且通过校验。等待一旦校验通过就立即结束，45 分钟是上限而非固定延时；最终发布任务上限为 120 分钟。扫描期间不要重复发布已提交的版本，续跑前应等待成功包完成扫描。[npm 官方说明](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/)

发布步骤失败时，在原 Actions run 中选择 **Re-run failed jobs**，复用保留的平台产物：完整校验后跳过 integrity 相同的成功包，仅重试未完成包。不要重建已发布包来绕过内容冲突；非确定性的原生构建可能产生不同 tarball。构建阶段失败且尚未发布时，可以重跑失败的构建任务。产物超过 30 天不可继续按原产物续跑；若需重建且原版本已有包，应先核对内容，冲突必须以新版本处理。

## 本地定向验证

```powershell
New-Item -ItemType Directory -Force .tmp/release-ci/npm-cli | Out-Null
npm install --prefix .tmp/release-ci/npm-cli --no-save --no-package-lock --ignore-scripts --cache .tmp/release-ci/npm-cli-cache npm@11.21.0
$env:MH_RELEASE_NPM_CLI = (Resolve-Path .tmp/release-ci/npm-cli/node_modules/npm/bin/npm-cli.js).Path
node --test products/cli/release/ci-release.test.mjs
node --test products/cli/release/maintainer-release.test.mjs
node products/cli/release/ci-release.mjs check v<version>
```

测试使用 `.tmp/release-ci/tests/` 内的发行包与本地模拟 GitHub OIDC/registry，覆盖版本与产物校验、并行 npm OIDC 发布、单包失败续跑、下载延迟与内容冲突阻止入口发布、`latest` 降级保护和长期凭证隔离。未指定 `MH_RELEASE_NPM_CLI` 时，仅跳过真实 OIDC 进程测试，其余检查仍运行。`maintainer-release.test.mjs` 以离线 pnpm 与 Cargo 更新模拟工程的锁文件，并用本地模拟的 GitHub API 和 registry 验证等待与汇总。验收记录保留在本地，不提交测试产物。真实 Actions 构建与 npm 发布结果应另外核对；本流程没有覆盖安装、Studio 预览或导出链路。
