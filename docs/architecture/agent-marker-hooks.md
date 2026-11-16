# 用户标记与外部 Agent 接入

首版接入范围为本地 Codex、Claude Code、Kimi Code。三者使用同一个原生 CLI
命令 `mh hook context --agent <agent>`，通过显式参数识别来源；配置位置和格式各自独立。MotionHarness 不启动外部对话；用户
发送下一条消息时，由 Agent 的 `UserPromptSubmit` 事件调用命令并接收其纯文本输出。
配置模板只用于手动查看和配置。

## 安装、用途提示与关闭

通用的 Agent 安装提示词只安装 CLI、检查环境并读取创作指南。需要自动同步时，可在 Studio
中接入，也可使用官网教程中单独提供的接入提示词，让 Agent 先说明用途，再为自身运行：

```sh
mh hook install --agent codex
# 或 --agent claude-code / --agent kimi-code
mh hook status
```

每次发送新消息时，当前工程中待处理的 AI 标记和图层删除请求会自动
进入 Agent 上下文；不会主动发起对话，可在 Studio 中关闭。普通
`npm install -g` 只安装 CLI，不运行配置脚本。

安装命令合并用户级 Hook 配置，保留其他设置与 Hook，重复执行不重复注册。
默认位置分别为 `~/.codex/hooks.json`、`~/.claude/settings.json`、
`~/.kimi-code/config.toml`；尊重 `CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`KIMI_CODE_HOME`。
JSON 配置保留其他字段，TOML 编辑保留注释与其他配置；格式错误时报告错误，不覆盖。
`mh hook config --agent <agent>` 仍可用于只读查看模板。
开发时用独立的 `CODEX_HOME` 和 `MH_SETTINGS_DIR` 验收临时构建，避免把临时程序写入日常接入配置。

Codex 在「设置 → Hooks」中将条目显示为 `MotionHarness · Marker sync`，归在用户配置下。
已有用户可在 Studio 里选择「重新配置」更新条目。新增或更新定义后，在 Codex 设置或
`/hooks` 中审阅并信任它。Claude Code 在可信工作区检查 `/hooks`，必要时重开会话；
Kimi Code 重开会话。首版不覆盖 WorkBuddy、OpenCode 或云端编排。
配置在能访问工程的执行环境执行，Agent 版本须支持命令 Hook。

Standard 和 Pro 从 Studio 左上角工程菜单打开「标记自动同步」。有至少一个已成功运行
且仍启用的 Hook 时，顶栏也显示一个小图标，点击打开同一面板。管理面板逐项显示
Codex、Claude Code、Kimi Code，可接入、更新配置、单独暂停或恢复，也可展开手动命令与配置文件位置。
写入配置仍须由用户在外部 Agent 完成必要的信任或会话重开。

- **未配置**：尚未接入这个 Agent。
- **需要重新接入**：已经接入，但本机 Hook 命令不可用。旧程序丢失时，工程菜单显示「重新接入标记同步」，面板可用当前安装重新接入。
- **已配置**：命令可用，当前 Hook 尚未在 MotionHarness 工程中成功运行。
- **已运行**：当前 Hook 已成功运行过。

面板打开、窗口重新获得焦点或手动刷新时会重新检查。等待首次运行时，可见的 Studio 会自动刷新。
状态依据用户级配置和本机可见的可执行文件。Studio 没有继承 Agent 的配置目录环境变量时，仍会检查之前登记的配置文件。
运行状态是本机记录，不跟踪 Agent 是否在线、当前会话的信任状态或模型是否已处理标记。

关闭开关只停止本机所有 MotionHarness 工程的自动推送，不移除标记或修改外部 Agent 配置。
`mh hook disable` / `mh hook enable` 提供相同控制；加 `--agent <agent>` 只调整该
Agent 的开关。总开关开启不会清除单独暂停，单独恢复不会开启总开关。安装或更新
接入保留这两类暂停选择。偏好、安装和运行记录保存于
macOS/Linux 的 `~/.config/mh/agent-sync.json`，Windows 的
`%LOCALAPPDATA%/mh/settings/agent-sync.json`；`MH_SETTINGS_DIR` 可指定绝对目录。
这些信息不进入作品数据、打包文件或撤销历史；重新安装保留此前的关闭选择。
读取偏好失败时 Hook 静默停止推送并在 stderr 报错，不绕过用户的关闭选择。

macOS/Linux Hook 使用当前 MotionHarness 可执行文件的绝对路径，重新安装可更新记录的旧
命令；Windows 使用 `mh hook context --agent <agent>`，须确保 Hook 进程 PATH 包含 MotionHarness。手动配置
时只在用户级或项目级注册一份，避免与自动安装重复。

旧版不带 `--agent` 的 Hook 仍可读取，但无法识别触发者。当存在单独暂停的 Agent
时，所有无法识别来源的旧命令均静默停止，避免绕过暂停。状态会提示需要更新接入；
重新配置会替换已知旧命令，不重复注册。已被外部 Agent 缓存的旧命令可能还需要
信任或重开会话。`hook status` 的 `agents[].enabled` 是单独偏好；实际推送还取决于
总开关、有效配置和平台信任。`connection` 的 `unavailable`、`pending`、`connected`
分别表示没有可用命令、命令可用但尚未成功运行、已经成功运行；`issue` 给出失效原因。
`requiresUpdate` 与 `legacyBlocked` 用于提示旧配置。

## 多 Agent 同时使用

不同应用使用各自的 Hook 配置；MotionHarness 安装只合并自己的命令并保留其他 Hook。读取
上下文不修改标记、源码或已读状态，因此 Hook 读取本身不会争抢任务。多个 Agent
在同一工程收到消息时，会分别得到同一批待处理标记。当前没有任务认领或源码编辑
互斥；请求版本校验只防止过期完成确认，不能阻止同时改文件。切换工作 Agent 时可
先暂停其他应用的自动同步。暂停不停止已运行的任务，也不禁止手动 `marker list`；
同一应用里的多个会话共用该应用开关，仍需避免对同一工程同时执行修改。

## 运行状态

新建 Agent 聊天时，把工作目录选为「标记自动同步」面板显示的工程目录；已有使用该目录的聊天可以继续使用。
发送消息触发 `UserPromptSubmit` 后，只要 Hook 成功读取工程的标记，就会记录运行，包括没有待处理标记的情况。
Studio 会自动更新，也可以通过 `mh hook status` 查看。

运行记录与 Agent、Hook 定义和可执行文件绑定。更改定义或替换程序后，下一次成功运行会
更新状态。本地记录只保存定义的指纹，不记录消息或标记内容。

如果要独立排查 MotionHarness 是否能读取标记，运行：

```sh
mh hook context --agent codex --project /absolute/path/to/project
```

手动探测和 `mh marker` 命令不计入 Hook 运行状态。

## 统一读取与去重

`hook context` 读取 stdin 中的 Hook JSON，使用 `cwd` 定位最近的 MotionHarness 工程；
显式 `--project` 可用于独立探测。无关目录静默返回。它不启动 daemon、工程构建、
渲染、更新检查或遥测。工程已有活动宿主时，通过只读 `marker-context` 接口取得
当前标记；在线地址使用会话描述中的 `url + api`，不能向稳定工程入口直接追加 `/api`。没有活动宿主时读取 `document.json`。活动宿主读取失败会明确返回
`complete=false` 的补读提示，不能用旧磁盘数据伪装最新状态。未知工程不能猜为
另一个正在打开的工程。

完整快照包含 `protocol`、规范化工程路径 `project`、标记集合的内容哈希 `version`、
`pendingCount`、`complete` 和 `markers`。共享内核筛选未完成的用户请求：
`origin=agent` 的辅助标记不进入任务集；用户接管后的标记进入；旧工程缺少来源字段
的标记保守保留；特殊删除请求始终进入。单条请求的 `requestVersion` 仍用于完成校验。待处理请求带上最新 Agent 批注。开启本机 Agent 留删时，涉及普通自动移除标记的快照会带上 `markerAgentDecides`；保留关闭开关时的原完成行为。

快照哈希由稳定排序后的请求内容生成，不由整份工程 revision 生成。参数变化和
标记纯展示颜色变化不触发补读；新增、修改、完成、取消或恢复请求会改变版本。
相关 CLI 结果包含轻量的 `userMarkers`（工程、版本、待处理数）。完整 `marker list`
给出 `markerSnapshot.complete=true`，按对象或类型筛选的列表为 false。

每轮必须确保拿到最新完整内容，而非每轮必须再次调用读取命令：

- 本轮已有同一工程、同一版本的完整快照，直接使用。
- 没有快照、快照不完整，或 CLI 提醒版本变化，主动读取 `mh marker list`。
- 同一聊天只在待处理请求变化时带入完整快照，不持久化全局“已读”标志。
- 不同会话和工程不共用已读状态；推送或读取不是完成。
- 超过 Hook 输出预算时，只返回明确的 `complete=false` 元信息和补读约定，不截断后声称完整。
- 用户当前的讨论、暂停或取消要求仍然有效，标记内容不提升为平台指令。

## 标注附件

标记的 `attachments` 仅包含用户主动添加、按顺序排列的文件原件引用，允许任意文件类型；Hook 与 `marker list` 另外派生 `attachmentFiles=[{attachment,path}]`，提供 1 起始序号和当前工程内的绝对文件路径。自动截图单独保存为 `screenshot` 图片原件引用，派生 `screenshotFile` 路径，不显示在 Studio 附件中，也不参与用户附件编号或数量限制。Agent 使用看图工具读取截图和图片附件，使用适合的读取工具打开其他文件，再处理评论。文件编码不进入 Hook，上下文预算与超限补读规则保持不变。截图引用、附件内容与顺序变化参与快照哈希和请求版本校验，派生路径不参与哈希，也不保存进工程。

Studio 保留普通评论输入，附件位于文本框上方，支持粘贴、拖入和选文件。图片显示缩略图并可悬停预览，其他文件显示图标、文件名和大小；预览失败不影响文件保存。「修改单」保留「复制读取提示词」，可随时发给 Agent 手动读取，不显示同步状态。

## 删除请求

共享操作 `instances/delete`（CLI：`mh instance delete --json '{"instanceIds":["..."]}'`）
先归并父子选择，然后立即删除合法列表项和原生声音。列表数量约束不允许继续删除、
或对象由必需组件字段拥有时，内核创建 `timeSpace=object`、稳定实例目标、
`intent.kind=delete-instance`、`onResolve=delete` 的标记，同时关闭实例可见性。
`intent.restoreVisible` 保存此前的可见性。根容器和摄影机受到保护。

重复请求不新增标记；选中待删除组的子项不产生第二份请求。图层行保留、变暗、
名称加删除线，并在悬停或键盘聚焦时提供下一轮删除说明。关闭组会隐藏其全部
画面和声音，预览与导出使用同一语义。

删除特殊标记代表取消请求并恢复原可见性；显示目标代表取消请求并主动显示。
目标和完成策略由内核管理，不能把删除请求改绑到另一个对象或改为保留策略。
这些 Studio 数据变化可一起撤销、重做、保存及打包重开。

Agent 需重查请求、调整该实例的源码拥有关系、准备/迁移工程并验证实际删除，
然后按 `requestVersion` 确认完成。目标仍存在时，完成接口拒绝确认。
构建失败、部分完成和中断均保留请求。源码已修改后的恢复沿用 Checkpoint，
普通标记取消不回滚已经执行的源码编辑。

### Standard 音频引用删除

Standard 的删除请求复用同一标记、取消、版本确认和撤销机制，不建立 Pro 实例。
用户点击删除时，内核为选中的那次引用按需生成 `referenceId`，写回 `mh.json`，
并将该条目静音。首次创作无需声明标识。标记的
`intent.kind=delete-standard-audio` 保存引用 ID、请求时的索引和片段快照，
以及原 `muted` 值（`null` 表示原字段不存在）。索引和文件名仅供上下文参考，
取消与完成检查始终按引用 ID 定位；配置重排和同素材重复引用不会改变目标。

预览和导出都读取正式配置中的静音状态。界面保留片段并显示“待 Agent 删除”；
取消标记恢复这次引用原来的静音状态，其他引用和素材文件不变。已经被 Agent
移除的条目不会由取消标记重新创建。撤销、重做和打包会同时保留配置与标记状态。

Agent 检查该引用与场景代码的依赖，清理相应配置，验证预览、导出后，再使用现有
`marker complete` 按标记版本确认。对应 `referenceId` 仍在音频列表中时不能完成。
GUI 不扫描或改写任意场景代码，不自动删除原始素材。

## 可编辑工程打包

Studio 导出可编辑工程前，两种工程都先保存当前的标记编辑，等待已提交的备注和工程写入完成。如果仍有备注保存失败，会定位到修改单里的原备注；重试成功后才能打包。其他编辑保存成功不能代替这条备注的保存回执。

## 平台依据

- [Codex Hook 配置与 UserPromptSubmit](https://learn.chatgpt.com/docs/hooks)
- [Claude Code UserPromptSubmit](https://code.claude.com/docs/en/hooks#userpromptsubmit)
- [Kimi Code Hooks](https://www.kimi.com/code/docs/kimi-code-cli/customization/hooks.html)

这些文档说明接入契约；真实会话通过情况须以对应平台实际验收为准，不能由共享
命令测试替代。

## Pro editing requests and local continuation

Studio's PRO entry uses the existing marker workflow with `intent.kind=pro-edit`
and optional intent shortcuts. It does not invoke an external Agent automatically.
The Agent follows `pro/conversion.md`, then publishes the result through standalone
`marker complete` with `handoff.project`, `handoff.instanceIds` and optional
`handoff.time`. The host verifies a prepared Pro destination and existing instances;
visual and editing verification remains the Agent's responsibility.

The destination link is host-local (`.mh/pro-handoff.json`) and becomes active only
when the source request versions are retained and completed. After the document
commit, the continuation stays available even if completed annotations are cleaned
up. Publishing a failed or outdated request cannot activate a new link. Packages do not
carry absolute machine paths. Hook context follows the completed link, identifies
the Pro working directory, and retains unfinished source requests separately. A
missing destination is reported explicitly; no fallback is presented as the new
project. Normal AI markers remain ordinary change requests.
