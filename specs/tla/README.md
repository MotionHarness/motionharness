# 宿主协议的 TLA+ 模型

这些模型检查 MotionHarness 宿主的状态转换、并发交错和资源所有权。模型中的请求、版本、文件和工作线程使用小的有限集合；配置中的数量是检查边界，不是产品限制。通过检查只说明该边界和模型假设内的性质成立，不能直接证明 Rust、TypeScript 或浏览器实现正确。

模型是可选的设计分析工具，不属于提交、合入或发布要求；修改协议时以代码回归测试为准，需要分析复杂交错时再使用模型。模型可能落后于实现，使用前先核对开头的源码映射。作者 API、场景代码和工程格式不需要了解 TLA+。

| 模型 | 协议边界 | 对应实现 |
| --- | --- | --- |
| `HubJobs` | Hub 租约、取消、内存准入、双容器阶段隔离、确认回收及审核指针 | `products/backend/src/hub/store.rs`、`execution.rs`、`scheduler.rs` |
| `HubJobsRecovery` | 固定上传版本的 source 恢复、永久错误、取消与过期结果、create 与 retry 的每用户准入 | `products/backend/src/hub/store.rs`、`scheduler.rs` |
| `ExportLifecycle` | 导出取消、工作线程退出、上传结束、产物清理与导出槽位释放 | `products/cli/src/host/exports.rs`、`session/export.rs` |
| `ExportAdmission` | 多个导出请求、任务调度、取消和工程关闭的互斥 | `products/cli/src/host/exports.rs`、`session/export.rs`、`session/lifecycle.rs` |
| `StudioExportDelivery` | 浏览器在导出回执上绑定所选文件，状态读取失败后仍能交付 | `packages/studio/src/studio/export-task.ts`、`ExportPanel.tsx` |
| `BackgroundExport` | 后台导出的版本快照、编辑与恢复、构建和素材回收 | `products/cli/src/host/session/export.rs`、`updates.rs`、`history.rs` |
| `PreviewScheduler` | 目标合并、seek 轮次、可选双缓冲、宿主替换与显示回执 | `packages/core/src/standard/preview-*.ts`、`viewport.ts`、`packages/studio/src/standard/index.ts` |
| `PreviewAdmission` | 跨进程发送前合并、单个未完成帧、过期回执释放与最新目标送达 | `packages/core/src/standard/preview-client.ts`、`preview-host.ts` |
| `PreviewRecovery` | 初始化与无响应失败、有限自动重建、手动重试、迟到回执与播放取消 | `packages/core/src/standard/preview-client.ts`、`packages/studio/src/standard/index.ts`、`workspace.tsx` |
| `ProjectReconnect` | 工程会话失效、本地服务重新上线、有限重试、未提交输入与禁止重放编辑 | `packages/studio/src/studio/project-recovery.ts`、`standard/index.ts`、`products/cli/node/composition-studio.tsx` |
| `BuildActivation` | 源码候选准备、异步验证、文档版本重检、导出快照保留与构建回收 | `products/cli/src/host/session/updates.rs`、`preparation.rs` |
| `StudioControl` | 源码/视图准备后控制准入、版本固定、迟到确认与失败确认重发 | `products/cli/src/host/session/studio_control.rs`、`host/studio.rs`、`packages/studio/src/studio/project-session.ts` |
| `EditProtocol` | 多个编辑者、修订号冲突、丢失响应与客户端状态接受 | `packages/studio/src/studio/transport.ts`、`project-session.ts`、`products/cli/src/host/session.rs` |
| `RecoveryJournal` | 多文件恢复、持久化日志、重复恢复与外部修改冲突 | `products/cli/src/host/recovery.rs`、`checkpoints.rs` |
| `StandardAudioLayout` | Standard 音频显示行的稳定放置、音频提交与界面跟随、可丢弃布局缓存 | `standard/scene-timeline.tsx`、`standard/audio-layout.ts`、`host/session/audio_layout.rs`，见[设计与边界](../../docs/design/standard-audio-layout.md) |
| `StandardAudioUpdate` | 音频参数提交复用构建的准入、等价画面的修订号更新与导出音频快照 | `builder/src/standard.ts`、`host/session/standard_audio.rs`、`studio/src/standard/index.ts`、`node/standard/export.ts` |
| `AudioLayoutPackage` | GUI 布局保存确认、CLI 已保存元数据、冻结工程与解包恢复 | `host/session/audio_layout.rs`、`host/archive.rs`、Studio 布局写入器 |

