# 准备公开源码候选

在 Git 工作区根目录运行：

```sh
pnpm prepare:public --out .tmp/public-candidate
```

输出目录必须尚不存在。输入取自 Git 跟踪路径的当前工作树内容，包含未提交修改和删除。新增源码先加入 Git 索引，或显式使用 `--include-untracked`。该选项只纳入公开规则允许的未跟踪文件；未知路径仍会报错。命令不提交、不推送、不初始化候选的 Git 历史，也不发布 npm 包。

`scripts/public-repository-policy.json` 是公开范围、许可分配和发布仓库身份的权威规则，`scripts/public-repository-policy.mjs` 负责展开与投影。候选包含 SDK、CLI、Studio、必要本地包、测试和 TLA+ 模型。后端、官网、遥测接收服务、内部看板、部署运维资料、专利、templates、examples 和 vendor 归档不进入候选。依赖私有示例的专属测试由规则明确排除；内库仍运行这些测试。

导出器拒绝符号链接、链接父目录、子模块和归档文件，包括改名后的 ZIP、gzip 和 tar。候选只接收普通源码文件，不生成归档。`.git`、依赖安装目录和构建缓存不属于源码候选。需要压缩交付时，从审计通过的候选单独打包，并检查归档文件清单；不要对内库执行整树打包。

候选内容与 Git 提交时保存的内容一致，不受检出转换影响。Windows 上 `core.autocrlf` 产生的 CRLF 会按 Git 的文本规则还原为 LF；二进制、`-text` 和索引中已是 CRLF 的文件保持原样。`core.filemode=false` 时，已跟踪文件的可执行位取自 Git 索引。Windows 文件系统不保存该位，因此在 Windows 上建立候选仓库时，先设置 `core.autocrlf=false`，再对报告中 `executable` 为 true 的文件执行 `git update-index --chmod=+x`。

候选的根 `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`turbo.json` 和 `.gitattributes` 由导出器投影。投影明确移除私有命令、成员和测试任务，`.gitattributes` 只保留通用规则和公开路径规则，不回写内库配置。锁文件先保留公开 importer，再由候选内的 pnpm 正常整理，并检查 frozen lockfile。工具缓存和带文件哈希的报告保存在候选旁边的 `.tmp/` 中。

贡献指南、安全报告说明、Issue 表单、PR 模板和贡献检查工作流随候选保留。`pnpm check:pr` 从公开范围规则及实际包依赖选择检查，不依赖被排除的官网、后端或动效模板。候选可以在新 Git 仓库中使用同一个入口；无法取得比较历史时会明确扩大到全部公开模块。

准备后核对候选：

```sh
node scripts/audit-public-repository.mjs .tmp/public-candidate
cd .tmp/public-candidate
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm typecheck
pnpm test
```

准备命令只检查源码边界、依赖闭包、许可、元数据和锁文件，不表示原生构建或浏览器验收通过。独立构建、SDK tarball 消费、Standard 与 Pro 的新建、打开、预览、导出和工程包重开仍需验证。源码审计应在安装与构建前执行，因为安装和构建会加入不属于源码的文件。

内库的官网和后端命令保留在原工作区。`pnpm test:community` 运行社群运维测试，包含后端 Caddy 配置检查；设置 `CADDY_BINARY` 时执行实际 Caddy 集成测试。公开 Studio 的配置消费测试随 Studio 保留。遥测客户端和后端解码器分别消费公开的契约测试数据；后端实现不随客户端测试交付。

公开仓库为 [MotionHarness/motionharness](https://github.com/MotionHarness/motionharness)。首次导入使用审计后的源码快照，不复制内库 `.git`。后续公开克隆可以运行同一个准备命令。输出报告只用于本地复核，不提交到仓库。
