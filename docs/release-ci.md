# npm 与 GitHub Release 发布 CI

`.github/workflows/release.yml` 分两步运行，并配合 `.github/workflows/release-cache.yml`（构建缓存预热）与 `.github/workflows/media-cache.yml`（独立版本化媒体包构建与发布）将发版周期从约 40 分钟压缩至分钟级。维护者先在 `release/<version>` 分支手动启动候选构建；五个平台的正式配置构建、自检和打包审计全部通过后，才能为同一提交创建正式 tag。tag 推送并行启动 npm 发布和 GitHub Release 发布，直接复用已通过验收的压缩包和预组装的 GitHub Release 资产包。

```mermaid
flowchart TD
    A["本地工作区<br/>同步全部版本并提交"] --> B["推送 release/X.Y.Z 分支<br/>手动运行候选构建"]
    B --> PF["preflight (ubuntu-24.04-arm)<br/>校验版本并一次编译共享 JS + WASM 产物"]
    PF --> TC["typecheck (ubuntu-24.04-arm)<br/>并行运行 --only 类型检查"]
    PF --> M["build: macos-15 / darwin-arm64<br/>复用 mh-cli-core 缓存 + 达芬奇桥接"]
    PF --> IX["build-darwin-x64 (macos-15)<br/>Apple Silicon 交叉编译 darwin-x64"]
    IX --> VI["verify-darwin-x64 (macos-15-intel)<br/>原生 Intel 启动 Chrome 与 doctor 自检"]
    PF --> W["build: windows-2022 / win32-x64<br/>复用 mh-cli-core 缓存"]
    PF --> A64["build: ubuntu-24.04-arm / linux-arm64<br/>复用缓存 + 浏览器导出交付验收"]
    PF --> U["build: ubuntu-24.04 / linux-x64<br/>复用 mh-cli-core 缓存"]
    TC & M & VI & W & A64 & U --> G["audit-candidate<br/>并行审计 8 个 npm 包 + 媒体依赖 + 预打包并上传 github-release-bundle"]
    G --> P["promote 校验候选提交并推送正式 tag<br/>在注释中绑定候选运行与五平台产物"]
    P --> VC["verify-candidate<br/>校验 tag 注释、源码版本与候选运行"]
    VC --> PM["publish-darwin-arm64<br/>发布 SDK、Mac arm64、达芬奇桥接"]
    VC --> PI["publish-darwin-x64"]
    VC --> PW["publish-win32-x64"]
    VC --> PA["publish-linux-arm64"]
    VC --> PU["publish-linux-x64"]
    VC --> GH["github-release（与 npm 并行）<br/>校验并直接上传预打包的 github-release-bundle"]
    subgraph LINUX["入口任务：ubuntu-24.04 / Node.js 22.15.0 + npm 11.21.0"]
        V["下载全部产物<br/>核对平台包、媒体包依赖与校验和"] --> Q{"七个依赖包均可下载<br/>且 SHA-512 一致？"}
        Q -- 是 --> E["发布 CLI 入口包"]
        Q -- 否 --> R["跳过 CLI 入口发布"]
    end
    PM & PI & PW & PA & PU --> V
    T["GitHub Actions OIDC<br/>npm Trusted Publisher"] -. 短期凭证 .-> PM
    T -. 短期凭证 .-> E
    E --> OK["等待入口可下载<br/>核验全部 npm latest"]
    GH --> Done["核验 GitHub Release 与 npm 双渠道均已公开"]
    OK --> Done
    R --> FAIL["保留成功包<br/>报告失败包，续跑未完成包"]
```

## 核心提速架构

### 1. Rust 核心拆箱与跨版本缓存（`mh-cli-core` + `release-cache.yml`）

- `products/cli/Cargo.toml` 为 workspace，将全部 CLI 业务逻辑、运行时与测试移入固定版本（`0.1.0`）、无 `build.rs` 的库 crate `mh-cli-core`（`products/cli/core/`）；顶层 `mh-cli`（`products/cli/src/main.rs`）仅保留 45 行薄入口，负责嵌入资源包并注入发布元数据。
- Release profile 采用 `codegen-units = 16`、`lto = false`、`strip = true`；结合内容哈希归一化 mtime（`products/cli/release/rust-env.mjs`），版本号或 JS 改动不再触发 `mh-cli-core` 及 289 个依赖重编译，仅需数秒链接薄入口。
- `.github/workflows/release-cache.yml` 在 `main` 上 Rust/锁文件/样式/工作流变更时自动预热全部 5 个目标平台的 `mh-cli-core` Cargo 缓存（含在 `macos-15` 交叉预热的 `darwin-x64`），以及 pnpm store、Turbo、WASM 和 Linux Arm64 Playwright 缓存，使新建 `release/<version>` 分支首次运行即可命中缓存。

### 2. 媒体工具解耦（`@motionharness/media-<platform>` 与 `media-v<version>`）

