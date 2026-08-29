# Wallpaper Engine Scene 广泛兼容性审计（2026-08-29）

## 范围与结论

广泛库位于 `E:\SteamLibrary\steamapps\workshop\content\431960`。首轮只读取 `project.json.type=Scene` 的项目：149 个项目中 70 个为 Scene、76 个为 Video、3 个为 Web；Video/Web 不进入 Scene 门禁。70 个 Scene 约 2.31 GiB，其中 38 个不超过 25 MiB、27 个为 25–100 MiB、5 个为 100–500 MiB。

首轮采用 8 个结构差异明显的 Workshop Scene 加 1 个小型冒烟样本。当前结果不是“70 个全部兼容”，而是用于发现共享能力缺口并验证门禁有效：

| Scene | 类型/压力点 | 当前结果 | 关键证据 |
|---|---|---|---|
| 1583040279 | 小型静态/轻效果 | 通过 | 视觉正常、无资源/效果失败、重复 seek 稳定 |
| 1633032662 | 中等多层 | 通过 | 18 pass、critical coverage 100% |
| 2804817823 | 多效果 | 通过 | 79 pass、critical coverage 100% |
| 2870486914 | `gifscene.pkg` 模板、粒子 | 有界降级（入口已修复） | 从 0 节点黑屏恢复为四个时点 healthy、零运行效果失败；仍有 Pulse 与作者自定义材质 2 个 unsupported pass，不能升级为完全通过 |
| 2938612768 | 媒体卡片、composelayer、Blend | 有界降级 | 四个时点 healthy；效果失败 4→2，剩余为跨 SceneColor composelayer 引用；critical coverage 97% |
| 3437487219 | 3D 地球、多纹理材质、灯光 | 不支持/门禁失败 | 53 pass 全执行、shader 失败 2→0、critical coverage 100%，但四个时点仍仅为整屏青色加一条装饰线；1%–99% 核心亮度区间均为 141–141，分类 `flat-color`，不能算可见还原 |
| 3476868923 | 120 属性、Puppet、多效果 | 有界降级 | 四个时点 healthy；效果失败 3→1、critical coverage 99%；默认无媒体区域仍需 Native 复核 |
| 3509243656 | 复杂脚本、未知节点、全局后处理 | 不支持/门禁失败 | shader 失败 2→0、critical coverage 100%，但四个时点仍 `empty-black`，证明 pass 执行率不能替代视觉门禁 |

修复后证据保存在：

- `D:\captures\nanomusic-gifscene-entryfix-20260829`
- `D:\captures\nanomusic-workshop-gapfix-20260829`
- `D:\captures\nanomusic-workshop-3d-flatgate-20260829`
- `D:\captures\nanomusic-workshop-status-matrix-20260829`
- `D:\captures\nanomusic-workshop-cleanpass-20260829`
- 首轮对照：`D:\captures\nanomusic-workshop-smoke-20260829-a` 与 `D:\captures\nanomusic-workshop-smoke-20260829-b`

这些目录是诊断产物，不是 Native 真值。正式视觉正确性仍只认通过几何门禁的 Wallpaper Engine Native 基准。

## 本轮建立的通用规则

1. Scene 包入口由 `project.json.file` 决定；`scene.json/scene.pkg` 仅是兼容回退。缓存 manifest 提升到 v23，旧的空场景缓存自动失效。
2. `scenetexture` 用户属性为空表示保留作者的 `textures[]` 默认采样器；属性名不能被当成文件路径。
3. 纯色层也是 `_rt_imageLayerComposite_*` 的合法生成者，其资源依赖必须进入 Graph 拓扑和生命周期。
4. `common_blur.h` 是 Engine shader ABI；径向 3/7/13 tap helper 在公共头实现，不按效果名分发。
5. `backend.accepted=true` 只表示后端被选中，`acceptance.visual.pass=true` 也只排除了灾难性画面。正式自动化还要求 `acceptance.pass=true / compatibilityStatus=pass`：没有效果/资源失败、unsupported pass、未实现 kind 或 critical coverage 缺口。有健康画面但仍存在上述缺口时归为 `bounded-degradation`。
6. 视觉健康直接读取最终默认 framebuffer；全透明、99.95% 近黑、有效颜色覆盖不足 0.5%，或几乎全屏同色且 1%–99% 亮度核心区间不超过 4 的输出标记为 `empty-transparent`、`empty-black`、`near-empty` 或 `flat-color`。核心区间允许少量光标/装饰离群点，但不能让单色错误画面通过。它们是 review-required，不自动宣称底层特性永久不支持。

## 受控 Native 基线与小样本对比