每份 `.tla` 的开头说明抽象范围、实现映射和环境假设；`.cfg` 明确有限域和检查的性质。修改实现时，应同时确认对应模型是否还描述同一个协议。

这些模型分别检查局部协议，没有组合成整套宿主的端到端证明。生命周期模型从任务已经占有导出槽位开始，请求准入和快照保留分别由相应模型检查。导出期间允许编辑、预览和激活新版本；`locked` 表示导出槽位仍占用，不表示编辑器锁定。构建回收模型假定显示旧版本的客户端租约尚未过期；编辑模型分别检查读、写场景。恢复模型的外部编辑限于宿主停止期间，Checkpoint 限于带 `nextIndex` 的文件替换。这些边界不能从有限状态检查通过推导出去。

`StudioExportDelivery` 将导出接单回执、状态读取和文件写入分开。回执一到就绑定保存位置；普通状态里找不到这次导出时，按任务 ID 查询并交付对应产物。`bind-after-read` 检查等待状态读取成功才绑定的旧顺序，`latest-only` 检查只看最近任务时遗漏已接单导出的情况。对应回归覆盖实际浏览器导出；模型假设页面持续打开、接单回执已收到、轮询可恢复且写入能成功，不保证跨页面或磁盘故障恢复。

`PreviewRecovery` 允许子预览永久无响应，只假设父页面恢复运行后能执行超时与重建逻辑。它检查每次明确操作最多一次自动重建、失败实例不能接受迟到回执、暂停后不能被恢复流程重新播放，以及最终呈现或报告失败；不承诺浏览器或音频设备必然恢复。历史操作的暂时锁定由 `PreviewScheduler` 检查。`PreviewRecovery.no-recovery.cfg` 保留修复前仅报错暂停的行为，作为真实恢复缺口的活性反例；对应回归测试在 `standard-preview.test.ts`、`standard-preview-target.test.ts` 和 `native-standard-preview-recovery.test.mjs`。

`ProjectReconnect` 补充工程连接这一层：页面不能自行启动已退出的本机进程，活性只要求服务恢复可达后，最终重连或保留未确认输入并提示处理。工程重开请求记录网络不可达后，后续成功心跳会重新允许有限的自动恢复；即使中断完整发生在两次心跳之间，也不依赖用户切换窗口。模型将服务返回、心跳请求与心跳回执拆开，允许旧心跳结果迟到。`missing-standard` 保留 Standard 未接入工程恢复的旧行为；其余负向配置检查重试耗尽后不唤醒、丢弃草稿和重放未知结果的编辑。对应回归包括 `products/cli/tests/project-recovery.test.ts`、`native-standard-reconnect.test.mjs` 和 Pro 的 `native-reconnect.test.mjs`。此模型与帧调度模型仍是分别检查，不是整套浏览器生命周期的组合证明。

故意删除保护的配置只检查模型能否发现错误，不算当前实现的缺陷。`EditProtocol.reads.cfg` 保留当前接受旧请求失败通知的行为，仅检查快照排序；未声称 `NoStaleDisconnect` 成立。已知边界必须明确记录，不能将通过检查表述为所有性质都成立。

`StandardAudioLayout` 分别检查手势/音频提交和缓存恢复/写入两组交错，宿主提交、界面接受快照与回复结束不是同一个原子步骤。匿名缓存只有在完整有序音频快照一致时才能按下标恢复；音频请求不等待布局写入成功，也不假设布局存储最终可用。`repack-drop`、`skip-cas`、`index-cache`、`late-cache`、`trust-cache`、`cache-audio`、`wait-cache` 配置分别验证对应保护可发现反例。有限域为三个引用、三个显示行、一次外部插入/删除/重排或无关文档更新，以及一次手势或两次人工调行、一次显式整理和一次重开；没有保证任意改写后的匿名身份恢复、最优排布或跨页面同步。对应代码回归为 `standard-audio-layout.test.ts`、`standard-scene-timeline.test.tsx` 和原生音频布局回归。

Standard 音频参数编辑仅在默认构建管线确认场景不依赖 `mh.json`、原件列表未变且提交前源码仍匹配时复用构建。自定义 Vite 配置、配置 JSON/raw/URL/worker 依赖继续完整构建。保存沿用原有恢复日志；构建和原件 URL 不变，播放、验证和导出使用各自文档快照里的音频参数。`StandardAudioUpdate` 检查这些准入、已完成同时间画面的等价回执及导出绑定；四种负向配置分别检查错误复用、使用旧构建音频、无谓重画和遗漏源码重检。它抽象编译器证明与完整帧，不证明任意 Vite 插件或 GPU 像素；实际依赖检查、PCM 和跨站浏览器行为由 `standard-audio.test.ts`、`standard-audio-playback.test.ts` 和 `native-standard-audio-refresh.test.mjs` 回归连接。