- macOS 与 Windows 的 GPL FFmpeg/ffprobe 及 9 份上游源码包（约 95 MB）不再每次重复打进 160–173 MB 的 CLI 原生二进制，而是按 `products/cli/release/media/sources.json` 中的 `packageVersion` 独立版本化发布：
  - npm 安装路径：`@motionharness/cli` 通过 `optionalDependencies` 声明 `@motionharness/media-darwin-arm64`、`@motionharness/media-darwin-x64`、`@motionharness/media-win32-x64`，由 `bin/mh` 自动解析并注入 `MH_MEDIA_ROOT`。
  - 独立二进制路径（GitHub Release）：运行时按 `MH_FFMPEG`/`MH_FFPROBE` → `MH_MEDIA_ROOT` → 内嵌 `media/` → 同级目录 `media/` → 本地缓存 `<cache>/media/<version>-<platform>` 顺序查找；缺失时按需从 `media-v<version>` GitHub Release 下载并验证 `SHA256SUMS.txt` 与二进制摘要。
  - 若离线或特殊构建仍需单文件内嵌媒体，可通过 `build.mjs --bundle-media`（或 `MH_BUNDLE_MEDIA=1`）显式启用。
- `.github/workflows/media-cache.yml` 并行下载和编译上游媒体依赖；当手动触发并勾选 `publish=true` 时，自动通过 `products/cli/release/media/pack.mjs` 打包并调用 `ci-release.mjs publish-media` 发布 3 个 npm 媒体包与 `media-v<version>` GitHub Release。

### 3. 运行时 JS 负载瘦身与并发打包

- `products/cli/release/dependencies.mjs` 排除 Vite 的未用可选 peer（`esbuild`、`jiti`、`@types/node`），并发复制依赖图，裁切第三方包中的 `.map`、多余语言包/源码/未用构建，并通过 `pruneLucideReact` 扫描已打包的一方代码静态导入，仅保留实际使用的 `lucide-react` 图标模块。
- `products/cli/release/build.mjs` 将 `cargo build -p mh-cli-core` 与 JS 依赖拷贝、裁切、并行审计（`auditRelease`）和异步打包（`writeTar`）流水线并行执行；`npm-pack.mjs` 使用异步压缩与内存复检替代慢速 `npm pack` 与落盘解压。
- `products/cli/core/src/runtime_resources.rs` 在解压流式计算单文件 SHA-256 并使用多线程并行校验缓存，显著降低 CLI 冷/热启动耗时。

### 4. 单次 JS/WASM 编译与 Apple Silicon 交叉编译 `darwin-x64`

- `preflight` 在 `ubuntu-24.04-arm` 上校验版本后仅编译一次平台无关的 JS 与 WASM 产物，上传为 `workspace-dist` 供 `typecheck` 与五平台构建复用；`typecheck` 使用 `turbo run ... --only` 与原生构建并行执行。
- `build-darwin-x64` 在 `macos-15`（Apple Silicon）上通过 `pnpm install --os darwin --cpu x64` 与 Rust `x86_64-apple-darwin` 目标快速交叉编译并打包；随后由轻量级的 `verify-darwin-x64` 任务在 `macos-15-intel` 上直接下载成品二进制，完成真实 Intel macOS 的 `--version`、`--help` 与 Chrome `doctor` 启动验收。

### 5. `github-release` 复用候选预构建包并与 npm 并行

- `audit-candidate` 并行审计 8 个 npm 包、校验 npm 上的 `@motionharness/media-*` 版本，并提前并行组装、复检、上传 `github-release-bundle`。
- tag 触发后，`verify-candidate` 直接完成版本/锁文件/tag 注释与候选运行核验；`github-release` 不再等待 npm 恶意软件扫描，与 5 个 `publish-*` 任务并行启动，下载并逐文件校验 `github-release-bundle` 后直接创建/补传 GitHub Release。
- `publish`（`@motionharness/cli` 入口发布）仍严格保留原子可用性门禁：确认全部 7 个前置包可从 npm 下载且 SHA-512 一致、且 3 个 `@motionharness/media-*` 均存在于 npm 后，再发布入口包。

## 构建与校验细节

各平台通过 `.github/actions/prepare-native-build` 准备锁定的 pnpm `10.33.0` 与 Rust `1.99.0` 工具链，并优先离线执行 `cargo fetch --locked --offline`。Linux Arm64 仍使用锁定版本的 Playwright Chromium 与精确路径 AppArmor 配置（参见 [Chromium 的 AppArmor 说明](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)）运行 `native-studio-export-delivery.test.mjs`，并缓存 Chromium 二进制避免重复下载。Apple Silicon 构建任务同时拉取锁定提交 `a35599143c1b9b3b3e0c66eceaec7a3fd1b5c3e8` 的 OpenFX 1.4 头文件构建通用达芬奇桥接包。

资源审计仍在全部文件中拒绝实际工作区路径，在一方资源中额外拒绝用户目录路径，并拒绝浏览器 Renderer / AAC WASM。本地媒体验收可运行 `node products/cli/tests/verify-bundled-media.mjs <候选包可执行文件> <验收目录>`。

## OIDC 发布授权

