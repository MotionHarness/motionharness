---
name: mh-release
description: 发布 MotionHarness（motionharness）的 SDK、原生 CLI（Apple Silicon、Intel Mac、Windows x64、Ubuntu x64 / Arm64）和可选达芬奇桥接组件：脚本同步并校验本地版本及锁文件，提交并推送正式版本 tag，由 GitHub Actions 发布 npm 包，脚本等待并汇总结果。用于 MotionHarness 发版、版本准备、版本标签、发布状态及失败续跑；不用于其他项目或后端部署。
---

# MotionHarness 发版

流程：**脚本准备版本 → 提交并推 tag → 脚本等待发布结果**。

在当前 MotionHarness checkout 执行。常规发布直接使用下列命令；详细文档与流水线源码仅在排障或修改发布机制时按需读取。

用户要求发布版本，即授权必要的版本修改、检查、提交及推送；仅准备版本、查看状态或修改 skill 不触发发布。目标版本从会话获取，无法确定时询问，不固定历史版本号。

## 本地准备

```text
node products/cli/release/maintainer-release.mjs prepare <version>
git status --short
git diff
```

`prepare` 同步 SDK、CLI、达芬奇桥接组件的 package.json、CLI Cargo.toml 和桥接运行时版本；调用 `pnpm install --lockfile-only --ignore-scripts --no-frozen-lockfile`、`cargo update --workspace` 更新相应锁文件，再校验全部版本与 Git 差异。只接受正式版本 `MAJOR.MINOR.PATCH`。检查脚本输出的发版文件与相关改动，保留无关用户修改；版本准备失败先处理错误，不继续推 tag。

## 提交并推送

新增 npm 包首次发布时，先按 `docs/release-ci.md` 完成包初始化和 Trusted Publisher 配置；正式版本仍由同一流水线发布，不使用本地长期凭证替代 OIDC。

提交本次发版文件，确保 tag 指向已包含版本与发布代码的提交。使用实际 remote 和分支：

```text
git tag -a v<version> -m "Release <version>"
git push --atomic <remote> <branch> refs/tags/v<version>
```

已有 tag 仅在指向同一提交时复用，不移动 tag 或强推；远端分歧先处理。推正式版本 tag 自动触发 Apple Silicon、Intel Mac、Windows x64 和 Ubuntu x64 / Arm64 构建。同一个 Linux runner 先通过 OIDC 并行发布 SDK、各平台 CLI 和达芬奇桥接包；它们都能从 npm 下载且校验一致后，才发布 CLI 入口。等当前流水线结束后再推下一版本。

## 等待并汇报

```text
node products/cli/release/maintainer-release.mjs wait v<version>
```

启动一次脚本并等待退出，由脚本查询 GitHub 与 npm，Agent 不重复轮询。脚本匹配 tag 与提交，每 30 秒检查一次，默认最多等待 180 分钟；核对 CI 逐包结果、公开版本和 latest，并从 npm 安装使用的地址下载各压缩包，按 CI 的 SHA-512 校验实际内容；如果元数据已公开但文件仍返回 404，则继续等待，只输出状态变化与最终汇总。结果保存到 `.tmp/mh-release/v<version>/result.json`。读取私有仓库使用已有 GitHub CLI 登录或 `GH_TOKEN`（Actions 读取权限）；npm 发布认证由 CI 的 Trusted Publishing 负责。

CI 失败时按需查 `docs/release-ci.md`，在原 run 重跑失败任务并用 `wait v<version> --run-id <id>` 等待，复用原产物且不重复上传成功包。`--repo owner/repo` 可指定仓库，`--timeout-minutes <n>` 可调整等待上限。

根据脚本结果分别汇报 Git 推送、CI 构建和各包发布；只有 `status: complete` 才报告全部完成。超时或错误明确列出待完成项；未验证的安装、预览与导出链路一并注明。