自身音频保存的迟到文件通知只有在完整源码快照仍匹配时才保持就绪，不能忽略真实外部修改。其余暂时不可用仍由 `PreviewScheduler` 的门槛恢复动作重发目标；`no-resume` 配置验证遗漏重发会违反 `ReadyGateResendsTarget`。实际回归包括 `standard-preview-target.test.ts` 中的同构建恢复用例与未完成定位期间的音频更新。

`AudioLayoutPackage` 将布局写盘、保存确认、冻结源码、组装包、最终源码重检和解包分开。GUI 导出等待本页现有写入器确认，写入失败或超时可以结束为失败；CLI 不依赖页面回复，只携带匹配冻结音频的已保存偏好。模型不要求缓存 IO 最终成功，也不把音频提交绑定到缓存。`skip-save` 验证 GUI 不能跳过保存确认，`stall-newer` 验证旧写入失败不会阻止已排队的新偏好保存，`drop-layout` 验证匹配的已保存偏好不会被遗漏；`skip-match`、`skip-final-check`、`trust-import` 保留音频配对、源码复查和导入保护；`no-timeout` 是 GUI 等待写入结果不结束的活性反例。`empty`、`clear-audio` 正向配置覆盖初始空音频和写入期间清空音频，`wait-empty` 验证无显示行可保存时不能被旧布局 IO 拖成导出失败；初始 confirmed=saved 的假设由 store 的同值不重写回归连接。后台配置还允许页面有未保存编辑或挂起的写入，CLI 仍须完成。有限域为一次音频变动和每份已观察音频的两次人工调行；不保证多页面偏好的独占保存。布局几何和多文件恢复分别依赖 `StandardAudioLayout`、`RecoveryJournal`，不构成组合证明。`archive` Rust 测试、`composition-package.test.ts` 和 `native-standard-audio-layout.test.mjs` 将这些包级反例连接到实际格式与浏览器。

## 随源码维护

以下内容随源码保存：本目录的 `.tla`、`.cfg` 和说明，`scripts/check-tla.mjs` 和运行器测试。一次运行的状态数量、截图或通过记录属于本地验收材料，不写进源码历史。TLC JAR、自动生成的反例、状态目录和日志统一保存在已忽略的 `.tmp/`。

选择使用模型分析协议修改时，可按以下顺序：

1. 找到上表中的模型，阅读开头的源码映射和假设，先运行相关检查作为基线。
2. 先明确要改变的状态转换与应保持的性质；设计变化先更新模型并检查交错，再落实到实现。
3. 将真实反例转成定向代码回归测试。修改后再次运行相关模型、负向配置和代码测试，确认模型与实现仍然对应。
4. 提交时将代码、模型和必要说明一起提交。汇报实际覆盖范围，保留未覆盖边界；不要为让检查变绿而删除不变量、缩小输入范围或增加无依据的公平性假设。

常见改动可使用以下检查组合：

| 改动 | 命令 |
| --- | --- |
| 导出状态、取消、后台导出与编辑并发 | `pnpm check:tla ExportLifecycle ExportAdmission BackgroundExport BuildActivation` |
| Studio 导出接单与文件交付 | `pnpm check:tla ExportLifecycle ExportAdmission StudioExportDelivery` |
| Standard 定位、目标合并、宿主替换与失败恢复 | `pnpm check:tla PreviewAdmission PreviewScheduler PreviewRecovery` |
| Standard 音频参数保存与等价画面复用 | `pnpm check:tla StandardAudioUpdate PreviewScheduler BuildActivation BackgroundExport RecoveryJournal EditProtocol` |
| 工程连接、服务重启与重开页面 | `pnpm check:tla ProjectReconnect EditProtocol PreviewRecovery` |
| 编辑请求队列、修订号和响应接受规则 | `pnpm check:tla EditProtocol BackgroundExport` |
| 源码激活、构建与素材回收 | `pnpm check:tla BuildActivation BackgroundExport` |
| 保存、Checkpoint 与重开恢复 | `pnpm check:tla RecoveryJournal BackgroundExport` |
| Standard 音频显示行、缓存与 `.vmg` 保存恢复 | `pnpm check:tla StandardAudioLayout AudioLayoutPackage StudioControl EditProtocol RecoveryJournal BackgroundExport` |

TLC 不会读取 Rust/TypeScript 并自动检查实现是否符合模型。模型通过不代表实现正确，也不能代替代码回归测试。

