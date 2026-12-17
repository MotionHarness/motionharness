# MotionHarness 桥接组件（MotionHarness Bridge Component）

素材池原素材（`MediaPoolItem`）通过 `sourceId + mediaPoolItemId` 关联 MotionHarness 工程。时间线片段只是操作入口：菜单从所选片段取得原素材，侧栏从实际输入视频核对已有素材关联。同一原素材的复制、裁切及多轨道引用打开同一工程、一起更新。时间线承载普通视频，动效源码仍在 MotionHarness 中编辑。主 CLI 提供 `mh bridge davinci`，Agent 同时使用达芬奇官方 MCP 处理实拍剪辑、音轨和原生变速。组件不启动另一套 MCP 服务。安装组件时一并安装固定菜单、简洁小窗和侧栏 OFX；给时间线片段自动附加 OFX 尚未提供。

## 支持范围

桥接不设置达芬奇最低版本，也不按版本号、构建号或脚本进程的 CPU 架构拦截操作。旧版本只要能完成所需接口调用即可使用；缺少接口或调用失败时返回实际错误。`doctor` 与连接状态中的版本号仅用于排查问题。当前完整安装包仍只提供 macOS 入口组件。

标准版与 Pro 共用 Studio 导出面板。安装桥接组件后，打开达芬奇目标时间线，在导出面板选择视频格式，点击「发送到达芬奇」。关联后可点击「更新到达芬奇」原位替换素材。桥接支持透明合成，更新时会核对源规格、片段状态与内容版本。Resolve 使用渲染完成的视频文件，不依赖 Studio 会话持续运行。

当前 macOS 安装包包含桥接、固定菜单、简洁状态窗口和侧栏 OFX。侧栏读取效果自身的源视频路径，并核对当前工程的素材池身份及关联元数据，不依赖时间线选择。更新采用每个关联独立的固定视频路径；历史版本独立保存。旧关联首次更新会迁移到固定路径，旧效果若仍缓存旧路径会停止操作：保存并重新打开工程，或重新附加效果后再试，也可继续使用固定菜单。

## 安装与恢复

```sh
mh bridge davinci install
mh bridge davinci doctor
mh bridge davinci status
mh bridge davinci uninstall
```

组件与 SDK、CLI 使用相同版本号，由同一个正式 tag 发布。开发版本先运行组件的 `package` 命令，再执行 `mh bridge davinci install --package <输出的 packageDirectory>`。默认安装仅在明确请求后下载固定版本组件，主 CLI 不携带该依赖。安装会核对清单、CLI 版本和全部文件摘要，然后激活新版本。修复复用同一个命令；固定版本的本地安装包完整且兼容时直接复用，无需下载。非本组件文件或用户修改会保留并报冲突。卸载保留源工程、关联和不可变产物，也保留用户修改过的入口文件。运行中的任务会阻止卸载。

组件清单记录它接受的 CLI 范围 `cliRange`：从 `scripts/cli-range.mjs` 中的 `BRIDGE_MIN_CLI` 起，到下一个次版本号之前（不含其预发布版本）。CLI 更新会保留范围内且支持当前构建器的组件。原生场景构建器要求组件清单声明 `nativeBuilder: true`。CLI 应用内更新发现新版 CLI 不再接受已安装组件时，会在同一次更新中从同一个频道安装同版本组件，任一步失败都恢复原 CLI 和原版本仍接受的组件。新组件不再兼容旧 CLI 时，提高 `BRIDGE_MIN_CLI`。新 CLI 不再兼容旧组件时，在 CLI 侧检查所需能力，触发组件同步更新。没有 `cliRange` 的旧组件仍只接受安装时的确切 CLI 版本。

下载组件时优先使用 `mh update channel` 中配置的 npm 仓库。频道的 dist-tag 用于查找 CLI 更新，组件始终按当前 CLI 的确切版本下载。未配置仓库时沿用 npm 的仓库配置。

修复或升级时，未重新指定工作目录便继续使用原目录。入口文件先完整暂存，再与组件激活记录一同登记；中断后重新安装会核对并恢复，外部修改保留且明确报错。损坏的组件版本会保留到组件目录内的 `quarantine`，再从已核对的安装包重建；不会删除源工程、关联记录或用户修改。

