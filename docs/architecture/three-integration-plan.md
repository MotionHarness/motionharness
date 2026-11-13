# Three.js / React Three Fiber 集成计划

状态：实现与验收跟踪。公开接口和当前边界以 SDK README 为准；验收记录仅在本地 `.tmp/` 目录保存。

实现中确认的调整：增加 `materialColor()` 将 MotionHarness 八位颜色和 alpha 转成普通 Three 材质属性；保持标准 R3F uniforms 更新语义；显式嵌套 Suspense fallback 作为作者内容；首期不连接 pointer/raycast 事件。ThreeCanvas 的 R3F clock 对应画布时间，嵌套实例仍用 MotionHarness `useTime()` 获取自身局部时间。

目标：Agent 使用熟悉的 React Three Fiber（R3F）表达场景，以现有 MotionHarness 参数和秒制时间创作。SDK 官方适配层与 runtime 承担调度、帧准备和资源生命周期。先集成功能，再添加 `examples/green-lantern`，最后验证预览、编辑、导出和打包重开。

## 1. 作者只需要一个新的场景边界

新增 `@motionharness/sdk/three`，暂定导出 `ThreeCanvas`。它承载标准 R3F JSX；`mesh`、`group`、几何体、材质、灯光、相机及 Three.js 对象保持原语义。作者继续从 `@react-three/fiber` 导入其 Hooks，不建立一套 MotionHarness 的 Mesh、Material 或 Light 别名。

```tsx
import { useTime } from '@motionharness/sdk';
import { ThreeCanvas } from '@motionharness/sdk/three';

function EnergyRing({ speed, energy }: { speed: number; energy: number }) {
  const time = useTime();
  return (
    <mesh rotation={[Math.PI / 2, 0, time * speed]}>
      <torusGeometry args={[1, 0.16, 24, 96]} />
      <meshStandardMaterial color="#143b20" emissive="#36ff79"
        emissiveIntensity={energy} metalness={0.8} roughness={0.25} />
    </mesh>
  );
}

// 示意接口；尺寸为逻辑像素，3D 位置为 Three.js 世界坐标，角度为弧度。
<ThreeCanvas width={960} height={540} camera={{ position: [0, 0, 5] }}>
  <ambientLight intensity={0.4} />
  <directionalLight position={[3, 4, 5]} intensity={2} />
  <EnergyRing speed={0.5} energy={2} />
</ThreeCanvas>
```

不要求作者调用 `advance`、等待 React 提交、同步帧版本或恢复 WebGL。示例中的显式尺寸方便独立复用；省略尺寸时拟按当前作品尺寸确定，响应式父容器尺寸不作为首期隐式规则。

`ThreeCanvas` 保留标准相机、阴影、色彩/色调映射等有明确用途的配置。调度、DPR、实际渲染目标与 renderer 所有权由宿主管理：在类型上排除会破坏宿主调度的透传选项，并给运行时误用提供修正提示。不承诺兼容 R3F Canvas 的全部 props。

## 2. 保持一个参数系统和一个时间源

- 可编辑内容继续用 `defineComponent` 和 `field` 声明，以普通 props 传给 3D 组件；不根据整个 Three.js 对象自动生成 Inspector。
- `useTime()` 在 ThreeCanvas 内外均返回所在 MotionHarness 实例的局部秒数，包含 start/offset。`useAsset`、`useNumberSampler` 等现有上下文能力也应可用。
- 简单动画优先使用 `rotation = time * speed` 等 JSX 值。大量粒子或实例矩阵可使用标准 R3F `useFrame` 更新 refs，但仍从当前时间计算最终值。
- MotionHarness 的 `useFrame` 与 R3F 的 `useFrame` 保持原有导入来源，不再新增第三种同名或近义回调。
- 适配层必须明确并验证 R3F clock 的可观察行为。帧回调的绝对时间与 MotionHarness 对齐；首次、重复、倒序 seek 的 delta 定义写入契约，不能把钳制 delta 或伪造固定步长当作任意定位方案。首期文档以 MotionHarness `useTime` 为权威。
- 任意新建的 `THREE.Clock`、作者自己的 RAF、物理积分和依赖历史的反馈效果不会自动变成可定位动画。runtime 不做全局时间 API monkey patch。

## 3. React renderer 和编辑边界

R3F 使用独立 reconciler，不能把“桥接 MotionHarness context”视为已经完成所有 React 集成：

