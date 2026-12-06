# Security Policy / 安全策略

English | [中文](#中文)

## Supported Versions

Security fixes are released on the latest minor version line on `main` and published as `latest` on npm.

| Version | Supported |
| --- | --- |
| Latest `0.x` release (`main` / npm `latest`) | Yes |
| Older `0.x` releases | No (please upgrade to the latest release) |

## Reporting a Vulnerability

If a bug could expose data, bypass isolation or permission checks, execute unintended code, or compromise another person's project, **please report it privately**. Do **not** post exploit steps, proofs of concept, credentials, or sensitive project files in public GitHub issues, pull requests, or discussions.

1. Open the [MotionHarness Security tab](https://github.com/MotionHarness/motionharness/security) and select **Report a vulnerability** (GitHub Private Vulnerability Reporting).
2. Include enough detail for maintainers to reproduce and assess impact:
   - Affected package/component, version, and operating system.
   - Impact scope and preconditions.
   - Minimal reproduction steps and any verification already performed.
   - Redacted logs or sanitized sample files when helpful.
3. If **Report a vulnerability** is not yet visible on the repository, open a minimal [contact request issue](https://github.com/MotionHarness/motionharness/issues/new) stating **only** that you need a private security reporting channel—do **not** include vulnerability details in the issue. Maintainers will provide a private channel before you share technical details.

## Response & Disclosure Timeline

- **Acknowledgement**: within 3 business days.
- **Initial triage & status update**: within 7 business days.
- **Coordinated disclosure**: we work with reporters to verify a fix and publish a release and advisory before public disclosure.

## Scope

This policy covers the packages and binaries maintained in this repository (CLI, Studio, SDK, shared edit kernel, DaVinci Resolve bridge, and release packaging). Issues specific to third-party or self-hosted deployments should be reported to the operator of that deployment.

For ordinary bugs and feature requests, please use the repository's issue forms. Before submitting code changes, read [CONTRIBUTING.md](CONTRIBUTING.md).

---

## 中文

### 受支持版本

安全修复仅合入 `main` 并在当前最新 `0.x` 次版本（npm `latest`）发布：

| 版本 | 是否支持安全更新 |
| --- | --- |
| 最新 `0.x` 发行版（`main` / npm `latest`） | 支持 |
| 更早的 `0.x` 发行版 | 不支持（请升级至最新版本） |

### 私下报告安全问题

如果问题可能泄露数据、绕过隔离或权限校验、执行非预期代码，或影响其他人的工程，**请私下报告**。请**不要**将漏洞利用步骤、PoC、凭据或含敏感内容的工程公开到 Issue、PR 或讨论区。

1. 打开 [MotionHarness 的 Security 页面](https://github.com/MotionHarness/motionharness/security)，点击 **Report a vulnerability** 创建私密漏洞报告。
2. 报告中请尽量包含：
   - 受影响的包/组件、版本号与操作系统。
   - 影响范围和复现前提条件。
   - 最小复现步骤与已做的验证。
   - 可分享的脱敏日志或最小示例材料。
3. 如果仓库尚未展示 **Report a vulnerability** 入口，请创建一个最小化的[联系请求](https://github.com/MotionHarness/motionharness/issues/new)，**仅说明需要私下报告安全问题，不要填写任何漏洞技术细节**；待维护者提供私密渠道后再补充详情。

### 响应与披露约定

- **确认收到**：3 个工作日内。
- **初步评估与进展回复**：7 个工作日内。
- **协调披露**：在完成修复验证并发布更新与安全通告后，再进行公开披露。

### 适用范围

本策略适用于本仓库维护的公开组件与构建产物（CLI、Studio、SDK、共享编辑内核、DaVinci Resolve 桥接与发行打包脚本）。第三方或自建部署环境的运维配置问题请联系对应部署方。

普通功能缺陷和改进建议使用仓库的 Issue 表单；提交修复代码前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