组件需 Node.js 22.15+、Resolve Studio 的本机外部脚本访问，以及 FFmpeg/ffprobe；透明 ProRes 导出需要 FFmpeg 7 或更新版本。MotionHarness 启动桥接时传入内置工具路径；独立运行此组件时可用 `MH_FFMPEG`、`MH_FFPROBE` 指定已有可执行文件。安装和 `doctor` 不把依赖存在等同于实机验收通过。

安装器只保存已解析的 Node、pnpm、FFmpeg、ffprobe 位置，供达芬奇菜单与后台进程启动时使用；不会复制终端中的凭据或完整环境。移动这些工具后重新运行安装命令修复。通过 MotionHarness 使用时，缺少内置工具应修复应用安装；独立运行组件时应指定兼容的工具，然后运行 `doctor` 检查。

后台任务会持续保护当前组件安装，使用其他工作目录的任务也在保护范围内。运行中尝试修复或卸载会立即返回 `TASK_BUSY`，查询和取消仍可使用。启动失败会保留原任务；`recover check` 只核对，修复原因后通过 `recover resume` 明确继续原任务。

主 CLI 自动升级会先运行目标版本的只读兼容检查；已装组件不兼容或无法验证时停止升级并保留当前版本。组件清单可声明有上下界的 CLI 版本范围；旧清单继续要求版本完全匹配。

后台任务的进程监督目前支持 macOS。Windows 暂无对应的进程监督实现，会在入队前返回 `WORKER_LEASE_REQUIRED`，不启动后台修改。

工作目录默认为用户应用数据目录内的 `mh/bridge/davinci/workspace`。CLI 的 JSON 请求可明确指定 `workspace`；Studio 只操作本机宿主固定的目录。`MH_BRIDGE_DIR` 可用于隔离测试或管理指定的组件目录。

## 侧栏入口

运行 `mh bridge davinci install` 会一并安装菜单、小窗和 OFX。OFX 默认安装到 `/Library/OFX/Plugins`；系统目录需要权限时会请求 macOS 管理员授权，取消或失败会报告未完成，不能当作完整安装成功。安装后保存工程并重启 Resolve，给普通视频附加 MotionHarness 桥接组件。侧栏提供“编辑 MotionHarness 工程”“更新此素材”“查看状态”和“更多…”。更新直接核对并固定目标，复用已有更新流程，影响该素材在当前工程中的全部引用。立即显示状态提示，重复点击复用正在进行的请求；不需要先打开管理窗口。效果中保存的 ID 和当前时间线选择都不能替代源路径、素材池身份及元数据的交叉核对，无法唯一确定时停止。

自动附加、自动恢复被移除的效果和“不可单独删除”不在当前范围；用户按图文步骤自行添加侧栏，缺少视觉入口时仍可从固定菜单编辑、更新片段。新旧入口协议在升级期间并存，旧二进制仍可能给出过期路径提示，需重新启动 Resolve 才会加载新的原生入口。

## Studio 流程

日常操作直接使用侧栏的编辑、更新和状态按钮。没有添加侧栏 OFX 时，选中普通视频后仍可从「工作区 → 脚本 → Utility → MotionHarness 桥接组件」使用“编辑工程”和“更新到达芬奇”。独立的“管理所选片段”菜单已移除；升级仅清理未被用户修改的自有旧菜单。

组件安装后，Studio 导出面板并列显示“发送到达芬奇”。未安装时隐藏该按钮，旁边的说明提供安装命令。先打开目标 Resolve 时间线，再选择导出格式发送。已关联的源在同一位置提供“更新到达芬奇”。发送前先显示工程、时间线、空闲视频轨和播放头位置；更新前显示实际目标与本次核对的引用数量。确认后按该目标在后台完成渲染、完整解码验证和导入；动效内容或目标剪辑改变会报冲突，不覆盖用户操作。

发送成功后提供可关闭的侧栏入口提示，图文步骤包含特效库搜索、拖入片段的布局示意图，快捷键作为补充。选择“不再提示”后，仍可从导出区的桥接说明或侧栏“更多…”窗口底部打开图文步骤。CLI 完成发送的任务结果包含可选的 `sidebarHint`，供 Agent 在交付时说明；`mh bridge davinci sidebar-guide` 返回本机图文页位置。帮助页不修改 Resolve，也不意味着侧栏已自动附加。

