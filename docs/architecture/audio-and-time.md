# 声音、时间曲线与标记

本文说明共享时间映射、声音、分段变速和时间标记的公开语义。

## 时间关系

工程只有一个秒制主时钟。每个实例（包括根内容组）按以下顺序计算：

```text
u = 父级内容秒数 - timing.start + timing.offset
内容秒数 = timeRemap(u)；未设置时等于 u
素材秒数 = 媒体参数(内容秒数)
```

实例窗口在父级内容时间中判断；内部参数、`useTime()` 和子实例读取映射后的内容时间。摄影机保留独立工程时钟。映射关键帧横轴是 `u`，纵轴是内容秒数，首尾以外保持边界值；普通动画关键帧仍保存内容秒数。所有结果可直接随机定位，无需从头播放。

- 移动：只移动 `timing.start`，内部曲线不变。
- 裁剪开头：同时改变 start 和 offset，保持原内容在父级时刻的位置；结尾裁剪只改变 duration。
- 拉伸：`mh time stretch` 使用正数 factor，同时伸缩窗口时长和映射关键帧的输入时间，保留内容关键帧和映射值。根组拉伸会同时改变工程时长，根组起点与显式窗口时长也按相同比例缩放，内容偏移保持不变。淡化长度仍是显式片段秒数。
- 分段：先复制片段，再手动裁剪两份的头尾；复制会为实例、关键帧和附属源标记生成新 ID。
- 帧吸附：属于显式界面选项；保存的秒数不会因更改 FPS 被改写。
- Stagger 的 start/step 使用父级内容秒数。不同父时钟下不能将其视为工程间距。

工程时间中一个源关键帧可出现多次或覆盖冻结区间。`keyframe list` 返回 localTime 和 occurrences；不能唯一定位时 time 为 null。工程变换应给出 occurrenceTime；局部编辑使用 `timeSpace: "local"`。时间通道使用 `channel: "time-remap"`，不填写 parameter。Studio 统一显示工程时间投影，关键帧在移动、裁剪和变速后继续沿同一标尺编辑，不提供独立的内容时间编辑模式。工程根容器不作为图层显示，工程参数只在全局设置中调整；界面不提供工程根容器的变速入口。

```sh
mh time remap --json '{"instanceId":"INSTANCE","remap":{"keyframes":[{"time":0,"value":0},{"time":1,"value":2},{"time":2,"value":2},{"time":3,"value":0}]}}'
mh time stretch --json '{"instanceId":"INSTANCE","factor":1.5}'
mh time remap --json '{"instanceId":"INSTANCE","remap":null}'
```

## 分段速度

`mh time retime` 与 Core 的 `retimeCompositionTime` 使用同一原子操作。`ensure` 幂等创建片段边界；`add` 用工程秒数点击插点，或显式传入 `timeSpace: "local"` 使用映射前输入秒数。`move`、`remove` 使用源 `keyframeId`。移动速度点改变前一段时长，后续点与片段尾部整体顺移，后续区间速度不变。首尾边界也可移动；未初始化曲线可通过 `boundary: "start" | "end"` 指定边界。起点移动改变第一段及片段起点，后续区间保持原工程位置。边界不能删除。`reset` 将当前素材范围恢复为正向 100%，同步调整片段时长，裁剪范围外的普通关键帧仍可投影编辑。父级曲线倒放、折返或冻结时，工程点击位置先按父级时钟正向换算，不猜测反函数分支。

`speed` 的 `percent` 是该段内容秒数除以输入秒数的平均速度乘 100；使用同向非零值。它改变该段输入长度、平移后续输入锚点并调整所属片段时长，保留内容值、参数关键帧及独立片段。零平均速度的段通过移动速度点或编辑曲线调整。根组工程终点随同一分段变换移动；其余片段受父窗口裁切，不扩改父组或同级布局。`easing` 修改起点的出段缓动；`speed` 与 `easing` 省略 keyframeId 时作用于片段首段。声明 `editableTiming: false` 的实例禁止编辑时间窗口、内部时间曲线和变速；链接声音沿用视频时钟。

