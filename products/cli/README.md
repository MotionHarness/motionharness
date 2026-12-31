# MotionHarness CLI

面向 Agent 的原生 Rust CLI。Standard 默认使用普通浏览器场景；Pro 使用 React，作品数据通过共享 Rust 编辑内核修改。

```sh
mh new my-motion
cd my-motion
mh open                          # 返回 Studio 地址，首次准备成功后自动打开
mh inspect
mh preview --time 1.5 --output .tmp/frame.png
mh render output.mp4
mh render overlay.mov            # ProRes 4444，保留透明；使用内置 FFmpeg
mh render review.mp4 --json '{"codec":"hevc"}'
mh render edit.mov --json '{"codec":"prores-422-hq"}'
mh render loop.gif
mh render loop.webp
mh render loop.apng
mh render frames.zip             # 编号 PNG 和帧率说明
mh render mix.wav                # 选区的立体声混音
mh render master.mov --json '{"codec":"prores-4444-xq"}'
mh pack motion.vmg
mh unpack motion.vmg ../another-motion
```

调用方可用 `mh render <output> --owner <任务标识>` 保存任务归属；它与 `--json` 中的导出画面参数分开，渲染状态会返回该标识。未提供时由 CLI 生成。桥接使用自己的任务标识，让 Studio 持续显示桥接进度，同时沿用共享渲染锁与取消流程。

命令默认使用当前目录；跨工程传 `--project <directory>`。`new` 默认创建 Standard，
直接编辑 `src/scene.js` 和 `mh.json`。`new --type pro` 创建独立 Pro 工程并默认安装依赖，
`--no-install` 可跳过这次安装，`--sdk <version-or-path>` 指定 Pro SDK；
Standard 可在 `mh.json` 声明[场景参数](skills/mh-author/standard/parameters.md)，用 `mh inspect --view parameters` 查看当前值，`mh param set speed --value 1.5` 保存修改。
Pro 保存参数使用 `mh param set <instance> opacity --value 0.5` 等编辑命令。
运行需要 Node.js 22.15+，预览和导出使用 Chrome 或 Chromium；找不到时回退到 Microsoft Edge（Windows 上尚未实机验收）。只有工程需要安装依赖时才需要 pnpm 10 或更新版本。
普通工程操作按需启动 daemon、建立或复用 session，不要求先 open。

本地 Studio 在同一导出面板中显示设置、进度和最近结果。打开面板不弹出文件窗口；
可以主动选择保存位置，也可以点击“开始导出”后再选择文件夹和文件名。
支持 File System Access API 的浏览器直接选择并写入文件，不经过下载管理器。
渲染由 MotionHarness 继续执行；自动写入所选文件需要保持页面打开。关闭或刷新页面后，
可以重新打开导出面板，为保留的渲染结果再次选择保存位置。
浏览器只提供文件名和访问句柄，不暴露完整路径，因此完成页提供文件名和“另存为”。
“保存工程副本”和“导出可编辑工程”同样通过浏览器选择 `.vmg` 文件位置，选择后再准备最新工程数据并保存，无需输入路径。

音频的时间与裁剪仍保存在作品数据中（Standard 的 `mh.json`、Pro 的 `document.json`）；时间线的显示行按片段记录在 `.mh/audio-layout.json`，作为可选编辑器元数据随 `.vmg` 保存和恢复。GUI 导出先等待本页显示行保存确认，失败时不下载工程包。CLI 打包只使用已保存的布局，不向 Studio 页面补采，也不等待页面响应。旧工程包不含布局时自动排布，旧版 Standard 行偏好在打开时迁移。`.mh/` 是本机内部状态目录，整体仍不打包。
不支持该接口的浏览器继续使用普通下载。CLI 的 `mh render <output>` 仍直接保存到指定路径。

本机导出支持透明 PNG（`--json '{"alpha":"straight"}'`）与 ProRes 4444／4444 XQ MOV。
MOV 默认保留透明，传 `alpha: "none"` 使用不透明背景；作品自己绘制的背景始终保留。
MP4 默认为 H.264，也可选择 H.265（`codec: "hevc"`）。两者都不透明，按所选编码探测硬件并在失败时重试同编码的软件实现。ProRes 422 / 422 HQ 只支持不透明输出。
GIF 为无声循环动图（默认不超过 20 fps，仅二值透明）；动态 WebP 为无损无声循环动图，可保留半透明。两者需要相应的 FFmpeg 编码器。
单帧 PNG、循环 APNG、PNG 序列 ZIP 和 WAV 均不需要 FFmpeg。ZIP 内是从 1 开始编号的 PNG 以及含帧率、选区和帧数的 `manifest.json`；APNG 保留逐帧播放时长和半透明。WAV 直接输出选区的 48 kHz、24 位立体声 PCM 混音，不渲染画面；没有声音的选区输出等时长的静音。Pro 混音只准备选区内声音使用的原件，包括关联音轨的视频。WAV 使用标准 RIFF 文件，超过 4 GiB 时需分段导出。