MP4/H.264 用于不透明视频。MOV/ProRes 4444 或 4444 XQ 支持 straight alpha。源中的音轨当前仍由桥接明确拒绝，请让 Agent 在 Resolve 中管理音轨，避免静默丢声。

确认并提交后返回任务 ID；真实阶段为 queued、preparing、rendering、validating、applying，再到 completed、failed、cancelled 或 outcome-unknown。重复提交同一幂等键返回原任务。网络丢失回执时，当前 Studio 页会保留已确认请求，重新打开导出面板或刷新页面只按原键查询，不自动重发。暂时查不到任务也不会改用新键；“重试原请求”明确使用原目标、版本条件和幂等键。已知任务 ID 丢失时只允许继续核对，不盲目重发。重开导出面板只核对原素材身份、工程目录是否存在和已记录关联；不启动源工程内容检查、不计算整段视频摘要，也不扫描时间线或切换达芬奇页面。更新确认只说明影响全部引用，不为统计引用数量扫描工程。其他素材、多目标或纯渲染任务可继续观察，面板不会把它们当成当前素材已经更新。

## Agent 从 Resolve 开始

1. 用达芬奇官方 MCP 读取明确的工程和时间线，完成实拍剪辑，并取得插入目标。
2. 用主 CLI 创建或修改可编辑 MotionHarness 工程，匹配输出尺寸、帧率和时长。
3. 可先调用 `mh bridge davinci action prepare --project <源目录> --json '{"operation":"send","idempotencyKey":"..."}'` 获取固定目标及版本条件，将返回的 `request` 原样交给 `send`，并保留同一 `--project`。无需人工确认的 Agent 流程也可直接调用 `mh bridge davinci send --project <源目录> --json '<请求>'`。请求至少包含 `idempotencyKey`，可包含 `export`（与 `mh render` 相同的格式/编码/透明度等选项）以及 `scope`、`timelineId`、`track`、`recordFrame`。
4. 用 `mh bridge davinci task --json '{"taskId":"..."}'` 查询完成结果。也可传 `idempotencyKey` 恢复丢失的任务 ID。
5. 用 Resolve MCP 对普通视频做原生剪辑。修改动效源后，调用 `update`，指定 `bindingId`、可选 `expectedRevision` 和新的 `idempotencyKey`。

`inspect --json '{"bindingId":"...","mode":"status"}'` 只核对目标原素材与已记录关联；默认 `inspect` 采用相同的轻量检查。返回的源观察是缓存资料，`contentChecked:false` 表示本次未重新检查源内容。打开只要求源工程存在。源版本和文件完整性在实际更新、恢复或导出前检查。`action prepare` 的结果是只读确认资料，不创建任务，也不渲染视频。

显式管理接口还有 `bind`、`render`、`adopt`、`insert`、`apply`、`sync`、`duplicate`、`inspect`、`timeline`、`selection`、`cancel` 和 `recover`。每个动作使用 `--json`、`--file` 或 `--stdin`。用 `mh bridge davinci describe --json '{"operation":"insert"}'` 查看已安装适配器的完整请求结构。修改动作需要幂等键；支持范围以 `doctor` 和实际任务结果为准。规格变化不会自动重剪已有时间线，应发送为新素材。固定播放文件通过原生 RelinkClips 刷新，只操作绑定的原素材，不重建、修改或逐一检查时间线片段，不要求关闭默认全局设置。位置、裁切、变速、倒放、定格和特效由达芬奇保留，但刷新结果存在以下预览限制。已关联代理的原素材仍阻止自动更新；时间线实例的编辑差异不作为关联失效条件。

`duplicate` 可仅复制编辑源，也可明确指定 `bindingId`、`itemId`、`timelineId` 及当前媒体/时间线指纹，复制编辑源与不可变视频后让这一个时间线实例使用新关联；其他实例继续引用原素材。当前原生独立实例流程限定源与时间线均为 30 fps、无已有 Take Selector、无关联音轨和曲线变速，临时归一化不可超出源时长。原生步骤写入恢复记录；发生外部改动时停止，不能凭旧状态盲目回滚。