1. 桥接 MotionHarness 当前实例、参数采样、资源和帧 token，并验证更新时不会读取上一帧快照。
2. 保留普通 props 与自定义 React context 的组合体验；优先使用可维护的公共桥接机制，验证 provider 更新和 Suspense 重试。
3. 允许 `defineComponent` 返回纯 R3F 内容，并通过持久 `Instance` 获取独立参数和局部时间。需要拆分现有 runtime 中实例求值/provider 与 DOM 图层排序包装：3D 子树不能插入 `CompositionStackingBoundary` 的 div。
4. 2D `Layer`、DOM 图形和 DOM 控件留在 ThreeCanvas 外；3D 内使用标准 `group`、`mesh`。2D layerOrder 不映射成 3D 深度顺序，3D 遮挡沿用 Three.js 语义。
5. Studio 中 ThreeCanvas 的外层仍可作为一个 2D 图层编辑；不在首期加入 3D gizmo。3D 子实例可以通过已声明字段编辑，不冒充具有 2D 几何边界。

## 4. 一帧如何完成

由官方适配层使用 R3F `createRoot` 和受控推进模式，接入 Core frame scope：

1. 获取本帧参数、局部时间、版本及取消信号。
2. 提交 R3F 树，等待对应版本的 React 提交，以及本次渲染需要的资源。
3. 执行标准 R3F 帧回调和实际 3D 绘制。
4. 确认输出可供捕获/合成，检查版本仍有效，再提交呈现结果。
5. frame scope 完成后，预览或导出才能消费该帧。

现有 `Canvas` 的后台 WebGL 绘制与 2D 呈现机制可复用，但不能直接把 Three.js 绑定到它的呈现 canvas。抽取所需的受管 surface/session 能力，明确后台 context 的创建、状态、输出提交及恢复通知。保持现有 Canvas/GpuCanvas 行为。

MotionHarness 异步帧工作与 R3F 绘制不能仅靠 effect 注册顺序排列。适配层需要明确的准备/绘制依赖与完成屏障，避免 ThreeCanvas 等待整个 scope、scope 又等待 ThreeCanvas 的死锁。

每个场景独立推进，取消旧工作后不得提交过期帧。尺寸/DPR 更新、热更新、卸载、context 丢失及恢复都走同一生命周期。优先保证正确性，完成测量后再考虑减少复制或共享 GPU 设备。

## 5. 素材和后处理

- 首期图片原件使用现有 `useAsset(reference)` 得到 URL，配合标准 `useLoader(TextureLoader, url)`。加载与 Suspense 就绪进入帧屏障，不要求作品自行写“加载完成后导出”的代码。
- 默认避免把未完成资源的 fallback 作为成功成片；资源错误或超时应定位到实例及资源。显式面向作品的 fallback 语义后续单独定义。
- 图片颜色纹理和数据纹理保留 Three.js 色彩空间区别，提供正确示例；不能把所有纹理统一强制为 sRGB。
- 按所有权释放 renderer、render target、几何体、材质与纹理。共享 loader 缓存、外部 primitive 对象和适配层创建的对象分开处理；不盲目遍历场景 dispose 所有对象。
- 为绿灯侠效果验证一种明确的 bloom 合成路径，使用标准 Three.js 后处理或经验证的 R3F 配套库，并纳入同一帧与资源生命周期。不能只设置 emissive 就声称实现了辉光，也不为示例新增专用 MotionHarness 效果 API。
- 首期不扩展模型素材类型。GLTF/GLB 导入、外部纹理依赖归档、压缩解码和资产替换应作为后续完整契约；绿灯侠场景使用程序化几何和随项目保存的图片纹理。

## 6. 安装、构建和 Agent 使用说明

- 对齐 React 19、R3F、Three.js 与类型版本；保证 host/platform/作者构建共用必要的模块身份。
- `/three` 不从 SDK 根入口静态再导出，避免所有 2D 项目引入 3D runtime。
- 修正 platform 当前遍历全部 SDK runtime exports 的行为：可选依赖和按需入口必须一起设计。验收不安装 Three/R3F 的既有 2D 工程仍能构建和运行。
- 单独测试已打包 SDK 的消费者，不只依赖 monorepo 源码解析。
- 创作指引提供三种短配方：静态场景、MotionHarness 参数/时间动画、图片纹理加载。再提供绿灯侠完整作品供 Agent 参考。
- 错误提示附可执行建议，例如非法帧循环选项、在 3D 中使用 DOM Layer、资源加载失败和 provider 缺失。不要为了易用隐藏关键错误或静默降级。