主发布包（`@motionharness/sdk`、`@motionharness/cli`、五个平台包、`@motionharness/bridge-davinci`）配置 npm **Trusted Publisher → GitHub Actions**：Organization `MotionHarness`，Repository `motionharness`，Workflow filename `release.yml`，启用 **Allow npm publish**。

三个独立媒体包（`@motionharness/media-darwin-arm64`、`@motionharness/media-darwin-x64`、`@motionharness/media-win32-x64`）配置 Trusted Publisher 时，Workflow filename 填 `media-cache.yml`。

权限隔离保持不变：顶层仅 `contents: read`；构建、缓存预热与审计任务不具备 `id-token: write` 或 `contents: write`；仅 `publish-*` 与 `publish` 具备 `id-token: write`；仅 `github-release` 具备 `contents: write`；`media-cache.yml` 中仅 `publish-media` 具备 `contents: write` 与 `id-token: write`。全部发布任务使用锁定版本 npm `11.21.0` 与 Node.js `22.15.0`，公开仓库自动启用 `--provenance`，私有仓库自动切换 `--provenance=false`，无 `NPM_TOKEN` Secret。

发行构建从 GitHub 仓库 Variables 读取 `MH_API_BASE_URL`、`MH_HUB_SITE_URL`、`MH_TELEMETRY_ENDPOINT` 和 `MH_COMMUNITY_CONFIG_URL`。

## 新包首次初始化

Trusted Publisher 只能配置在已存在的 npm 包上。首次启用独立媒体包前，维护者需临时交互登录 npm，使用 `npm stage publish` 为以下三个媒体包初始化占位条目并配置信任（与此前初始化 `@motionharness/cli-linux-arm64` 相同，详见 [npm staged publishing](https://github.blog/changelog/2026-10-02-npm-staged-publishing-now-supports-creating-new-packages/) 与 [npm trust 文档](https://docs.npmjs.com/cli/v11/commands/npm-trust/)）：

```text
npm trust github @motionharness/media-darwin-arm64 --repository MotionHarness/motionharness --file media-cache.yml --allow-publish --yes
npm trust github @motionharness/media-darwin-x64 --repository MotionHarness/motionharness --file media-cache.yml --allow-publish --yes
npm trust github @motionharness/media-win32-x64 --repository MotionHarness/motionharness --file media-cache.yml --allow-publish --yes
```

配置完成后在 **48 小时内**手动运行一次带 `publish=true` 的 `Prepare release media` 工作流：

```sh
gh workflow run media-cache.yml --ref main -f publish=true
```

等待三个 `@motionharness/media-*` 包与 `media-v1.0.0` GitHub Release 发布成功后，日常 CLI 发版即可直接引用，媒体源码未变动时无需再发布媒体包。临时登录配置仅放项目 `.tmp/`，完成后立即登出清理。

## 发布与续跑

从准备发布的 `main` 提交建 `release/<version>` 分支，同步版本并启动候选构建（以 `0.2.5` 为例）：

```sh
git switch -c release/0.2.5
node products/cli/release/maintainer-release.mjs prepare 0.2.5
git push -u origin release/0.2.5
gh workflow run release.yml --ref release/0.2.5
```

候选运行成功后，检出该提交并执行 `promote` 与 `wait`（将 `123456789` 换为候选运行 ID）：

```sh
node products/cli/release/maintainer-release.mjs promote v0.2.5 123456789
node products/cli/release/maintainer-release.mjs wait v0.2.5
```

`github-release` 发布的 7 个资产保持不变：

- 四个 Unix 免 npm 独立压缩包：`motionharness-<version>-{darwin-arm64,darwin-x64,linux-x64,linux-arm64}.tar.gz`
- Windows 免 npm 独立压缩包：`motionharness-<version>-win32-x64.zip`
- macOS 通用可选达芬奇桥接包：`motionharness-bridge-davinci-<version>.tgz`
- 上述 6 个归档的校验文件：`SHA256SUMS.txt`

正式发布遇到网络、npm 扫描或 GitHub Release 错误时，可在原 tag 的 Actions run 中选择 **Re-run failed jobs**，复用绑定的产物续跑；已成功发布的包与已上传且摘要一致的 GitHub Release 资产会自动跳过。npm 发布扫描说明参见 [npm 官方说明](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/)。

## 本地定向验证

```sh
mkdir -p .tmp/release-ci/npm-cli
npm install --prefix .tmp/release-ci/npm-cli --no-save --no-package-lock --ignore-scripts --cache .tmp/release-ci/npm-cli-cache npm@11.21.0
export MH_RELEASE_NPM_CLI="$(pwd)/.tmp/release-ci/npm-cli/node_modules/npm/bin/npm-cli.js"
node --test products/cli/release/build-options.test.mjs products/cli/release/media.test.mjs products/cli/release/release.test.mjs products/cli/release/npm.test.mjs products/cli/release/ci-release.test.mjs products/cli/release/maintainer-release.test.mjs
node products/cli/release/ci-release.mjs check v<version>
```

验收记录保存在本地 `.tmp/`，不提交到 Git 仓库。