## 入口与历史版本

macOS 原生包安装“编辑工程”和“更新到达芬奇”两个菜单脚本，入口为 Resolve「工作区 → 脚本 → Utility → MotionHarness 桥接组件」。主 CLI `edit` 可按选中片段的稳定关联打开源工程。

侧栏“更多…”按效果自身的源路径固定素材身份，后来切换选择不会把操作转给另一段素材。窗口直接提供该关联确实应用过的历史版本、重新定位源目录和丢失元数据时的关联修复。点击“创建独立副本…”后才扫描引用并选择具体片段；日常打开管理窗口不列举全部时间线实例。目录面板只在明确点击相应操作后出现。恢复版本前说明影响该素材的全部引用，独立副本则明确只改变一个时间线实例。结果不明时先核对原任务，再明确选择继续原任务；原任务可能包含多个目标，不会被管理窗口缩成当前一段。

默认构建和安装包同时包含菜单、小窗和图像透传 OFX。插件仅提供源工程入口和更新状态，不承载动效渲染。普通视频不会自动附加 OFX，`entry restore` 当前返回能力不可用；缺少或删除视觉入口不影响源关联，可以继续通过固定菜单和 CLI 管理。安装 OFX 与自动附加 OFX 是两个独立能力。

安装器默认使用官方目录 `/Library/OFX/Plugins`；`MH_DAVINCI_OFX_DIR` 可指定受支持的位置。目录权限不足时通过随包权限准备程序请求系统授权，安装结果分别报告 OFX、菜单和小窗状态。升级或修复只处理已核对的自有文件；无法完成 OFX 安装时明确报错。原生窗口作为小型 AppKit 应用随包提供，不包含浏览器、Studio 或渲染引擎。

`restore` 接受 `bindingId`、`artifactId`、`expectedRevision`、`idempotencyKey`，将同规格的历史视频复制到该关联的固定视频路径，核对目标后原子替换并刷新原素材，不覆盖动效源。当前源与旧版视频不同会如实显示过期。只丢失原生关联元数据时，可传 `associationOnly:true`、`bindingId`、`expectedRevision`、`expectedMediaFingerprint`、`idempotencyKey`：组件核对记录中的原生素材 ID、固定路径和完整文件摘要后只恢复元数据，已有其他身份时拒绝覆盖。`relink` 在源移动后核对源内容再更新位置。关联记录和目录都丢失时，需要从备份恢复或明确重新关联，不能仅凭同名文件猜测。

`migrate --json '{"legacyWorkspace":"<旧目录>"}'` 只检查旧版记录，并返回可否迁移、阻止原因和 `legacyFingerprint`。旧目录有活动任务、结果不明的任务或正在使用的协作锁时，必须先处理原任务。加 `"apply":true` 才复制到空的新工作目录；可同时传入预览的 `expectedLegacyFingerprint`。复制后再次核对旧清单和目标清单，发生并发修改时保留已有记录并停止登记。完全相同的迁移可重复执行，会返回原回执，不覆盖导入后的新编辑。备份保留旧清单的全部任务历史，工作目录搬移后仍按相对位置定位。旧任务不会自动继续，旧生成器不会原地改造成普通视频。

迁移回执同时登记旧入口的工作目录身份。较早的回执可在原迁移请求中显式增加 `registerLegacyEntry:true` 补登记，普通重复请求仍不修改记录。`legacy entry` 只读核对迁移备份、关联和当前选中片段，返回固定目标；它本身不安装旧共享启动器转发，也不打开工程。旧入口转发安装和专用 MCP 配置退役需分别显式执行，普通安装不会接管旧入口。

`legacy retire entries --json '{"legacyWorkspace":"<旧目录>"}'` 只读预览共享 Lua 入口；确认后使用同一请求加 `apply:true`，并将预览的 `fingerprint` 填入 `expectedFingerprint`。仅接管能够按旧版模板逐字节复原、且已有完整迁移登记的入口。它转发点击时的片段身份到主 CLI 状态窗口；数据清单与原工程保留。旧任务、旧目录锁或预览后的文件变化会阻止接管。原 Lua 私有备份按路径与内容分别保留；之后修复沿用已登记的目标目录，卸载先核对并恢复原字节和权限，再移除新 helper。用户改动转发器或备份时停止自动修复、卸载。真实旧 Inspector 点击仍需宿主验收。