运动模糊默认关闭。`mh render .tmp/blur.mp4 --json '{"motionBlur":{"shutterAngle":180,"samples":8}}'`
会在每个输出帧的快门区间内采样，再按透明度加权合成；所有画面格式共用这条路径。
快门角度大于 0 且不超过 360°，采样次数为 2–32 的整数。帧率、音频时间和成片时长不变；采样越多，导出越慢。
采样限制在工程和所选导出范围内，不自动识别源码中的内部硬切。作品已有运动拖影时应省略 `motionBlur`，普通阴影、景深模糊无需移除。
Studio 可生成当前帧或最多 1 秒片段检查效果；它们使用同一宿主导出任务和取消流程。效果预览不替换「最近导出」，临时文件在下次预览或关闭工程时清理。实时播放预览不附加导出运动模糊。
单帧效果预览保留所选透明设置；动图按对应格式预览，PNG 序列用 APNG，WAV 可以试听。ProRes 片段预览仍为不透明 MP4。
MP4 保留 sRGB 明暗曲线，使用 BT.709 YUV 矩阵与视频范围，并同步写入码流和容器颜色标记。ProRes 需要 FFmpeg 7 或更新版；macOS 使用 Apple VideoToolbox 编码器，其他宿主使用 `prores_ks`，保留音频为 PCM，
从浏览器 sRGB 画面转换为 Rec.709 并写入颜色标记。浏览器捕获源仍是 8-bit RGBA，
高规格容器不会增加原始画面的精度。正式 CLI 在 macOS 和 Windows 上已内置独立的 GPL FFmpeg 和 ffprobe（GPL-2.0-or-later，含 libx264/libx265），首次运行自动解包，无需额外安装。
可在启动宿主前用 `MH_FFMPEG`／`MH_FFPROBE` 指定兼容的外部程序；开发宿主也可使用 PATH。
对应源码、许可和重建脚本位于 `mh doctor` 报告的资源目录下 `licenses/media`。
本机 Studio 仅在编码器能力检查通过后显示 ProRes 选项。

达芬奇桥接是独立安装的可选组件，统一使用 `mh bridge davinci`，不需要额外的 Bridge MCP。
组件安装后，Studio 导出区提供发送和更新；Agent 可以同时使用达芬奇官方 MCP 处理剪辑、
使用主 CLI 创建和更新动效。开发安装方法、恢复方式和原生侧栏的当前限制见
[达芬奇组件说明](../../packages/bridge/davinci/README.md)。

CLI 默认使用按需下载的 CEF 运行时，可通过 `MH_CEF_RUNTIME_DIR` 指定本地目录。遇到本地 H.264 MP4 素材时，如果 CEF 未声明支持 H.264，MotionHarness 会为当前工程会话切换到兼容的 Chromium，试渲染、CLI 预览和默认导出共用这一选择。`mh open` 返回的 `renderEngineFallback` 会说明原因和来源。`mh preview --file ... --check-playback` 也会检查 H.264 兼容性。普通工程仍使用 CEF，切换不会转码素材或改写工程配置。

切换时若设置了 `MH_BROWSER_PATH`，只使用指定的浏览器。否则先尝试旧版缓存的 Chrome Headless Shell，再查找系统 Chrome、Chromium 或 Edge，仍不可用时按需下载校验过的 Headless Shell。`MH_BROWSER_AUTO_DOWNLOAD=0` 可禁止这次额外下载。`MH_RENDER_ENGINE=cef` 和 `MH_RENDER_ENGINE=chromium` 分别固定使用 CEF 和外部浏览器，`auto` 还允许在 CEF 不可用时选择系统浏览器。修改环境变量后请先保存工程，待导出完成后运行 `mh daemon stop` 再重新打开。`mh render --engine` 只覆盖本次导出。升级旧工程无需手动修改 `document.json` 或恢复记录。

`mh doctor` 的 `browser` 字段报告初始引擎、路径、来源和版本，`browser.launch.gpu` 报告 GPU 合成、光栅化和 WebGL 状态。`MH_BROWSER_ARGS` 可追加以空格分隔的 Chromium 开关（例如 `--use-angle=d3d11`），不能包含 `--headless`、`--remote-debugging-*`、`--user-data-dir`、`--mh-profile` 和 `--mh-log`。

MP4、MOV、GIF、WebP、APNG 和 PNG 序列导出用多个并行截图 worker，每个 worker 是一个独立的无头浏览器进程；
同一浏览器的多个窗口共用一个合成器，加窗口不再变快。
Chrome 报告 GPU 合成时，导出浏览器取消 60 Hz 帧率限制（每张截图不再等待约三个帧间隔），默认用 2 个 worker：
不限帧时每帧多绘制一次，第三个浏览器已开始争用 GPU。软件合成时保留限制（不限帧会反复重绘模糊、阴影等效果），
默认 worker 数约为逻辑 CPU 数的四分之一（至少 2 个）。`MH_EXPORT_FRAME_RATE_LIMIT` 设为 `on` 始终保留、`off` 始终取消、`auto`（默认）按 GPU 状态选择；
不限帧的导出截图超时后，同一 daemon 之后的导出保留限制。设置 `MH_EXPORT_WORKERS`（1–4）可指定 worker 数；
实际数量还会受 CPU 核数、帧数和输出分辨率限制（所有 worker 合计不超过两帧 4K 的像素量）。PNG 导出始终用 1 个。
导出浏览器为每个渲染进程保留最高 2 GiB 的图块预算（按需使用），等待完整合成并关闭延迟图像绘制。
如果 Chromium 仍报告图块内存不足，任务会失败并清理结果，不会将缺块画面保存为成功的成片。