`PreviewAdmission` 单独检查父页面发送边界：子页面处理同步重帧时，消息可能先积在浏览器通道内，不能只在接收后合并。每个预览最多一个已发送但未结算的帧请求，其余只保留最新目标；旧轮次的回执仍须释放发送额度，再决定是否接受画面。`unbounded` 保留发送所有目标的旧行为，`stale-credit` 检查过早拒绝旧回执造成新定位永远发不出去的活性反例。该模型假设已送达工作最终完成；无响应、失败和超时由 `PreviewRecovery` 另行检查，帧耗时与界面响应仍需真实跨站浏览器回归。`PreviewScheduler` 继续过量允许消息发送以独立检查宿主、版本与缓冲安全，不是三个模型的组合证明。

`StudioControl` 分别抽象源码准备、视图跟随、指令投递、帧完成和确认；
实现中的心跳/控制回执不等待状态读取，模型的投递与确认动作同样独立；
`project-session.test.ts` 用超过视图租约的挂起读取验证该映射，浏览器自身挂起仍允许超时。允许源码在执行或确认期间变化，也允许一次确认丢失。它检查 seek/play 等依赖源码的控制成功必须属于固定的当前版本、同一命令不会因确认重发而再执行，以及无响应时最终明确失败。暂停属于取消：源码无效时也可停止指定页面，但仍保留显式版本条件并确认实际停止；它不包含在本模型的源码准备假设中。超时是允许的终态，不假设浏览器或音频一定能完成。`stale-ack` 与 `replay` 配置分别检查删除成功确认版本保护及完成记录后的反例；实际连接/源码准备仍由相关模型单独覆盖，不构成整套宿主的组合证明。修改控制准入或确认时运行 `pnpm check:tla StudioControl BuildActivation PreviewScheduler`，并运行相应 Studio 会话与原生控制回归。

## 运行

使用仓库要求的 Node.js，以及 Java 17 或更新版本。无需安装 npm 依赖即可直接运行检查脚本。

```sh
pnpm check:tla
pnpm check:tla --list
pnpm check:tla ExportLifecycle PreviewScheduler
node --test scripts/check-tla.test.mjs
```

首次运行从 [TLA+ 官方 v1.7.4 发布](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4) 下载 `tla2tools.jar`，后续复用本地文件。脚本固定 SHA-256：

```text
936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
```

工具保存于 `.tmp/tla-tools/`。模型输入副本、TLC 状态、反例和运行日志全部写到 `.tmp/tla-review/runs/`；这些文件不提交。运行器默认每个配置使用一个 TLC worker、1 GiB Java 堆和 180 秒超时。多个配置并行运行，并发数取 CPU 核数与“内存 ÷ 2 GiB”的较小值；完整状态空间的正向检查先启动，预期反例随后。结果按完成顺序输出。

- `TLA_JAVA`：指定 Java 可执行文件的绝对路径。未设置时尝试 `JAVA_HOME`、PATH 和 macOS 常见 Homebrew 安装位置。
- `TLA_TIMEOUT_MS`：调整单个配置的运行超时；超时视为检查失败，不能当作通过。
- `TLA_JOBS`：同时运行的 TLC 进程数；设为 `1` 恢复逐个运行。

检查独立于全仓 `pnpm check`，可只运行受改动影响的模型。常规测试和真实浏览器验收仍按改动范围选择。

## CI

CI 不运行 TLA+ 检查。需要时可在本地运行 `pnpm check:tla`（或只运行受影响的模型）；它是可选的分析工具，不是提交或合入要求。

## 正向检查和反例检查

`模型名.cfg` 检查正常协议。其他配置使用 `模型名.说明.cfg` 命名；故意去掉一个关键保护的配置需要标明预期失败：

```text
\* @expected-invariant NoStaleCommit
```

或：

```text
\* @expected-temporal EventuallyReleased
```

安全性反例必须以 TLC 的安全性失败退出码结束，并报告指定不变量。活性反例配置只允许检查标注的那一个时序性质，并要求对应的活性失败退出码。解析错误、死锁、工具错误、超时或其他不变量失败均不能冒充成功的反例检查。

正常检查和预期反例检查全部通过，整体命令才成功。反例配置是对模型发现错误能力的检查，不表示正常实现允许该行为。

## 维护边界