## 7. 示例：Green Lantern / Willpower

路径：`examples/green-lantern/`。独立 MotionHarness 工程，1920×1080、30 FPS、10 秒，通过正常 CLI 与 Studio 打开。

视觉是绿灯侠主题的能量戒指短片：深色背景、翡翠绿能量、金属戒指、发光的灯侠标志和能量构造体。戒指与标志用程序化几何制作；示例不依赖外部角色模型或在线素材。

| 时间 | 画面 | 验证目标 |
| --- | --- | --- |
| 0–2 秒 | 戒指从黑暗中显现，相机缓慢推进，轮廓光勾出金属 | 相机、PBR 材质、光照、透明背景与 DOM 合成 |
| 2–4 秒 | 戒面充能，局部发光增强，能量粒子围绕戒指收束 | 参数动画、确定性粒子、bloom |
| 4–7 秒 | 投射出绿色灯侠标志，展开半透明能量护盾与环形构造 | 几何生成、透明排序、多个动画阶段 |
| 7–10 秒 | 相机绕行后定格，能量渐稳，DOM 标题 GREEN LANTERN / WILLPOWER 出现 | 2D/3D 同步、文字清晰度、结尾定位 |

开放参数以创作含义命名：能量颜色、充能强度、充能时刻、戒指旋转速度、护盾展开度、粒子数量、相机距离与标题。位置/旋转等内部映射由组件负责，不暴露几十个底层 renderer 选项。

场景拆分为 `Ring`、`EnergyCore`、`ConstructShield`、`EnergyParticles` 和 `TitleOverlay`。先用基础几何和灯光验证场景，再增加辉光及细节。粒子位置由固定种子与绝对时间计算，拖回充能前应恢复未充能状态。

场景中保留一个本地纹理用例，并设置一个有 start/offset 的持久子实例。额外故障注入、多画布和压力场景属于测试 fixture，不在成片中显示诊断 UI。

## 8. 实施顺序和验收

### A. 最小官方集成

先实现 ThreeCanvas、上下文桥接、受控帧推进、后台输出、清理与类型边界。使用最小测试场景验证正向/反向 seek 和版本取消。验证 R3F clock、Suspense 与 React 提交的具体行为后再定稿接口。

### B. 完整功能闭环

补齐 3D Instance 的 renderer 边界、资源等待、纹理、context 恢复、标准后处理路径、依赖去重与独立 SDK 安装。同步 SDK、Core、Builder、CLI 和创作说明；仅在确实新增数据契约时修改编辑内核。

### C. 绿灯侠示例

按照上述分镜完成独立示例，在 Studio 中调整公开参数。完成多时间点截图和实际播放视觉检查，确保有清晰的戒指、灯侠标志、能量变化及完整收尾。

### D. 全链路验收

- 对固定时间序列（顺序、倒序、重复及跨阶段跳转）比较同一时刻像素；固定浏览器/GPU 条件并记录容差，不承诺跨设备逐位一致。
- 验证 DOM 与 3D 同帧、局部时间、Inspector 修改和关键帧生效。
- 人为延迟/失败纹理，确认帧等待、错误反馈与过期帧取消。
- 验证多场景、DPR/尺寸变化、反复挂载卸载、热更新和 context 丢失恢复。
- 验证 bloom 与透明输出在预览、PNG 和短视频中的一致性；有损视频使用明确容差。
- `.vmg` 打包重开后复核素材与指定时间画面。
- 回归既有 Canvas/GpuCanvas、2D 示例以及未安装 Three/R3F 的项目。
- 输出截图、像素对比和结构化报告；性能数据与功能测试耗时分开。

## 参考

- [R3F Canvas / custom root](https://r3f.docs.pmnd.rs/api/canvas)
- [R3F Hooks / useFrame / useLoader / advance](https://r3f.docs.pmnd.rs/api/hooks)
- [R3F additional exports](https://r3f.docs.pmnd.rs/api/additional-exports)
- 现有实现：`products/sdk/src/authoring-runtime.ts`、`packages/core/src/composition/frames.ts`、`packages/core/src/composition/runtime.ts`、`packages/builder/src/composition-platform.ts`。