Action 4.48.1.0 已使用 specified-window、实时缩放关闭、光标录制关闭重新采集全部 9 个 `doc` Scene。源窗口固定为 1024×576，录制输出为 1280×720；VFR 视频按容器 PTS 解码，不使用帧号推测时间。正式基线只保留 `controlled-run-01`，旧的缩放污染 run 已从基线元数据与 raw-frame 目录移除，压缩录像保留在 `E:\output` 作为可恢复源。

`npm run scene:native:check` 当前为 `9 discovered, 9 with current Native evidence`，共 6252 帧。Graph 在共享单一 WebGL runtime 的批量采集中 9/9 产物完整、无 context loss、无灾难性视觉健康异常。按 Native t=0/1/5/10 最近 PTS 帧比较，正式整体门槛为 0.85；逐帧、区域和运动异常继续作为严格诊断，不再要求每一帧每一区域都独立超过 0.85。

| Scene | Native 整体 fidelity | Native 结论 | 主要差异 |
|---|---:|---|---|
| 2645592994 | 0.907 | pass | 人脸局部仍有轻微相位/色彩差异 |
| 2835498461 | 0.698 | bounded-degradation | 随机卡片/装饰与 Native 相位、运动包络不一致 |
| 2910422008 | 0.727 | bounded-degradation | 左侧肖像、大标题的动画/SceneColor 混合与 Native 明显不同 |
| 3014351069 | 0.876 | pass | 局部人脸与事件运动仍有诊断警告 |
| 3351179520 | 0.762 | bounded-degradation | 稳定的整体色调/亮度、前景手部与雨/组合层差异 |
| 3403771915 | 0.875 | pass | 时钟区域与运动相位仍有差异 |
| 3566880847 | 0.880 | pass | 人脸局部及镜头光斑强度差异 |
| 3610728777 | 0.856 | pass | 角色/时钟局部差异，但整体达到门槛 |
| 3761159935 | 0.863 | pass | 玫瑰粒子密度、颜色及一个自定义粒子材质仍不完整 |

结果为 6/9 aggregate pass、3/9 bounded-degradation、0/9 unsupported。Legacy/Graph 分别对 Native 的对照显示，大多数场景两者仅相差约 ±0.05；291/335 的主要问题属于共享 IR/Frame Evaluator/合成语义，而非 Graph 独有回归。证据位于 `D:\captures\nanomusic-graph-shared-runtime-full-20260829` 与 `D:\captures\nanomusic-native-comparison-controlled-20260829`。

## 剩余缺口与实施顺序

### P0：门禁完整性（继续保持）

- 结构门禁必须联合检查 critical dependency cone、缺 sampler、effect atomic failure、Graph adapter、context loss 和视觉健康；任何一项失败都不能称为兼容通过。
- 广泛捕获命令必须固定产物集合、硬超时并在结束后清理本轮 NanoMusic/Vite 进程。新一轮使用新目录；确认无用的旧轮次才删除。
- Native 基线已经完成无 Action 缩放/光标污染的正式重捕；后续门禁必须保持 9/9 recorder geometry/PTS/文件证据完整，且不得重新引入旧 run。
- 批量验收复用一个 `SceneRuntime`/canvas。逐场景创建 renderer 后等待 GC 会触发 Chromium active-context 上限；逐场景主动 `forceContextLoss` 又会触发连续 context-loss 封禁，两者都不适合作为批量方案。

### P1：跨层 composelayer 依赖

剩余 `2938612768` 两处与 `3476868923` 一处失败都属于 `_rt_imageLayerComposite_*` 引用。普通图片与纯色生成层可直接形成资源边；但 composelayer 自身读取 SceneColor，前向引用可能形成 `consumer → capture → SceneColor → consumer` 循环。

正确方案不是绑定白纹理或任意旧 FBO，而是把 composelayer 的“捕获范围/图层集合”表达为独立子图资源，再由使用者采样。需要：

1. 在 Scene IR 中区分全局 SceneColor capture 与命名 layer-group composite；
2. 编译明确的 capture dependency cone，而非仅按 painter order 截取当前 SceneColor；
3. 对真实循环给出 `RenderGraphCycle` 与透明/原输入的 effect-atomic fallback；
4. 添加前向引用、反向引用和真实循环三类拓扑测试，再做 GPU 重捕。

### P1：共享动画、SceneColor 混合与组合层语义

受控 Native 首次把共享层缺口与 Graph 独有缺口分开。291 的大型标题/左侧肖像以及 335 的稳定色调/前景差异，在 Legacy 与 Graph 中同时存在；继续只修 Graph pass 无法解决。

实施顺序：