`legacy retire mcp --json '{"legacyWorkspace":"<旧目录>","serverName":"mh-bridge"}'` 预览已迁移旧桥接的 Codex 用户级配置。确认后仅提交 `apply:true`、`previewId` 和 `expectedPreviewFingerprint`。组件通过 Codex 官方 `mcp get` 核对有效配置，再用 `mcp remove` 移除这一项，随后读回；不自行重写 TOML。仅支持已识别的直接 Node 启动结构，项目覆盖、未知启动包装及其他客户端会保留。私有回执只备份目标配置节，供核对和手动恢复；不备份其他 MCP 的凭据。结果不明时使用原预览回执再次查询，不重复执行移除，也不覆盖后来修改的配置。已完成回执的重放只返回历史结果。客户端可能仍缓存会话，移除配置不等于已停止旧 MCP 进程。

迁入旧记录后，`legacy preview` 接受明确的 `scope`、`timelineId` 和可选 `itemIds`，逐项列出可转换对象、保留原因、整条时间线的复制限制和预览指纹。若任何 Fusion 片段不能完整转换或未在本次范围内，包括缺少旧关联记录、未知曲线、动态缩放或其他效果，则保留原时间线，不创建转换副本。时间线含非零视频淡入淡出时也会提前拒绝：当前宿主的 `SetFades` 保存重开行为尚不能保证保留。预览列出具体片段、轨道和原因，不自动补写属性或放宽识别条件。

仅当整条时间线通过检查时，`legacy convert` 才接受预览返回的 `previewId`、`expectedPreviewFingerprint` 与新 `idempotencyKey`，复制时间线并在副本中把完全识别的自有生成器转换为普通视频；为它们复制视频字节并建立新媒体、新关联。执行前再次检查最终转换范围，未通过时不调用 `DuplicateTimeline` 或 `ImportMedia`。原时间线、原关联和旧产物保持。转换后先对照画面再使用新时间线；恢复方式是选择保留的原时间线，不覆盖用户在副本中的后续修改。中断时使用原 taskId 查询或 `recover`，不会为同一任务再创建一个副本。旧任务已发生的原生结果仍按原记录核对，新的保护不会把部分副本误报为已回滚。

半途转换不能安全继续时，可明确执行 `recover --json '{"taskId":"...","action":"keep-original"}'`。组件只读核对原时间线仍保持后取消剩余步骤，结果列出保留的部分副本和已导入媒体；已有副本修改不会被叫作“已回滚”，也不会自动删除。

独立副本若在依赖安装时失败，会保留源目录并说明达芬奇步骤尚未开始。此时 `recover check` 不会再次启动依赖安装；修复依赖后，`recover resume` 必须验证副本与原公开工程包的完整内容指纹一致，才继续同一任务，不重新解包或覆盖目录。若决定结束，`keep-original` 只在源副本未登记、没有新产物或原生事务记录，且原关联和时间线仍匹配时取消剩余步骤，返回 `partial-source-retained`。一旦已经进入原生实例事务，不能用此方式绕过事务恢复检查。

旧生成器转换为实验性功能，仅支持完整识别、原速、同帧率、整数帧裁切且整条时间线可安全复制的对象。不保证任意旧 Fusion 工程均可无损迁移。不能完整转换的 Fusion 片段、非零视频淡入淡出及其他不支持项会阻止自动转换。组件不使用 DRT 导入绕过这些限制，也不自动重配旧合成。转换后的素材沿用原产物的核验状态，未核验的旧视频不会因复制而变成已核验。

## 开发

```sh
pnpm --filter @motionharness/bridge-davinci build
pnpm --filter @motionharness/bridge-davinci test
```

用 `pnpm --filter @motionharness/bridge-davinci package` 在根目录 `.tmp/` 制作独立安装包，不发布。构建生成自包含的 `dist/runner.mjs` 和文件摘要清单。公开包只带 runner、受支持的 Resolve 脚本和入口资源，不包含验证日志、机器路径、编辑器或另一套渲染器。临时验收文件统一放在仓库根 `.tmp/`；自动测试与真实 Resolve 验收分别记录。