导出在工程 `.mh/exports` 所在磁盘上编码，FFmpeg 解码和滤镜使用一半逻辑 CPU（2–8 个线程）。`mh render` 保存时把成品移到输出路径：
同一磁盘为重命名，其他磁盘为复制后删除缓存；Windows 上移入的文件改为继承目标文件夹的权限。Studio 导出和尚未保存的命令行导出留在 `.mh/exports`，
供本次会话下载；打开工程时只保留最近一次导出，其余导出文件和中断的编码目录被清理，性能报告保留。能估算体积的导出（MP4、ProRes MOV、WAV）开始前检查剩余空间。
`mh render` 结果的 `stats` 报告耗时、每秒帧数、截图 worker 数和编码器；加 `--performance` 另存逐帧性能报告并在结果中给出路径。
在终端中运行时，渲染进度写到 stderr。
Windows 10/11 x64 支持原生运行，并查找 LOCALAPPDATA、Program Files 下的 Chrome/Chromium。发行目标还包括 macOS（Apple Silicon 和 Intel）和 Ubuntu 24.04（x64 / Arm64）。Linux 使用系统 FFmpeg／ffprobe（`sudo apt install ffmpeg`）；ProRes 需要 FFmpeg 7 或更新版。源码构建步骤见[仓库开发说明](../../README.md#linux-源码开发)。

各发行平台统一使用 `npm install -g @motionharness/cli`，保留可选依赖。Intel Mac 使用 x64 版 Node.js。安装可使用 `--ignore-scripts`，不执行安装编译或运行时下载。macOS 和 Linux 入口通过 Node 22.15+ 的实验性 `process.execve()` 替换进程；缺少该 API 会提示升级。Windows 入口等待原生 `MotionHarness.exe`，透传输入输出及退出码。原生程序名为 `MotionHarness`／`MotionHarness.exe`，终端命令仍为 `mh`；改名前的版本可直接运行 `npm install -g @motionharness/cli@latest --include=optional` 更新。

Windows 默认将缓存、认证、守护状态分别存入 `%LOCALAPPDATA%\mh` 的用途子目录；保留现有环境变量覆盖。私有存储校验当前用户所有权、ACL 和 reparse point。终端 `mh update` 会拒绝活动会话，停止空闲守护进程，再在原生 exe 退出后安装并核验结果。

Studio 的“软件更新”入口位于工程下拉菜单右侧。有新版时直接显示醒目的“发现新版本”。
默认每 12 小时后台检查并准备正式版，支持手动检查、查看版本变更，以及“更新并重新打开”。
更新先等待所有打开页面确认保存，导出、构建、未确认的编辑或保存失败会暂缓安装。
独立更新进程保留旧安装，验证新程序和工程重开，失败时恢复旧版；工程 SDK 和锁文件保持原版本。
“所有工程会话结束后自动安装”默认关闭，启用后仅在全部会话和运行任务结束时安装。
应用内安装支持当前 Node/npm 所属的 npm 全局安装；其他安装来源显示对应更新说明。
用户级设置、缓存和恢复记录及开发检查方法见[软件更新设计](../../docs/design/software-updates.md)。

已有工程需要 `package.json` 和 `pnpm-lock.yaml`。缺少锁文件时，先在工程目录运行
`pnpm install --ignore-workspace --ignore-scripts` 安装依赖并生成锁文件，再重试 `mh open`。

## 存储与卸载

Studio 的「工程菜单 → Studio 设置 → 存储管理」显示可清理空间，可清理无用缓存或打开缓存目录。也可以运行：

- `mh cache status` 查看目录、各类缓存的逻辑字节数和预计可清理空间。硬链接或磁盘压缩会影响实际释放空间。
- `mh cache clean` 清理闲置旧版本、过期的临时文件和不再需要的更新包。正式版启动守护进程时也会在后台执行，保留当前运行资源、最近使用的一份历史运行资源、当前渲染引擎、待安装包和上一份回退备份。
- `mh cache clean --all` 关闭工程后清空受管理的缓存，包括当前运行资源和待安装包。下次使用可能需要联网重新下载渲染引擎。
- `mh uninstall` 清理缓存及更新备份，卸载当前 npm 全局安装，保留个人设置和登录信息。`mh uninstall --purge` 还会删除共享的本地设置、认证和使用统计数据。直接运行 `npm uninstall` 不会触发上述清理。

全量清理和卸载会先要求确认，非交互调用需明确传入 `--yes`。有工程或任务仍在使用时，会拒绝操作。其他安装来源请使用原包管理器卸载。
清理只处理当前配置目录中可识别的资源，保留工程、素材和导出文件。首页的「从最近列表移除」只移除记录。「移至废纸篓」会显示路径和文件大小，确认后移走整个工程目录，目录外的文件不受影响。

## 命令分层

- 工作流：`new / open / close / status / inspect / preview / render / pack / unpack`。
- 工程与编辑：`project / param / instance / list / keyframe / camera / effect / table / asset / component / history / checkpoint / batch`。
- Studio 控制：`studio sessions / studio control`。
- 运行与发现：`daemon / capabilities / describe / skill / doctor / update / cache / uninstall`。
- 可选桥接：`bridge davinci install / status / send / update / restore / uninstall`。
- MotionHarness 账户（构建启用 `auth` 时）：`auth login / auth wait / auth status / auth logout`，独立于工程和 daemon。
- 模板社区：`hub submit / hub status / hub list / hub retry / hub cancel`。正式发行包包含账户授权、Hub 投稿和 Studio 社区入口。

每一层都支持 `--help` 和相关命令示例。`mh describe "param set" <instance> <parameter>` 返回请求契约；
原有 API capability ID 仍可用于 describe。HTTP 路由和 batch operation type 不随 CLI 改名。
复杂请求统一接受 `--json '<JSON>'`、`--file request.json` 或 `--stdin`，三者互斥。
默认输出 JSON（`mh skill` 默认输出文本），`--output-format text` 输出可读文本；错误写入 stderr 并返回非零状态。

`mh new <目录>` 的精简回执用 `directory`、`config` 和 `entry` 指明可编辑文件，
保留工程类型和依赖状态，不重复输出流程命令，也不自动预览或导出。
导出目标已存在时，CLI 仍返回非零状态、保留原文件，并在错误中附上使用空闲文件名的重试命令；
重试保留工程、完整导出 JSON 和显式 `--owner`。文件名只是建议，实际导出仍检查冲突。
Windows 重试命令使用 PowerShell，只等待本次原生命令退出并保留失败状态。

用 `mh inspect --view summary` 查看工程状态，`--view instances --query <名称>` 查实例，
`--view parameters --instance <id> [--parameter <名称>]` 查保存值、源码默认值和参数约束。
完整 `mh inspect` JSON 保持不变。聚焦列表默认 100 项，`--offset/--limit` 分页并返回
`nextOffset`；同名实例保留独立 ID。`mh keyframe list --instance <id> [--parameter <名称>]`
返回 key ID、项目时间和局部时间；未过滤时仍返回完整列表。

`mh keyframe apply --json '{"operation":"scale","anchor":0.8,"factor":0.5,"keys":[...]}'`
围绕项目时间 0.8 秒将选中关键帧的时间距离缩短一半；键身份、值和 easing 保留。
`keys` 使用 list 返回的身份字段。目标时间统一计算后校验，不依赖选择顺序。
循环区间默认保留；`scaleLoopRanges: true` 要求完整选择受影响循环轨道的键。
普通 batch 按序执行、整体保存；`mh describe batch --type keyframe/edit` 查询单个子操作。
普通编辑只修改当前作品，不要求同步重写源码默认值。

`mh doctor --project <目录>` 单独列出工程实际解析的 SDK 版本、包路径和类型入口，
与 CLI 自带的 host 工具链区分；它不升级依赖，版本差异本身不等于不兼容。

`mh doctor` 还会实际检查状态目录写入、本机回环网络、Chrome 加载页面、编码器和外网可达性，
并识别 agent 沙箱（Codex 环境变量、macOS Seatbelt、Linux 用户命名空间与 seccomp、Windows 受限令牌与 AppContainer）。
沙箱在每条命令结束时结束后台进程（Linux bubblewrap 的 PID 命名空间、禁止脱离的 Windows Job）时，
预览和导出仍可用，但 daemon 和 Studio 无法保持运行，doctor 会报告。Windows 上 daemon 会请求脱离所在 Job。
`status` 为 `ready`（退出码 0）、`install-broken`（1）或 `environment-blocked`（3）；
`capabilities` 列出各项能力被哪些检查阻断；未就绪时 `next` 用一句话告诉 agent 原因和下一步（含放行办法）。
沙箱拒绝写入默认的运行时缓存或 daemon 目录且未设置覆盖变量时，本次进程改用临时目录下私有的
`mh-<uid>`（Windows 为 `%TEMP%\mh`）目录并在 stderr 说明；设置、凭据和遥测选择不会迁移。

`mh skill --list` 列出技术指南及按主题读取的命令。`--reference` 使用规范名称，
如 `pro`、`materials`、`audio`、`rendering`、`parameters`；旧名称和文件路径会报错并提示正确入口。
以下 `authoring`、`editing`、`time-remapping` 和 SDK 符号示例适用于 Pro，请在 Pro 工程目录执行；
Standard 直接读取默认指南及 `materials`、`audio`、`rendering`、`parameters` 参考。
例如 `mh skill --reference authoring --section "SVG path trim and endpoint binding"`
只读取一个小节。`mh skill --symbol TrimPath`、
`mh skill --symbol field.table` 查询工程实际安装的
SDK 类型、约束、示例与声明位置；`mh skill --symbol '*'` 列出公开符号。
普通时间调整读 `mh skill --reference editing --section "Time editing"`；符合其中适用条件时，
再读 `mh skill --reference time-remapping`，音频与标记读 `mh skill --reference audio`。

## 使用统计

新安装默认关闭使用统计。配置了统计接收服务时，可以在首次新手教程中选择是否开启。CLI 和 Standard、Pro 的本地 Studio 共用持久选择。

```sh
mh telemetry status
mh telemetry disable
mh telemetry enable
```

关闭后停止采集和后续上传，清理未发送队列，保留随机安装 ID。重启和升级不会重置选择。采集字段、Studio 设置和数据保存方式见[使用统计说明](../../docs/telemetry.md)。

## 构建时关闭登录

默认构建启用 Cargo feature `auth`。从仓库根目录构建关闭登录的版本：

```sh
pnpm release:cli --candidate --no-auth --out .tmp/mh-cli-no-auth
pnpm release:cli:npm --no-auth --out .tmp/mh-cli-no-auth-npm
# 仅构建开发用原生二进制
cargo build --locked --no-default-features --manifest-path products/cli/Cargo.toml
```

`--no-auth` 在编译时移除账户模块和全部 `mh auth` 命令，包括帮助入口、登录、等待授权、身份查询和退出。
该版本忽略已有 CLI 登录凭据，不访问认证接口或读写凭据；本地创作、预览、导出和打包继续可用。
运行时参数或环境变量不能恢复登录，需重新构建启用 `auth` 的二进制。构建报告中的 `authEnabled` 记录最终构建模式。
输出目录必须尚不存在；上面的发行包构建命令只准备产物，不执行 npm 发布。

## MotionHarness 账户授权

本地创作、预览、导出和工程打包无需登录。账户命令不需要 Node、pnpm、Chrome 或工程目录。
CLI 向 MotionHarness 后端申请设备授权，用户到 MotionHarness 网站后选择 Google／GitHub 等登录方式，
登录 MotionHarness 账户并核对验证码，再明确确认或拒绝授权。

```sh
mh auth login --no-wait           # 立即返回授权链接、验证码和到期时间
mh auth wait                     # 继续等待用户确认并保存凭据
mh auth status                   # 联网校验当前 MotionHarness 身份和凭据到期时间
mh auth logout                   # 撤销当前凭据，取消尚未完成的授权
```

`auth login` 默认先输出授权信息，再轮询到成功、拒绝或过期。Agent 可使用 `--no-wait`，
先把链接和验证码交给用户，再执行 `auth wait`。`--browser` 可打开授权页；远程机器直接使用链接。
`--name <名称>` 设置授权页和设备列表中的设备名称。中断等待保留待确认请求，
新进程可继续等待，`auth logout` 会取消它。已有有效凭据时 `auth login` 返回当前身份；
切换账户先退出，再重新发起登录，并在网站选择所需账户。

授权请求有效 10 分钟，初始轮询间隔 5 秒。CLI 处理 `authorization_pending`、`slow_down`、
`access_denied`、`expired_token`，网络故障时降低轮询频率。成功后保存 MotionHarness 专用 Bearer 凭据，
固定有效 30 天，不自动续期。第三方平台令牌留在网页登录后端，CLI 不选择第三方 Provider。

兑换只成功一次；若兑换响应丢失，继续等待收到 `invalid_grant` 或请求过期后会取消原请求并撤销可能已签发的凭据，
然后提示重新登录。取消因网络故障未确认时保留请求，可重试等待或执行 `auth logout`。

凭据和待确认请求保存在 `~/.mh/auth/`，按 MotionHarness 后端 origin 隔离；目录权限 `0700`、文件权限 `0600`。
服务器只存令牌哈希；CLI 的 stdout、stderr 不输出访问令牌或私有设备码。
所有账户命令支持 `--server <origin>`；`MH_API_BASE_URL` 可覆盖构建时配置的服务地址。源码构建没有默认账户服务器，需显式配置。
只接受 HTTPS origin，开发时允许 HTTP localhost。`MH_AUTH_DIR` 可指定绝对路径用于隔离测试。

账户页 `/account/` 展示当前账户。已授权 CLI 设备的列表和撤销入口暂时隐藏，待设备授权服务上线后开放。
网页登录退出和 CLI 凭据互相独立；CLI 退出只撤销当前凭据。
撤销因网络或服务故障未确认时，保留本机凭据并返回错误，重试 `auth logout`。
`auth status` 检测到服务端凭据已撤销或过期时清理该凭据并返回 `signed_out`。

结构化输出以 `status` 表达 `authorization_pending`、`signed_in`、`signed_out`；授权信息包含
`verificationUri`、`verificationUriComplete`、`userCode`、`expiresAt` 和 `interval`。
认证协议错误以 `{ "error": "<code>", "message": "..." }` 写入 stderr，退出码为 1；
本地文件和参数错误沿用 CLI 通用 JSON 错误格式。

## 模板社区投稿

正式发行包包含 `mh auth`、`mh hub` 以及 Studio 社区和投稿入口。`mh hub` 使用 `auth login` 保存的设备凭据。
公开模板使用本地构建产物投稿，先用 `mh pack` 得到原始 `.vmg`，再准备 Hub runtime 目录：

```sh
mh pack demo.vmg
mh hub build demo.vmg --output .tmp/hub-runtime
mh hub submit demo.vmg --artifacts .tmp/hub-runtime --title "标题" [--license MIT] [--description ...] [--attribution ...]
mh hub status <submissionId>      # 状态、构建阶段；失败时附带诊断
mh hub list                       # 我的投稿
mh hub retry <submissionId>       # 临时故障后用同一份冻结输入重试
mh hub cancel <submissionId>
```

`hub build` 在本地把 Standard 或 Pro `.vmg` 编译成包含 `manifest.json`、`cover.png` 和 `files/` 的 Hub runtime 目录。Pro 构建按项目锁文件安装依赖并禁用生命周期脚本。`submit` 计算原始 `.vmg` 与本地归档的 SHA-256。指定 `--artifacts <目录>` 时，CLI 将 `.vmg` 与目录中的 `manifest.json`、`cover.png`、`files/` 打成固定 ZIP 后直传。Cloud Project 的 `mh cloud push` 也使用同一套本地构建和归档上传路径。
上传请求只带授权中的请求头，不带 CLI 凭据。默认继续轮询，在 stderr 逐行输出阶段变化，
到 `pending_review`、`failed` 等终态（或 60 分钟）后在 stdout 输出结果和 `next` 提示；`--no-wait` 在受理后立即返回。
中断等待不会取消服务端构建。`--template <templateId>` 为自己已有的模板提交新版本。

从社区导入模板（Studio Home 或 `hub import`）时，工程的 `mh.json` 会记录来源：`"template": {"templateId", "versionId", "link", "sha256"}`。它随 Git 和 `.vmg` 一起迁移，只用于在 Studio Home 提示该模板的新版本，不影响预览和导出。此前导入的工程记录在本机 `.mh/template-origin.json`，仍会读取。
审核仍由审核员在官网完成，CLI 凭据不能审核。未登录时返回 `login_required`。

## 生命周期

`open [directory]` 返回地址后退出。正常打开或编辑命令首次成功准备工程时，自动在默认浏览器
打开或复用 Studio，一次 session 只尝试一次，不等待页面连接，新页面初始暂停。
`preview`、`render`、`render plan` 即使首次启动会话也保持后台，不打开或控制用户页面，
也不消耗后续正常命令的一次自动展示。新工程首次可运行后可用 `mh open` 展示。
自动打开按“工作轮次”计：同一轮内后续编辑、构建和导出不再弹窗，也不关闭用户页面；
用户关闭页面后，本轮内不会因后续命令自动重开。工程连续 30 分钟没有命令和 Studio 活动时本轮结束，
下次命令开启新一轮，可再自动打开一次。每轮第一个命令回执带 `studio.url`，即工程的固定 Studio 地址。
`inspect`、`preview`、`render` 结束时释放没有 Studio 页面的会话；页面在线、重连宽限期内或正在打开时保留会话。
`open --browser` 可主动重开或复用页面，并等待连接，适合需要立即控制播放的调用方。
在 macOS 上手动指定 Chrome 打开 Studio 时，可用 `open -n -a "Google Chrome" --args "$studio_url"`，其中 `studio_url` 为工程的本机地址。Chrome 会把地址交给日常使用的浏览器配置，避免系统将打开请求发给后台渲染进程。
批处理和服务器环境设置 `MH_NO_BROWSER=1` 可关闭自动打开；显式 `--browser` 仍然有效。
浏览器启动失败会提示 Studio 地址，不影响工程准备与导出，可用 `open --browser` 重试。
同一用户共享 daemon，
每个规范化工程路径对应独立 session。`status`、`daemon status`、`render status`、
`studio sessions` 不启动或续期 session。

Studio 和工程入口页面的有效心跳持续保留工程，与鼠标、键盘是否操作无关。
关闭页面或心跳失联后，且没有执行中的操作、没有保存错误时，空闲 **30 分钟**后回收整个 session 和它的常驻后台 Chrome。
Chrome 与 session 一起创建、一起关闭，不设单独休眠或按需唤醒；浏览器连接异常时关闭对应 session，由工程入口恢复。
关闭终端不影响工程；状态查询不会续期，编辑、构建、导出等实际工作结束后重新计算空闲时间。

daemon 在内存中保留已关闭工程的撤销和重做历史，重开时校验作品数据和参数契约一致后恢复。
缓存只保存历史差异及兼容性信息、素材引用，不保留 session、浏览器或构建资源；打开失败不会清除原缓存。
每份历史沿用 100 步上限，所有非活动工程共用约 **64 MiB** 的估算内存预算，超出时优先丢弃最久未使用工程的历史；活动工程不参与淘汰。
缓存不会写入作品文件；工程数据或契约不兼容、缓存被淘汰，以及 daemon 停止、崩溃或更新后，旧撤销历史结束。
作品文件和 Checkpoint 独立保存，不受缓存清除影响。`daemon status` 的 `historyCache` 显示缓存工程数、估算大小和预算。
有历史缓存时 daemon 继续保留；没有 session、有效工程页面、后台任务和历史缓存时，再空闲 **10 分钟**退出。

### 从其他机器打开 Studio

`mh open [directory]` 默认让整个 Studio 服务接受网络连接。输出的 `urls` 是完整的工程入口链接：
第一项总是本机回环地址，后续是已配置的外部域名（如有）与当前网卡上检测到的候选 IP 地址。直接复制适用于对方网络的链接；
防火墙、VPN 和路由可能影响可达性。默认使用 IP 和实际端口，未显式配置时不支持用任意主机名代替 IP。
网络模式另返回 `networkPreviewPort`，这是 Standard 工程独立预览的只读端口；如果直接通过 IP 或纯主机名访问且配置了防火墙，
需要同时允许 Studio URL 中的端口和这个预览端口。

在 NAS、服务器或反向代理后通过域名访问 Studio 时，可在启动 daemon 前配置以下环境变量：

- `MH_STUDIO_ORIGIN`：允许的外部访问地址（逗号分隔，支持多个）。填写完整 Origin（如 `https://mh.example.com`）用于反向代理，或填写纯主机名（如 `nas.local`）用于局域网/Tailscale 直连当前端口。未在白名单内的 `Host` / `X-Forwarded-Host` 一律返回 `403`。
- `MH_PREVIEW_ORIGIN`（可选）：独立预览 Origin（如 `https://mh-preview.example.com` 或 `https://mh.example.com:8444`，须与对应的 `MH_STUDIO_ORIGIN` 同协议，可反代到 Studio 主端口或 `MH_PREVIEW_PORT`）。不配置时，纯主机名直连自动使用 `<主机名>:<networkPreviewPort>`，完整 Origin 单域名反代自动降级为同域名 iframe 预览（只需配置一条反代规则即可同时使用 Pro 和 Standard 工程）。
- `MH_STUDIO_PORT` / `MH_PREVIEW_PORT`（可选）：固定 Studio 与预览监听端口，方便 NAS 防火墙、Docker 与反向代理配置。
- `MH_STUDIO_BIND`（可选）：自定义监听地址（默认全网卡）；设为 `127.0.0.1` 或 `loopback` 时仅接受本机反向代理转发，不暴露网卡端口。
- `MH_STUDIO_KEEP_ALIVE=1`（可选）：启动 daemon 时自动开启网络监听；空闲工程会话仍按 30 分钟回收以释放 Chrome 资源，但 daemon 自身不因空闲退出，便于随时通过域名进入 Studio Home。

`mh open --local-only` 对同一 daemon 的所有工程和 Studio 首页恢复仅本机访问，关闭已有的网络连接，
`urls` 只含本机地址。本机页面和工程不需要重启。再次执行不带 `--local-only` 的 `mh open`
会重新开放整个服务；未配置上述网络环境变量时，其他命令启动或复用 daemon 不会自行开启网络访问。
网络模式不增加远程认证，能到达端口或域名的人可在 Studio 中浏览、编辑和导出工程；只在可信网络使用，
暴露到公网域名时务必配合 VPN（如 Tailscale/WireGuard）或在反向代理层增加访问认证。CLI 管理仍走回环。普通网络 HTTP 不提供浏览器要求安全上下文的能力（例如某些剪贴板操作或 WebGPU）；通过 HTTPS 反向代理访问可恢复安全上下文。

工程入口格式是 `/projects/<工程名称>/<固定标识>`，临时本机执行地址为 `sessionUrl`。
名称优先使用工程标题，否则使用目录名，中文保留；重名工程由固定标识区分。重命名后页面显示新名称，旧地址仍可打开同一工程。
`mh open` 的 JSON 不再返回单独的 `url`；本机 HTTP 调用方应使用 `urls[0] + api`，或使用对应的网络链接加 `api`。
`api` 带当前会话身份，旧会话请求不能作用到重建后的工程。
工程入口记录和本机端口保存在 daemon 私有目录的 `projects.json`、`port.json`，不进入作品文件。
本地服务再次启动时复用端口，端口冲突会明确报错。工程移动、目录不可访问时，入口显示具体诊断并允许重试。
恢复页面也保留轻量本地服务，因此目录暂时不可用时，页面上的重试入口仍然有效。

Studio 切回页面、恢复联网时立即重连，持续失联会在画布中央显示「再次检测」按钮；确认无法连上本机服务时提示服务已停止。
原会话仍在则接回；已回收则按登记目录重新加载，多个页面复用同一工程会话。自动恢复有重试上限，
不重放结果不明的修改。页面重开时尽量恢复播放位置、选中图层和视图，不自动恢复播放。
本地服务被手动停止或崩溃后，浏览器不能自行启动原生进程，需先重新启动 MotionHarness；本次不注册系统启动协议。

回收释放运行资源、保留磁盘工程和稳定入口；下次工程操作会重新加载。

`close [directory]` 提前关闭工程，遇到执行中的请求、构建、导出或保存失败时拒绝；
仍打开的 Studio 页面会按恢复流程重新打开工程，需要保持关闭时先关闭页面。
创作完成后保留用户的 Studio，不把 `close` 或 `daemon stop` 当作常规收尾；
它们用于明确要求关闭或排障。临时渲染页面由 MotionHarness 自行清理。
`daemon stop` 显式停止全部工程与任务，并清除内存历史缓存。持久化的作品和
Checkpoint 保留。需要可恢复节点时使用 `checkpoint create <label>`。

## 保存与交付

源码直接编辑；`param set / instance timing / keyframe / list / project settings / asset`
修改数据。`batch` 原子提交。`preview` 返回指定时间 PNG；`render` 按扩展名输出单帧、视频、动图、序列或混音，固定开始时的版本，期间仍可编辑和预览。
`render plan / status / cancel` 查看采样计划、进度和取消。`history undo / redo` 操作 Studio
用户编辑历史；`checkpoint create / restore` 保存与恢复源码、数据和原件，独立于 Git。
`pack` 保存当前工作（包括错误源码），不包含历史；`unpack` 到新目录并按锁文件准备依赖。

`mh preview` 等待当前源码构建并激活，捕获完整帧、保存输出后才返回，无需在源码修改后添加 sleep。
编译错误、待迁移契约或数据冲突直接返回诊断，不返回旧源码的画面。
`mh preview --times '[0.4,2.15,3.5,4]' --contact-sheet` 用同一浏览器依次生成
1–32 个指定时刻的完整帧及带时间标注的拼图；默认在工程 `.tmp/previews/<run-id>` 创建独立输出目录。
`--output-dir <目录>` 指定目录并拒绝覆盖同名产物，`--columns <1–8>` 调整拼图列数。
`manifest.json` 记录统一版本、每帧回执及完成状态；失败时保留部分产物，stderr 包含根因、
错误码、manifest 路径和使用新目录的重试命令。`.tmp` 不进入源码快照、Checkpoint 或工程包。
连续运动、转场或混音需要进一步检查时，用 `render --json` 生成受影响区间的短片或 WAV，
交给支持视频／音频输入的工具在后台读取。原素材及生成文件均可用 `preview --file` 检查，
不会启动工程或用户页面。帧序列、短片和混音沿用同一工程时间与渲染／音频语义；
后台检查本身不改变用户的播放、游标或视图，也不通过用户扬声器自动播放。
按实际证据分别说明已生成预览、已查看画面、已分析音轨和已试听；命令成功、元数据、
静帧或非零电平均不能单独证明连续动效和听感已检查。工具不支持视频／音频输入时，
明确保留相应未验证项，不能自动转为控制用户页面。

`studio seek/play/pause/control` 操作用户的真实页面，仅用于用户要求的观看、交互或
Studio 播放问题排查。后台标签页可能暂停画面更新，不作为常规验收环境。
诊断结束或失败后，只停止自己在同一页面启动、且尚未被用户接管的测试播放；
用户原本正在播放或明确要求观看时，不在 Agent 收尾阶段替用户暂停。
后台导出任务结束会回收专属浏览器，成功抽帧页面最多复用至空闲 60 秒，失败页面及时回收；
仅取消自己仍持有的导出任务并等待终态，不用关闭工程、页面或 daemon 清理验收资源。

旧 `init/dev`、旧的归档 `open` 语法和扁平编辑命令已替换，不保留歧义别名。
不支持旧 custom-node、MHC、agent relay 或独立 build/render-worker 命令。

开发：`pnpm --filter @motionharness/cli build:native`；常规测试：`pnpm --filter @motionharness/cli test`。
发行候选：`pnpm release:cli --candidate --out .tmp/mh-candidate`。候选内含本次 SDK tarball，
新工程将其复制到 vendor/；正式构建使用本地工作区 SDK，无需先发布 SDK。正式版用户安装新工程依赖时仍从 npm 获取对应 SDK。候选构建不发布 npm。

## AI 标记与完成确认

`mh marker list` 返回时间、对象及无定位标记、稳定目标、当前进度、`requestVersion` 和本机 `markerAgentDecides`。`mh marker edit` 支持对象备注、画面锚点与解决后保留／删除策略。处理备注对应的修改并验证后，用 `mh marker complete --json '{"completions":[{"id":"MARKER_ID","requestVersion":3}]}'` 明确确认；版本来自实际读取结果，示例值 3 不可直接套用。未完成且这轮需要停下时，有值得留下的新进展再用 `mh marker edit --json '{"operation":"progress","id":"MARKER_ID","requestVersion":3,"summary":"已完成标题，片尾待验证"}'` 留下批注。完成和删除使用同一套共享内核规则，无需外部聊天客户端回调。

画面标记带有 `anchor`，Agent 优先依据工程时间、全局画布位置和备注，并查看对应帧确定修改内容。自动命中的 `target` 及其上下文只作辅助参考，顶层蒙版或容器可能成为命中对象；无画面锚点、直接指向对象、组件、参数或时间通道的标记仍以明确目标为准。此规则不增加蒙版检测或自动重新绑定。

`timeSpace` 支持 `project`（工程秒）、`source`（素材原件秒）、`object`（无时间对象备注）和 `none`（无定位备注）；对象备注必须提供 `target`，不保存时间、素材源或画面锚点字段。`context` 是创建或重新关联时的信息，`targetInfo` 是当前保存的信息，不等于对应帧计算后的值；目标失效时保留备注并报告 `targetStatus=missing`。列表顶层的 `revision/buildId` 不能代替标记的 `requestVersion`。

普通 `onResolve=delete` 标记在确认完成后照常删除，即使待处理时写过批注。会删除的标记无需传 `summary`；会保留的标记仅在结果值得回看时附上简短说明。开启 `markerAgentDecides` 后，原本自动删除的普通标记才改由 Agent 判断：通常用 `decision:"keep"`；全部验证且无需回看才用 `decision:"delete"`。未传选择时保留。用户指定保留和特殊请求仍按各自的规则。要求变化后应重新读取并处理新要求，不能只换新版本号重试；完成记录表示 Agent 确认，不代表用户验收，Studio 备注浮窗的“完成”仅保存备注。

随 CLI 提供的完整流程可通过 `mh skill --reference audio --section "Reading and editing markers"` 读取；请求契约通过 `mh describe "marker edit"` 查询。仓库内完整字段、例子及行为见[AI 标记接口](../../docs/architecture/audio-and-time.md#ai-标记接口)。