1. 将 MDL animation layer 的 `mode=single`、相对/绝对曲线、blend/rate 与 warmup 后相位纳入统一 Frame Evaluator；
2. 对 `colorBlendMode` 的 effectpassthrough 输入顺序、source alpha 和 SceneColor alpha 做 Native 小 fixture，不以 Legacy shader 为参考；
3. 将 projectlayer/composelayer 的捕获集合、父组可见性和组内 painter order 表达为 IR 子图；
4. 以 291 的四个 SceneColor blend 节点和 335 的组合层/LUT/雨粒子为能力 fixture，禁止场景 ID 特判；
5. 每次修复后同时比较 Native↔Graph 与 Native↔Legacy，只有前者改善且没有后端共享漂移才计入 Graph 进展。

### P1：SceneScript/未知节点驱动的主画面

`3509243656` 已无 shader 编译失败却仍黑屏。其主要风险是大量静态回退脚本、未知节点、脚本控制的加载/菜单状态以及没有安全主图层。应扩展统一 Frame Evaluator 的 Host API 与状态机覆盖，优先统计“哪些可见节点只因哪个脚本 opcode/API 未映射而保持隐藏”，而不是继续提高 pass 数。

实施门槛：脚本每逻辑帧只执行一次；输出只能写入 Frame State 所属字段；禁止执行任意 JS、网络/文件/进程 API；错误处理器有界隔离。缺少这些证据前，场景保持 `unsupported / empty-black`。

### P1：3D 模型、PBR 与灯光

`3437487219` 的主内容依赖 3D Earth、多个纹理的 Universe 材质、spot light、云层和后处理。目前 Image/Puppet 2D Graph 无法用单张基础纹理安全近似。

完整支持需要标准化 model/submesh/vertex/index buffer、world/normal matrix、材质 sampler/combo、depth/cull、点/方向/聚光、阴影与相机状态，并全部由 Frame State 提供。该工作量独立于 2D Scene 兼容层，现阶段应明确标为“3D Scene 不支持”，不使用预览图冒充 85% 还原。

### P2：媒体与音频语义

- 空媒体封面、媒体状态和用户上传 `scenetexture` 需要确定性 fixture；默认空值可使用作者默认纹理，真实用户外部纹理仍需受控资源导入与内容哈希。
- Scene 内置音频继续按产品策略默认静音；它与 NanoMusic 频谱输入分离，不算视觉 unsupported，但必须在报告中标注。
- 没有 Native 媒体 fixture 时，类似 `3476868923` 的白色卡片区域只能标记“待 Native 复核”，不能凭 Legacy 一致判定正确。

### P2：Shader/材质与粒子长尾

- 继续按 shader ABI/组合契约补公共 include、uniform、sampler mode 和明确 blend/depth 状态；禁止按 Workshop/effect 名称特判。
- 自定义 shader 编译失败按完整 Effect 原子隔离；不可用其他 sampler 猜测替代。
- 粒子接受统计还原：生命周期、发射率、速度/尺寸/颜色范围、事件时窗和运动包络。原生随机种子不可固定时不要求粒子逐像素同轨迹。

## 可以容忍与不能容忍

可以容忍，但必须在报告中显式出现：

- 随机粒子轨迹不逐像素一致，但事件时窗、密度和运动包络落在 Native 范围内；
- 默认静音的 Scene 自带音频；
- 非关键装饰效果透明隔离，且最终 Native 视觉仍达到场景阈值；
- 媒体 fixture 缺失时作者定义的默认封面/空状态；
- 3D/任意脚本/系统 API 场景作为明确 unsupported 从“兼容通过率”分母中单列，不伪装成通过。

不能容忍：

- 黑屏、近空画面、错误白块或错误纹理仍标记通过；
- 缺 sampler 后绑定白纹理、随机纹理、Legacy FBO 或预览图掩盖失败；
- Graph 回调 Legacy 执行某个节点/效果；
- context lost、资源池无界增长、重复开窗或采集文件无界堆积；
- 把 Video/Web 项目送入 Scene 解析器；
- 把受 Action 缩放/光标影响的录像计作正式 Native 基准；
- 用 `backend.accepted`、pass 数或 critical coverage 单项代替 Native 视觉结论。

## 扩大到 70 Scene 的准入条件

在继续全库前，至少保持以下条件：

1. 小样本 Node/Rust/build 全绿；
2. `2870486914` 非标准入口持续产出健康画面且保持有界降级，不退化为黑屏；
3. `3437487219` 的 `flat-color` 与 `3509243656` 的 `empty-black` 被视觉门禁稳定拦截；
4. 捕获进程和输出目录有界、无 WebGL context loss；
5. 报告能按 `pass / bounded-degradation / unsupported / capture-failed` 汇总，而不是只统计“captured”。

全库建议先跑 38 个 ≤25 MiB Scene，再跑 27 个 25–100 MiB，最后串行跑 5 个大场景。每批完成后保留汇总与失败代表，删除确认不再需要的逐 pass 调试图；正式 Native 与最新 Graph 证据不得清理。