```sh
mh time retime --json '{"instanceId":"INSTANCE","operation":"add","time":1.5}'
mh time retime --json '{"instanceId":"INSTANCE","operation":"speed","keyframeId":"POINT","percent":50}'
mh time retime --json '{"instanceId":"INSTANCE","operation":"easing","keyframeId":"POINT","easing":"sine-in-out"}'
```

曲线仍只保存在 timeRemap 中。线性和阶跃插点保持原表示；其他缓动使用原生 `curveSlice: {easing, from, to, scale}` 保存原函数子段相对当前端点弦线的偏差，包括两端同值但内部超调的子段，不转成密集采样。显式修改关键帧 value 清除左右关联 slice；修改 easing 清除该点出段 slice；移动点、分段调速和复制粘贴保留它。SDK 求值、Rust 求值和投影使用同一数学定义。

只有实际保存 curveSlice 的文档升为 v3，旧 v1/v2 文档继续可读；后续编辑和迁移保留版本。工程包容器版本不变，v3 数据按原样打包。Core 的 `compositionRetimeModel` 是只读派生视图，返回工程出现位置、平均百分比、恒速状态、源点身份及不可编辑原因；界面不保存第二份速度状态。

## 原件与声音实例

画布自由文本复用声音的实例、时间和编辑保存机制；视觉挂载边界及旧声音数据兼容见[画布自由文本](canvas-elements.md)。

声音原件沿用哈希引用、素材库、收藏和打包机制。重复引用同一原件不复制素材。原生声音通过实例的 sounds 归属加入任意内容组，Studio 添加声音不要求修改根 React 文件。图层的保存可见性同时控制所属子树的画面与声音：隐藏任一祖先组后，组内声音和视频原声均不参与预览与导出，也不准备解码或保调处理。重新显示组时恢复原有声音设置，不改写静音参数或关键帧。已分离的视频原声遵循其当前所属组的可见性；图层排列不改变声音。