- 在异步等待、消息发送/接收、持久化写入之间拆分动作；避免把实际可以交错的工作合成一个原子步骤。
- 明确 `sourceEpoch`、构建 generation、文档 revision 和 seek epoch 各自的所有权。旧画面可以保留，新提交必须符合当前协议。
- 公平性只用于说明内部工作最终得到执行、外部资源最终完成或可以被终止等必要假设。不能通过强制用户关闭工程来让活性性质成立。
- 文件恢复模型需要说明原子替换、持久化和外部编辑发生位置的假设。普通哈希检查不等于对任意外部进程写入的原子 compare-and-swap。
- 发现反例后先判断是模型遗漏、真实缺陷还是需求歧义；真实缺陷用定向测试重现，再修复实现和模型。
- GPU 像素是否完整、动画数学结果、实际内存和帧耗时继续通过浏览器、画面对比及性能采样验证。

TLA+ 的建模范围见 [A High-Level View of TLA+](https://lamport.azurewebsites.net/tla/high-level-view.html)，活性假设见 [Safety, Liveness, and Fairness](https://lamport.azurewebsites.net/tla/safety-liveness.pdf)。

监视器重建场景时先释放旧预览，加载期间允许没有已显示画面。Standard 与 Pro 默认单场景，可在预览设置中显式开启双缓冲；切换选项也先释放再重建。同一场景内定位时，双缓冲保留上一完整帧；单缓冲允许准备中的更新可见，成功回执仍须等待准备完成并通过版本检查。

`PreviewScheduler` 以 `DoubleBuffered` 分别检查两种固定模式。双缓冲继续检查 `VisibleFrameComplete`；单缓冲检查 `WithinBufferLimit`、`VisibleHostLive` 和相同的完成回执、版本与活性性质，不声称可见像素始终完整。`single-buffer-partial` 故意对单缓冲要求 `VisibleFrameComplete` 并检查预期反例，记录这一展示语义边界。选项的实际传递、跨模式替换及 Pro 渲染链路另由定向代码和浏览器回归验证。

`PreviewScheduler.retained-host.cfg` 与 `PreviewRecovery.retained-host.cfg` 故意恢复旧实例滞留行为，分别检查单个存活宿主和重建前清空显示的约束。物理 GPU 回收继续由浏览器释放回归验证。

## Hub 任务与审核

`HubJobs` 将来源准备与执行名额分开，执行抽象为一个逻辑键拥有构建、验证两个环境。只有构建进程停止后才能启动验证，两个环境确认消失后才能释放名额。模型使用两个任务、两次尝试、1024 MiB 与 1536 MiB，以及 2048 MiB 总预算。供应商查询 unknown 可以永久存在，模型不假设其最终恢复。文件摘要、OAuth 与浏览器内部安全不属于此模型。

`ignorefence`、`earlyrelease`、`ignorebudget`、`oldreview`、`resurrect`、`overlapvalidation` 分别删除旧租约、回收、预算、审核排序、下架与阶段隔离的保护。运行 `pnpm check:tla HubJobs` 同时检查正常配置及这些负向配置。对应 Rust 回归在后端 Hub store、scheduler、execution 和 artifact 测试中，涵盖旧 epoch、迟到回收、取消、OOM 扩容准入、旧审核、Docker 失联、两种容器的迟到创建以及只读验证挂载。CLI 桩只验证适配协议，不能替代真实 Linux runc 和 Chromium 验收。

`HubJobsRecovery` 独立检查 source 恢复与每用户准入，不声称旧 `HubJobs` 已覆盖这些规则。有限域为同一作者的两个投稿、一个活动名额、两次尝试与有限租约 epoch。活动状态包含上传、source 排队与执行、构建排队和待审核。create 与 retry 对活动计数和状态修改是一个事务，source 读取和提交则拆开，允许取消、过期、失败与人工重试插入其间。临时传输、超时和停机失败只有在有活动名额时保证存在重试转换，不假定用户必定重试或外部存储必定恢复。重试保持 complete 已接受的对象版本，身份、大小与摘要错误不允许重试。模型抽象版本身份，不验证真实文件字节、诊断文本或磁盘配额。

运行 `pnpm check:tla HubJobs HubJobsRecovery`。`no-recovery`、`ignore-admission`、`repin-source`、`ignore-fence` 和 `retry-permanent` 分别检查丢失恢复入口、跳过活动数检查、换用上传版本、取消后迟到结果复活及永久错误重试。连接这些反例的实际 Rust 回归位于 store 的 source retry、五活动投稿限制和独立连接 create/retry 竞争测试，scheduler 的临时存储故障、身份错误和 source 停机测试，以及 auth/hub_tests 的真实会话重试与诊断权限 HTTP 链路。两个模型仍是局部协议检查，没有组成整个社区的端到端证明。
