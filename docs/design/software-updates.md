# 本地 MotionHarness 软件更新

Standard 和 Pro 的 Studio 都在工程下拉菜单右侧放置独立的“软件更新”按钮；正式新版可用时使用强调色显示“发现新版本”。版本号仍保留在菜单内。首次打开不弹更新对话框，后台检查失败不打断编辑。安装失败及恢复结果在返回 Studio 后显示一次。

## 用户行为

- 默认自动检查、后台下载并验证，每次检查间隔 12 小时；手动“检查更新”绕过检查间隔。版本变更链接使用仓库的 tag 对比，适配当前只发布 tag、没有 GitHub Release 页面的发版方式。
- “更新并重新打开”先准备全部 Studio 页面，完成已提交的写入，拒绝未确认草稿、保存失败和未完成手势。展开已保存的标记查看不会阻止更新。有导出、构建、恢复或其他运行操作时暂缓。
- 全部页面接续到独立的更新进度页后，宿主在同一会话锁内确认所有工程可关闭，禁止新会话跨越停止边界，再退出。
- 新版启动后，每个页面返回各自工程并恢复播放位置和画布视图。Standard 保留监听静音状态，Pro 还恢复选择与时间线视图；SDK 依赖与锁文件沿用工程原版本。
- “所有工程会话结束后自动安装”默认关闭。启用时同时启用检查和下载；关闭检查或下载会同时关闭自动安装。自动安装要求会话列表与运行任务均为空。
- CI 不进行后台检查或无人值守安装；显式检查和用户操作仍可执行。
- 成功和失败的检查尝试都持久缓存，重启宿主不会造成频繁重试。已经安装失败、回退或暂缓的版本不会再次无人值守安装；手动检查并成功准备可解除该限制，后续的新版本也可继续自动更新。

## 安装和恢复

`products/cli/src/host/software_updates.rs` 管理用户设置、检查间隔、状态和宿主接续；安装工作由嵌入原生 CLI 的 `release/software-update.mjs` 独立进程执行。Studio 仅通过本地宿主请求操作。内嵌 Studio 没有 npm 或本地文件系统依赖，产品通过 `hostActions` 提供按钮。

沿用 npm 的 registry、用户与全局配置；全部 npm 调用使用全局模式，忽略工程 `.npmrc`。只有当前入口确实属于该 npm 全局 root/prefix 时支持安装，链接安装、工程依赖、npx、pnpm/yarn 与独立二进制使用原安装方式。检查 `latest`，比较语义版本，不降级，不自动进入预发布通道。

后台将完整的入口包和当前平台包安装到独立前缀，禁用安装脚本并严格检查 Node 版本要求。npm 校验 registry 完整性；MotionHarness 核对包版本、原生程序版本、已安装达芬奇组件的候选兼容报告，并记录准备目录的内容摘要。激活前重新核对摘要和安装身份。

独立更新进程与 `mh update` 共用安装锁。新入口目录先复制到原安装所在文件系统，再保留旧目录并替换入口，npm 生成的稳定启动脚本继续指向 `bin/mh`。新版必须通过版本、运行资源和实际工程打开检查，之后才报告成功。准备文件变化、安装失败或启动检查失败会恢复原目录，并重新打开已保存工程。上一版目录保留一份；更早的受管理备份在成功后清理。

Windows 等待旧宿主退出和 exe 释放后移动安装目录，独立进程显式请求脱离父 Job。若运行环境禁止脱离 Job，启动阶段失败并保留原安装，提示在终端使用 `mh update`。Windows 已安装达芬奇组件时沿用现有的不自动升级限制。实现依据 [Microsoft 进程创建标志](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags)。

普通错误和可处理的取消由更新器恢复。目录替换不是跨平台原子事务；强制杀死更新进程或断电可能需要通过原安装方式重装。恢复日志与旧目录留在本地，不将此情况报告为更新成功。更新器不改作者源码、作品数据、素材、SDK 依赖或锁文件。

## 生命周期和本地数据

自动检查、后台下载和自动安装三个开关属于用户，保存在用户设置目录的 `software-update.json`，换安装方式或 Node 版本后保留；更新源、下载候选和更新结果按安装身份保存。它们都不进入 `.vmg`、Checkpoint、作品文档或撤销历史。失败结果只提示一次：Studio 显示后调用 `POST software-update/acknowledge` 记录，其他浏览器不再重复弹出。正式版默认使用 macOS 的 `~/Library/Application Support/mh/updates` 或 Windows 的 `%LOCALAPPDATA%\mh\updates`，以入口包路径摘要区分安装；可用绝对路径 `MH_SOFTWARE_UPDATE_DIR` 覆盖。源码开发默认使用仓库 `.tmp/software-updates`。日志、候选安装和开发验收资料均留在 `.tmp/`，不提交。

`GET software-update/status` 获取状态，`POST software-update/check` 显式检查，`POST software-update/preferences` 保存布尔偏好，`POST software-update/start` 排入独立的接续操作。开始请求断开不会取消已经准备的页面。`project-transition` 的 `prepare/resume` 是宿主视图生命周期操作，不经过编辑内核，不生成作品修改。

进度页只监听浏览器可用的本地回环地址，使用随机能力路径，核对 Host 和 Origin，不泄露宿主令牌、工程路径或 npm 配置。收到所有预期页面后才停止宿主；接续超时会恢复原页面。正常返回全部页面后释放进度服务器，后台页面最多保留五分钟接续机会。

更新暂缓或取消后，宿主保留页面恢复通知直到收到确认。挂起页面恢复心跳或重新挂接时仍会收到有效的解锁命令，不因旧命令过期、工程版本变化或导出状态而遗留更新锁。

## 定向检查

- `node --test products/cli/release/software-update.test.mjs`：本地模拟 registry 配合真实 npm，覆盖完整准备、平台缺失、组件不兼容、摘要变化、安装和启动失败恢复、多个进度页及无人值守安装。真实 npm/可执行夹具支持 macOS arm64、macOS x64 和 Linux x64；纯版本比较无平台限制。
- `pnpm --filter @motionharness/cli exec vitest run tests/software-update.test.tsx`：醒目入口、显式开始、偏好、其他安装来源、静默失败与本地接续地址约束。
- `cargo test --locked --manifest-path products/cli/Cargo.toml software_update` 与过滤 `updates_require_every`：偏好约束、全部工程关闭的原子认领、保存失败和挂起页面保护。
- 设置 `MH_UPDATE_CANDIDATE_BINARY` 为较新版本的本地原生候选后，运行 `node --test products/cli/tests/native-software-update.test.mjs`：隔离 npm 前缀安装，Standard 和 Pro 页面一起更新，验证更新入口、Standard 草稿和导出的暂缓行为、播放位置、SDK/锁文件、编辑、预览、短 MP4 和 `.vmg` 打包重开。未提供候选时跳过此项。

这些检查不代表全仓测试、Windows 实机验收或正式 npm 发布包的干净机器安装验证。