作者也可使用公开 SDK 的 `defineAudioComponent({id, asset})`，通过普通组件字段声明旁白。声音组件本身不绘制画面；可编辑画面需要在同次创作中声明自己的实例和参数。完整的声画组合例子随 [SDK README](../../products/sdk/README.md#audio-driven-editable-scenes) 分发。

## 根据音频创建可编辑动画

Agent 根据音频或用户给出的时间点安排画面，首次写源码时就声明需要独立选择、改内容、换素材或调时间的对象。普通 React/CSS 继续负责内部绘制和布局。Studio 读取已有编辑结构，不在打开时猜测任意 JSX 应当怎样拆层。

默认保留原声音节奏，画面组和旁白各自独立。配乐、配音和音效引用完整原件，用片段的 start、offset（入点）与 duration 选取所用段落，不预先用外部工具裁剪、拼接或混成新文件，使用户在 Studio 中仍可延长片段或调整入点；过渡使用重叠片段与淡入淡出。对语句或拍点的响应优先调整画面实例窗口、普通关键帧与开放的时间参数；时间重映射的适用场景见 [Agent 时间编辑指南](../../products/cli/skills/mh-author/pro/references/editing.md#time-editing)。共同变速只作用于用户选择的时间组；为调整一个画面事件而修改根时间曲线，会连带改变声音。

[随 CLI 分发的示例源码](../../products/cli/skills/mh-author/pro/assets/narrated-scene.tsx) 提供标题、两个语句实例、进度条和时间读数，各自有基础变换及相应内容参数。声音通过原生入口添加到根组，与画面组并列。完整创建步骤见 [创作指引](../../products/cli/skills/mh-author/pro/references/audio.md#audio-driven-creation)。示例的时长和分句点是输入值，不是内置分析结果。

现有 `inspect` 的实例、参数与关键帧查询用于读回实际生成的编辑结构。它们不评判作品质量，也不要求固定图层数。缺少音频分析能力时提示限制，仍可用已知文本与时长完成获授权的可编辑画面。

## 声音编辑

原生操作通过 `mh audio edit`：add（ownerId、asset，可选 start/duration/timeSpace/stream/name）、duplicate/remove（instanceId）、reparent（instanceId、ownerId、preserve）。`preserve: "content"` 保留局部时间；`"project"` 目前仅支持未重映射父级之间的等速平移。非单调父级不能被一个固定偏移无损替代，需明确编辑时间曲线。

独立声音更换原件时，共享编辑内核将音轨编号重置为 0；参数编辑、Studio 替换和素材库替换遵循相同规则。重新选择同一个原件会保留当前音轨。绑定视频的原声继续保留各自选择的音轨。

单声道采用等功率声像，立体声采用 balance；中心保持原有双声道。音量关键帧在 dB 域插值，再转线性增益；有限负 dB 不等于绝对静音，需要完全关闭时使用 muted。声像范围 -1 到 1。淡入和淡出在映射前片段秒数中计算，并与音量增益相乘。裁剪重新以片段边缘淡化；旧工程中保存的淡化窗口继续兼容。混音不自动标准化或加限制器。

作品静音会保存并影响导出；独奏、监听音量及电平是会话试听状态。播放跟随 AudioContext，视觉落后时丢弃过期帧，仍整帧呈现。暂停、定位、编辑、撤销和热更新使旧计划失效；设备中断保留播放位置，用户重新播放时重建调度。

## 变速与视频原声

`resample` 按实际素材时间逐样本重采样，支持正向、倒放、非线性曲线、嵌套和既有媒体循环；速度改变也改变音高。冻结输出静音；越出原件范围输出静音。视频保持原有 `startFrom + playbackRate * 内容时间`、hold/holdAt、loop 语义；共享时间曲线先应用，媒体参数后应用。

`preserve` 使用 SoundTouchJS。当前支持正向、分段线性素材时间和静音冻结，按需处理固定源时钟块，预览与导出共用结果；逆向、非线性变化、循环素材、循环素材参数轨道和未烘焙的计算素材时间会明确报告不支持。计算音量和声像不受这一限制。不会在失败时静默切换成改变音高的模式。单次保调任务在分配前检查临时处理预算，超出预算会明确提示提高速度或选择随速度改变模式；缓存仅保留裁剪后的 PCM，不保留分析窗口的 padding。

视频默认无声，DOM Video 始终静音。`link-video` 显式启用某个 video binding 实例的音频流；声音继承同一视频时钟和窗口。`unlink-video` 复制媒体参数/轨道、窗口和曲线到共同父组，使声音独立编辑。根组件自身是共享内容时钟，当前不支持直接分离根视频；应将视频放在一个子实例中。未声明 video binding 的自定义 JSX 视频需要先在组件契约中声明绑定；不能根据 DOM 猜测媒体时间。

链接声音的独立裁剪和归组需要先分离。在 Pro 时间线上拖动链接声音的片段，编辑的是所属视频的时间窗口：整体拖动移动视频，拖动两端按指针位移裁剪视频的对应端，声音随视频时钟跟随。所属视频行可见时高亮该视频片段，不可见时在标尺下方显示一条覆盖视频时间范围的提示带；视频为根组件或其时间由创作代码固定（`editableTiming:false`）时不能拖动，片段提示会说明原因。替换视频原件同步链接声音的引用；源标记保留旧素材版本并标为 stale。单独的视频声音也可以从素材中心添加，明确选择 stream，不产生新的同内容音频原件。

## AI 标记接口

用户可以用 AI 标记精确指出要修改的时刻或片段，并在备注中直接描述修改要求。Agent 通过 `marker list` 读取标记的位置、类型、`notes` 与 `attachments`，再执行对应的动画编辑；备注提示不会作为默认内容写入数据。

`attachments` 保存有序的 `MarkerAttachment` 数组（原有媒体引用或 `{$asset,kind:'file',name}`），序号从 1 开始；`null` 清空，省略保持原值。原件使用工程内容哈希存储，随标注、撤销历史及打包保留，不加入动画运行时资源准备。支持任意文件，每条最多 6 个附件，每个上传文件最多 10 MiB。`markers` 请求可以附带 `attachmentUploads=[{reference,base64}]`，同一次编辑导入原件后提交文字和引用；编码不进入文档、撤销数据或 Hook。只检查数量、上传大小、引用结构和内容哈希；类型识别用于展示，未知类型作为普通文件，图片解码失败也不阻止保存。浏览器保留普通文本框，上方图片显示缩略图并可悬停预览，其他文件显示图标、文件名与大小。普通文件的大小从资源元数据读取，不调用媒体解码器。

`attachments` 仅包含用户通过选择文件、粘贴或拖入主动添加的附件。自动截取的标记画面单独保存在 `screenshot` 图片原件引用中，作为隐藏的 Agent 上下文，不显示缩略图、附件数量或准备附件提示，也不占用 6 个用户附件的额度。截图使用相同的原件上传与保留链路，随标注、撤销历史及打包保留，不加入动画运行时资源。历史附件没有记录截图来源，因此保持原有附件，不按文件名猜测；用户主动上传的同名图片仍是普通附件。

`marker list` 与 Hook 为有附件的标记派生 `attachmentFiles=[{attachment,path}]`，序号仅对应用户的 `attachments`；为截图单独派生 `screenshotFile` 路径。Agent 使用看图工具读取截图与图片附件，其他文件使用适合的读取工具。路径按当前工程根目录生成，不持久化、不参与请求哈希，打包重开后按新位置生成；截图引用与用户附件一起参与请求版本和快照哈希。界面不追踪文件读取回执。

安装后的 Agent 可通过 `mh skill --reference audio --section "Reading and editing markers"` 读取标记及完成确认流程，通过 `mh describe "marker edit"` 查询写入契约。CLI 列表顶层的 `revision/buildId` 表示当前工程版本，完成确认使用每条标记的 `requestVersion`，两者不能互换。

AI 标记支持工程时间、素材源时间、对象备注与无定位备注。`timeSpace=none` 不含时间、对象、画面锚点或自动截图，只出现在修改单，可添加用户附件。`timeSpace=object` 必须提供 `target`，不保存 `start/end/source/anchor`，也不投影到时间线。`target` 使用稳定的实例 ID、组件定义 ID 或参数引用；参数引用可包含效果 ID 与参数名，或数据表的内部 `rowId` 与 `column`。时间与速度使用 `target={kind:"timing",instanceId,channel:"timing"|"time-remap"}`，直接读取原生片段时间或时间曲线，不伪装为创作参数。组件定义标记明确影响共享定义，单个实例标记不自动扩大范围。目标删除后，对象备注仍保留，列表返回 `targetStatus=missing`，不根据名称猜测新目标。

`timeSpace=project` 标记可带 `anchor={x,y}`，单位是画面内部像素，箭头尖端表示该位置。监视器创建时使用已呈现帧并暂停播放；关联对象默认不勾选，命中候选只保留在本地编辑草稿中，用户勾选后才写入 `target/context`，未关联时列表也不输出 `targetInfo`。离开关联帧隐藏，返回该帧重新显示；时间线展示同一条记录：有实例目标的标记位于对应素材／图层行，未绑定实例、绑定工程根容器、目标行被隐藏或目标已删除时位于全局时间尺，恢复目标行后返回对应行。展示位置变化不修改保存的目标、备注或时间。侧边图层列表不展示标记旗标，仍可添加对象备注。显示开关只改变当前视图，不删除标记或影响 Agent 读取。标记属于编辑器注释，不出现在导出画面中。

共享内核在添加或重新关联目标时保存只读的 `context`，包含当时的名称、相关原始值、字段定义和文档版本。列表另外返回实时解析的 `targetInfo`，供 Agent 对照原始信息与当前内容；原始信息中的素材引用继续保留，不被未使用素材清理误删，也不加入动画运行时的素材准备。

上下文中的值是保存的数据，不一定是标记对应帧计算后的参数值；画面效果需要查看该帧。`targetStatus/targetError` 表示目标是否有效，`stale` 表示源素材是否变化，`projectionError` 表示时间投影失败，不能用其中一个状态代替其他检查。

对带 `anchor` 的画面标记，Agent 优先依据工程时间、全局画布位置和备注理解要求，再查看对应帧及源码确定修改对象。坐标原点是画面左上角，单位是工程画布像素，可结合 `document.settings.width/height` 计算相对位置；坐标不属于命中对象的局部空间。`target`、`context` 和 `targetInfo` 仅为辅助参考，自动命中顶层蒙版或容器时不应覆盖位置与备注。宿主保留现有绑定，不增加蒙版检测或自动纠正。无画面锚点、直接指向对象、组件、参数或时间通道的标记，仍以明确绑定的目标为主要依据。

完成确认独立于创建来源：Agent 实际修改并验证后调用 `marker complete`，提供读取到的标记 ID 与 `requestVersion`。默认保留标记，Studio 显示小钩和“Agent 已修改”。本机 Agent 留删开关关闭时，`onResolve=delete` 在确认成功时原子删除，支持撤销；开启后，原自动删除的普通标记默认留下完成批注。备注、附件、目标、锚点或时间要求改变，以及用户重新设为待处理时，请求版本更新，旧确认被拒绝；无关动画编辑、颜色或全局类型改名不使原确认失效。点击编辑浮窗的“完成”只保存备注，不代表 Agent 已解决。

```sh
mh marker edit --json '{"operation":"upsert","markers":[{"id":"title-request","timeSpace":"object","target":{"kind":"parameter","instanceId":"INSTANCE_ID","parameter":"title"},"label":"修改标题","notes":"把标题改为新文案","onResolve":"keep"}]}'
mh marker list
# 实际编辑并验证后，使用上一步读到的 requestVersion；下面的 3 仅为示例。
mh marker complete --json '{"completions":[{"id":"title-request","requestVersion":3,"summary":"已修改标题并验证画面"}]}'
```

用户在固定浮窗选择“AI 解决后自动删除”时，保存策略并关闭，不立即删除。管理列表提供多选删除、来源与完成状态筛选，以及批量设置解决后删除或保留。细化交互见[统一 AI 标记系统](../design/ai-markers.md)。

未完成的标记继续待处理。需要暂停或交接且有值得留下的新进展时，使用 `mh marker edit --json '{"operation":"progress","id":"title-request","requestVersion":3,"summary":"已经改完开头，片尾待检查"}'`。进度独立于用户备注，替换上一条 Agent 批注，标记保持待处理。完成时照常执行所设的保留或删除规则；留过进度不改变默认删除。会删除的标记省略 `summary`；会保留且结果值得回看时再附一句说明。仅当 `markerAgentDecides` 开启时，原会自动删除的普通标记才由 Agent 选择。使用 `decision:"keep"` 保留；已验证全部要求、无需回看才指定 `decision:"delete"`。完成状态表示 Agent 已确认执行和验证，不代表用户已经验收。

原生 CLI 新建标记时，未显式指定 `origin` 的标记自动记为 `agent`。Studio 用半高的标记和“Agent 创建”标签区分这些标记，只缩短上半部分，保持尖端形状。用户编辑名称、备注、时间或颜色，或拖动标记后，来源转为 `user`，恢复完整高度；只查看或全局重命名颜色类型不会改变来源。来源随工程保存，撤销会一起恢复。其他自定义 `origin` 值仍保留其原有含义。

`mh audio context [--instance SOUND_ID]` 提供片段、通过 ID 引用的共享 clocks 时间路径、窗口出现位置、音频流元数据、原件访问 URL、已有标记和稳定 analysis.code 提示。clocks 仅保留时间及媒体时钟字段。访问 URL 仅在本地会话运行时有效。

Agent 根据音乐安排动画时，默认只为计划中的场景切换、重点动作，以及经试听或分析确认的显著音乐变化或强调点创建标记。BPM 网格、小节首拍和检测到的起音仅作为候选；BPM 与整体相位估计不足以判断强重音或音乐段落变化。先确定画面事件，再选择合适的音乐位置；密集分析数据与工程标记分开保存，不能用每隔固定拍数取一点或标记数量上限代替筛选。

Agent 新增标记应按用途命名，例如“标题出现”“高潮进入”，必要时在 notes 中说明音乐依据或对应动作，并将估计时间注明为估计值。新增前读取已有标记，复用用途与出现位置相同的点；用户已有标记的清理按任务要求执行。只有用户明确要求逐拍标注或完整节拍网格时，才在指定范围按要求的密度生成，此时可以用拍号命名。局部打点演示只适用于该段，普通“根据音乐卡点”请求不代表需要整片拍点网格。

```sh
mh audio context
mh marker list --instance SOUND_ID
mh marker edit --json '{"operation":"upsert","types":{"#cf7772":"旁白"},"markers":[{"id":"word-1","timeSpace":"source","source":{"instanceId":"SOUND_ID","asset":{"$asset":"HASH","kind":"audio","name":"voice.wav"},"stream":0,"duration":3},"start":0.32,"end":0.91,"label":"把想法","color":"#cf7772","origin":"agent"}]}'
mh instance timing VISUAL_ID --time 0.32 --edge start --timeSpace project
```

标记还支持工程时间 timeSpace=project；end 可省略成为点标记。label 可以为空；notes 保存备注，color 使用 #RRGGBB。工程 markerTypes 保存颜色对应的类型名称，marker list 返回解析后的 kind 及 types。颜色没有预设含义，修改某颜色的类型会影响工程中所有同色标记。kind 只在列表中从色表派生，写入时使用 color 和 types。origin 不限定内容含义。upsert 按 ID 增量修改，缺省字段保留，显式 null 清除可选字段；删除或 replace 必须列出目标 IDs。复制附属源标记会生成新 ID，并保留 lineageId。来自云端审阅评论的标记带 cloud（commentId 与 buildNumber），用于按评论幂等拉取和回报处理结果；时间、画面锚点和 notes 仍是普通字段，显式 null 可清除 cloud。源标记引用旧原件，防止被未使用素材清理误删。

源标记读取静态素材起点/速率/定格/循环，并完整投影共享时间曲线（含倒放、重复、冻结及半开循环边界）。旧工程若把 startFrom/playbackRate 等素材时间参数做成动画或计算属性，源标记返回明确 projectionError；可改用共享时间曲线或工程标记。波形和声音仍按这些实际参数求值，不会把错误标记用于对齐。

标记界面仅编辑注释，不提供动画对齐操作。Agent 先读取标记与 `studio sessions` 的 `state.selection.markers`，再用通用片段时间或关键帧编辑安排动画。`instance timing --time T --edge start|end --timeSpace project|parent` 将单个片段边缘定位到显式时刻，保留内容关键帧和时间曲线；父时间的 end 定位需明确 duration。工程定位由共享内核核验实际投影，不猜测冻结或倒放边缘。多对象使用普通 batch。标记以后改变不会自动重排画面。

MotionHarness 不分析旁白、不寻找音乐拍点，不安装识别模型或分析环境。由 Agent 决定是否及如何分析；缺少能力时显示提示，导入、播放、手工标记与导出仍正常工作。

## 保存与输出

新增数据使用 document version 2；旧版读取器会拒绝，避免静默丢失时间曲线或声音。旧版无新增字段的工程继续按原规则读取。SDK 与 CLI 必须使用相配版本，开发候选包使用内置 vendor SDK，不能与既有同版本公开 npm 包混装。

Studio 修改进入当前会话的撤销/重做；CLI 的 Agent 修改沿用既有历史模型，不加入普通撤销栈，使用 Checkpoint 保存和恢复。所有数据参与正常保存、Checkpoint 和 `.vmg` 打包重开。

视频导出从固定快照离线混音，通过 Mediabunny AAC 扩展编码和 MP4 封装，处理编码延迟、尾部填充及 roll recovery；不录制系统扬声器。无声音工程保持视频轨导出。目标输入 WAV、MP3、M4A/AAC，单声道和双声道；实际容器和编码分别检查。格式与环境的实测结果见实施记录，未知编码不能仅靠扩展名判定可用。

`editableTiming: false` 同时禁止时间窗口、时间曲线及变速编辑；摄影机始终使用独立工程时钟。

声音 add.asset 与标记 source.asset 可使用完整引用或已导入原件的 hash。audio add.start 的 timeSpace 默认为 parent，也支持由内核换算的 project；duration 始终使用父级内容秒。

声音不提供独立 split 操作。使用 duplicate 复制声音，再按普通片段时间窗口裁剪两份的头尾；旧工程的 fadeWindow 数据继续可读。


## Studio 中的音频布局与 Standard 编辑

Pro 时间线将画面对象与音频分区，共享时间刻度、播放头、缩放和横向滚动。
音频按真实直接父级显示收纳组，工程直属声音显示在“工程音频”。每个收纳组占一块，组名显示在左侧标题栏并覆盖该组全部显示行，不另设组标题栏；组内声音被选中时组名显示选中角标。同组内的显示行
沿用 [Standard 与 Pro 共用的稳定布局](../design/audio-layout.md)：片段在编辑、删除和
重新打开后保持原行，上下拖动片段换行，“整理音频”重新排布。组折叠仅影响显示。视频原声仍绑定原视频；不生成第二份
成员关系或混音轨道。每个声音仍有自己的静音、独奏、属性和关键帧入口。

片段主体沿用共享时间编辑；名称拖动沿用同组排序。显式拖到左侧其他组名或使用
“更改所属组…”时，统一调用现有 `audio reparent`，固定保留工程时间位置。
界面先用相同内核命令检查目标；代码定义、视频绑定或不能安全换算的父时间关系
显示禁用原因。普通画面对象不因此获得跨组移动能力。操作结束后再整理显示行。

Standard 使用 `mh.json.audio` 的已有引用。`audio/config`（CLI `audio config`）
只编辑选中索引的时间、源偏移、时长、音量和淡入淡出，移动保持源偏移和长度，
裁剪保持源速率。宿主在同一个可恢复事务中写回 `mh.json` 与文档快照，并重建
预览和导出共用的音频配置。会话撤销、重做和历史恢复同样写回正式配置。
删除请求与取消流程见 [Agent 标记协议](agent-marker-hooks.md#standard-音频引用删除)。

Standard 音频在 Studio 中共用一个编辑锁，默认锁定。有音频时，时间线控制栏始终显示
“锁头＋音频控制”：锁头统一解锁或锁定所有音频，不依赖当前选区；未选中音频时仅禁用
文字按钮，选中后可打开该引用的独立参数面板。锁定时可查看参数，不能移动、裁剪、修改
参数或请求删除。点击时间线空白处会清除音频选区，不改变锁定状态。解锁状态只保留于
当前工作区会话，不写入作品或影响混音输出。

Standard 的裁剪和时间线读取 Core 中同一份区间：配置时长用于保留作者设置的尾部，非循环素材的可播放区间截止于原件末尾。波形与混音使用同一套源时间、循环和增益计算；静音只影响播放与输出，界面仍显示波形。

播放范围结合素材实际长度、源裁剪、循环及原有时间映射计算；不会把无显式时长的
短音效延伸到工程末尾。波形沿用有容量上限的源峰值缓存、任务队列及释放机制，
仅绘制可见部分。Standard 的配置构建更换 URL 时，带内容指纹的同一原件复用峰值；
播放头更新不重建波形数据。任意代码定义的媒体参数使用实际播放时钟求值，不为
界面自动拆分源码或补充编辑声明。