macOS 原生构建使用 `node packages/bridge/davinci/native/build.mjs`，生成通用 arm64/x86_64 的 `MotionHarnessBridge.app`、`HotionHarness.ofx.bundle` 和权限准备程序 `MotionHarnessInstall`。需要 Apple 命令行构建工具和 Resolve OpenFX 开发 SDK；`MH_OFX_SDK`（兼容旧别名 `HOTION_OFX_SDK`）可指定 SDK 目录。二进制只输出到 `.tmp/`，不写入源码目录。

默认 `package` 自动构建这些原生资源，也可设置 `MH_BRIDGE_NATIVE_BUILD=<完整构建目录>` 复用构建。缺少任一原生组件会停止打包。旧 `--experimental-ofx` 参数兼容保留，但不再改变包内容。开发机需要 SDK 和编译工具，用户安装发布包无需这些构建依赖。

### 固定视频与更新恢复

每个关联使用 `artifacts/media/<bindingId>/<文件名>` 作为播放文件，`artifacts/<artifactId>/` 保存独立的历史版本。渲染和完整视频校验成功后，先记录任务的目标、旧版本和新版本，再由原生脚本核对绑定的原素材身份、关联和媒体规格，在同一目录原子替换播放文件，并通过 `RelinkClips` 刷新。不会覆盖历史文件或使用硬链接。渲染失败保留旧画面；发布后结果不明时保留原任务，不自动重新提交。通过管理窗口或 `recover` 核对已应用版本，只有原目标仍匹配才允许继续。

固定路径不保证所有代理组合的行为。已关联代理或无法核对身份、内容版本及文件完整性的原素材仍拒绝更新。时间线结构检查只用于插入、独立实例副本和最终导出等操作。普通视频暂停时可能保留旧帧，播放或移动播放头后才显示新画面；定格画面也可能保留旧版本。定格不因此阻止更新。状态小窗及管理窗口以一行次要文字提示“预览未刷新请播放；定格可能保留旧画面。”任务完成代表视频文件与关联已更新，不保证宿主预览已经重绘。管理窗口保留恢复版本、重新定位、修复关联等低频功能。

### 名称与语言兼容

侧栏显示本地连接状态，缺少 CLI、配置或状态窗口时会在首次点击立即提示。通过 npm 安装时保存固定 CLI 启动入口，每次操作自动定位当前原生程序，CLI 升级或平台包位置变化后无需重装 OFX。点击“修复连接”可刷新已有启动配置并检查达芬奇连接，不重装 OFX、不重启达芬奇，也不改素材关联。组件文件缺失或配置被用户修改时，提示运行 `mh bridge davinci install` 修复。

组件在中文界面显示为 **MotionHarness 桥接组件**，英文显示为 **MotionHarness Bridge Component**。原生侧栏与小窗口跟随 macOS 首选中英文，固定菜单在安装或修复时使用同一语言；Studio 的图文帮助跟随 Studio 当前语言。`MH_UI_LOCALE=zh-CN` 或 `MH_UI_LOCALE=en` 可显式指定原生入口语言。更改系统语言后，重新安装组件并重启 Resolve 即可刷新菜单及侧栏名称。

旧版本误拼写对应的 OFX 插件 ID、参数键、二进制文件名、通知标识和 `Application Support/Hotion Harness` 配置路径继续保留，以兼容已有工程、入口和安装记录。`legacy-inspector-v1.lua` 是旧入口逐字节识别所需的原始模板，不用于生成新的界面。升级只移除已登记且未修改的旧菜单，保留用户定制内容。

## License / 许可

`@motionharness/bridge-davinci` 的自有代码采用 **GPL-3.0-only**（见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)）。OpenFX 1.4 头文件许可见 [OPENFX_LICENSE](OPENFX_LICENSE)，打包的第三方依赖声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

### 商标声明

DaVinci Resolve 和 Blackmagic Design 是 Blackmagic Design Pty. Ltd. 的注册商标；OpenFX 是 Academy Software Foundation / OpenFX Association 的商标；Apple 和 ProRes 是 Apple Inc. 的商标。MotionHarness 是独立开源项目，与上述商标持有人无隶属、赞助或官方背书关系。
