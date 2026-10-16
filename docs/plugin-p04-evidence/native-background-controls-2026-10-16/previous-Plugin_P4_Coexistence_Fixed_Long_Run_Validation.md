# P4 共存架构：Scene 清理修复后的完整 macOS 30 分钟复核

2026-10-16。**修复后的完整应用完成 30 分钟及三分钟恢复，旧 Scene runtime／renderer 保留链未复现；剩余 WebContent RSS 与一个原生 WebGL context 仍待归因。P4 发布验收未完成。** 本轮不再修改产品代码、验收阈值、主题绘制或播放逻辑，不推进 P5、在线商店及自动更新。Windows 未实测项保持待验证。

原始结果、两份压缩活堆图、六次同页面进程原生扫描及两个反向引用树见[证据目录](plugin-p04-evidence/coexistence-fixed30-2026-10-16/README.md)。[修复前 30 分钟及发现过程](Plugin_P4_Coexistence_Long_Run_Validation.md)保持原范围；没有把旧替换背景模型的证据计入本轮。

## 运行态与固定规程

macOS 27.0.1（26A434）、Apple M6、32 GiB。重新构建完整嵌入资源 `.app`，生产 React、优化 Rust、真实原生 IPC／WKWebView，ad-hoc 签名核验通过。隔离标识为 `com.nanomusic.p4matrix.r1792117821197`；页面 PID 18799、宿主 PID 18761、GPU PID 18798、coalition 35763。未操作正式音乐库、偏好及插件仓库。

继续使用原 `native-coexistence-soak-plan.v1.json`、同一套自有 3,600 秒音频／歌词、120 秒视频、网页、双节点 PKG Scene 和最小格式 2 包。宿主视口 1280×820、DPR 2。前置矩阵后，按真实时钟运行 1,800,040 ms，墙钟 1,800,056 ms；起点加每分钟共 31 点、14 次定时角色选择、三次由测试驱动主动选择的原背景轮换。实际轮换完成点为 542.713／1083.209／1622.663 秒，背景依次为 wave→earth→外部 web→wave。

QA 包编译了 `tauri/devtools`，但 **30 分钟自然窗口和随后三分钟恢复均不连接 Inspector、不强制 GC、不清缓存或施加内存压力**。18 个预定原生观察点完成且无错误。footprint／heap／vmmap 可能暂停或触碰目标，页面探针也保留弱引用登记和测试历史；本轮不是无探针帧率、CPU／GPU／显存验收。

## 功能、媒体与释放

- 前置 12 路径 ×22 操作＝264 组、12 次附加画布故障、四轮／100 次角色选择均通过。覆盖内置特效、真实外部 video／web／Scene 和歌曲视频的启停、撤权、单项故障、升级、回退、安全模式及卸载。
- 原背景根／节点／context 申请次数、媒体元素与来源、事件、队列、控件几何和 aria、音量及向前进度断言通过。插件没有选择或接替原背景。歌曲视频的连续性是前置短矩阵范围，不能写成视频本身连续运行了 30 分钟。
- earth 与外部网页沿用原集成歌词优先规则；插件歌词暂挂，不产生双重歌词。网页的实际接收、同 iframe／load／ready、自然续租检查通过，离开后活动端口归零。
- 退出插件的 15 项释放断言和恢复第 0／60／120／180 秒检查通过：原生实例／staging、插件 session、请求、资产、对象 URL、活动旧网页端口、失联播放视频及未清零附加画布为零；计时器／RAF／调度器按原背景基线判定。宿主自己的隐藏暂停歌曲视频保留原行为。
- 页面 measure 和六份完整原生摘要的 PerformanceMeasure 对象均为零。被动 GC 日志没有事件，不能据此认定没有 GC。
- 原宿主 RSS 门槛通过：尾部增长 −16.21875 MiB、斜率 −9.2140625 MiB／轮，原门槛仍为 32 MiB／4 MiB 每轮。这是 Rust/UI 宿主门槛，不套用到 WebContent 或 GPU。

最后审计发现旧 QA 在进入长测时仍短暂保留 `resource-round-4` 标签，原判定器选中了自然起点之后的一个 RSS 点。原报告和全部点保留；独立判定器增加以已记录 `soak.startedAt` 为上界的约束，无有效静默点时保持待验证。严格重放改用自然起点之前的同 PID／稳定阶段点，增长和斜率恰好未变，仍通过原门槛。新 QA 在长测准备前即写 `soak-preparing`，防止标签延续；新增反例证明，后续错误旧标签低值不能覆盖真正超限的静默值。此为采样范围修订，不是阈值调整，也不影响已完成的 30 分钟生命周期及活堆图。边界修订后的完整应用独立短矩阵再次通过 264 组、12 次故障、100 次选择／四轮释放，宿主 RSS 增长 −18.78125 MiB、斜率 −9.79375 MiB／轮，仍按原阈值。本次 30 分钟发生在 QA 工具修订前，使用其原始点严格重放；工具修订后仅补跑短矩阵，没有虚报又跑了一次 30 分钟。

短矩阵 `evaluation.json` 的 `longRun: not run` 是该既有短矩阵判定器的范围；独立长测结果在 `soak-analysis.json.functional`，没有用短矩阵字段冒充长测判定。最终 QA 按钮结束原因已保存，宿主、观察器及本轮防休眠进程均退出，隔离资料保留。

## Scene 修复确认

Scene 活跃时原 11 个诊断函数全部可用；切离后自动归零。两份实际页面活堆图都没有对应的 Window 属性，也没有 SceneRuntime、Three renderer 或 ThemeSession 实例。压缩类名依据本轮构建 AST／导出关系及 SHA 绑定：SceneRuntime 为 `Ri`、renderer 为 `Kr`、ThemeSession 为 `Ie`，没有照搬旧包的 session 类名。

| 快照指标 | 首份 | 第二份 |
| --- | ---: | ---: |
| SceneRuntime／renderer／ThemeSession | 0／0／0 | 0／0／0 |
| 旧 Scene 全局诊断属性 | 0 | 0 |
| WebGL2RenderingContext 类节点（含原型） | 2 | 2 |
| 其中大的实际 context 报告节点 | 1 | 1 |
| 全图报告字节 | 175,017,475 | 176,140,876 |

**本轮没有手动删除回调或通过 Console 求值、持有页面对象。** 首次连接短暂停靠导致的视口变化发生在自然与恢复结束后，立即分离恢复 1280×820。首份导出后焦点恢复过程中发生 Inspector 断开／重连，第二份是重连后的独立手动快照，同一页面 PID；不是同一连接内的无干预 GC 配对，不能用总量差额量化 GC。两份图仍分别证明原已发现的 Scene 闭包链没有保留旧 runtime。

额外的完整原生摘要对照也一致：修复前第 1／15／29 分钟 context 数为 1／2／2，修复后为未报告该类型／1／1；修复后恢复三点均为 1。类型摘要没有精确显存载荷，也不是跨进程地址对应，但它提供了 Inspector 介入之前的支持证据。

## 剩余 WebGL 的范围缩小

自然第 1 分钟完整 `heap -s` 摘要未报告 WebGL context／GPU proxy；第 15 分钟 earth 活跃时报告一个，此后离开 earth、恢复、连接 Inspector 前和最终关闭后仍有一个。计划自然窗口内会创建 WebGL renderer 的原背景是 earth；结合 Scene runtime 已归零，**后续应优先针对 earth 阶段与原生 WebGL 生命周期做独立对照**。这是阶段和源码证据支持的推断，不是对唯一强持有者的证明。

连接 Inspector 前与关闭后分别按实际 malloc context 地址执行反向引用扫描，身份／coalition 前后核验通过。原生地址一致，两个扫描分别返回 51／55 条候选根路径，含 Canvas／WebGL 注册表、GPU IPC、JSC 内部块等。**候选指针路径不等于强引用所有权，51／55 不是泄漏数。** 注册表中的原始指针也不能直接当成拥有关系。地址原文仅留 `/tmp`；归档用同一扫描内一致的块代号保留路径结构。

两份 JS 图的大 context 节点均只报告 `<root> → Internal → WebGL2RenderingContext` 入边，没有旧 Window→Function→词法环境→SceneRuntime 链；不能从这个内部根认定唯一原生 owner。连接前已有同一原生 context，也不能将其存在全部解释为 Inspector 创建。

大节点 selfBytes 为 134,348,832，**不是 128 MiB 精确显存或 RSS 泄漏证明**。WebKit 上游的[WebGL memory cost](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/html/canvas/WebGLRenderingContextBase.cpp)用于 GC／Inspector 的近似估算；[JS WebGL2 绑定](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/bindings/js/JSWebGL2RenderingContextCustom.cpp)还涉及 opaque roots。上游源码只解释方法限制，不保证与本机系统二进制逐行相同。当前[InspectorCanvas](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/inspector/InspectorCanvas.h)使用 WeakRef 保存 context，也不足以把本机内部根直接归给 InspectorCanvasAgent。

下一步使用独立诊断启动分别只运行 earth、Scene／wave，关闭插件，记录上下文创建／退出身份、原生反向树和相同恢复阶段，再与启用插件对照。未取得归属证据前，不为压低 RSS 修改 earth 绘制、背景调度、context-loss 策略或原阈值。

## RSS、分配器、缓存和 GC 分开记录

仅筛选自然窗口的 OS 采样，不混入前置矩阵、恢复或 Inspector：

| 进程 | 首点 RSS MiB | 末点 RSS MiB | 采样峰值 MiB |
| --- | ---: | ---: | ---: |
| Rust/UI 宿主 | 202.92 | 206.31 | 212.11 |
| 页面 WebContent | 274.78 | 355.13 | 355.22 |
| GPU 服务 | 101.50 | 109.30 | 111.80 |

WebContent 自然窗口增长 **80.34 MiB**，高于修复前单次记录的 29.41 MiB。两轮起点、分配／JIT／系统驻留状态不同，且窗口内背景／角色阶段不同，不能据两条曲线宣告修复引入回归，也不能把差异直接归为噪声而忽略。旧 Scene 链修复通过，不等于 RSS 稳定性通过。

| 原生完整检查点 | malloc 已分配 MiB | WebKit 区已分配／驻留 MiB | footprint MiB |
| --- | ---: | ---: | ---: |
| 活动 1 分钟 | 107.10 | 100.9／223.7 | 239.27 |
| 活动 15 分钟 | 101.58 | 95.6／273.0 | 378.34 |
| 活动 29 分钟 | 79.24 | 73.0／291.2 | 390.24 |
| 退出后约 1 秒 | 79.37 | 73.3／291.5 | 430.16 |
| 恢复约 60 秒 | 78.28 | 72.2／293.4 | 390.99 |
| 恢复约 170 秒 | 81.49 | 75.4／236.3 | 393.33 |

自然末段已分配下降而驻留上升，支持存在分配器驻留成分。三分钟恢复中页面 RSS 从约 355.17 降至最低 284.86、末点 291.77 MiB，GPU 从约 109.59 降至末点 93.91 MiB，均发生于 Inspector 连接前；不能将这部分回落算给手动快照。恢复时分配与驻留也非同向，不能用相邻工具差额精确分摊 GC、压缩／换页、图形释放或分配器回收。

六份摘要的 CachedImage 均为 3、CachedScript 均为 16；RemoteImageBufferSetProxy 为 12→22→16，三个恢复点仍为 16。缓存类型数没有持续增长，但不是解码载荷、缓存淘汰上界或“缓存问题已解决”的证明。GPU RSS／footprint／owned graphics 也不是精确 VRAM，不能相加来解释全部 WebContent 差额。

六组连接前、连接后、快照 1 后、重连后、快照 2 后和关闭 Inspector 后的原生扫描单独归档。连接本身已经改变分配量，快照及重连后的数值不能并入自然曲线或都归给 GC。六次 `leaks` 均为 **4 个／1,664 字节、退出码 1**，没有排除／压制；未开启新的分配栈记录，旧 HIServices 启动栈结论仍只属于其原进程范围。

## 源码、验证与待完成项

本轮受保护的 28 个产品文件、Scene 诊断 helper、冻结 policy 和长测 plan 摘要未变。仅修订 QA 阶段标记、RSS 判定器并补其反例测试；完整长测使用的原构建源码和原判定结果保留。冻结 policy SHA 为 `d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832`。契约检查、普通生产前端构建及诊断所有权／原生矩阵判定器的 8 项针对性测试通过，普通 dist 无本轮 QA 入口／按钮／驱动。此前 752 项前端（扩展 121 项）结果保留；本轮未重跑全套前端或 Rust 单元，不重报为新增通过。

本轮可以收敛“Scene 诊断回调清理修复后的固定负载 30 分钟与旧 runtime 清除”这一项。剩余原生 WebGL owner／载荷、WebContent 增长的定量归因、最坏合法格式 2 包与缓存淘汰、无探针性能、全量外部语料、早前短测 RAF 单点波动和 Windows 仍待验证；不能宣布 P4 发布完成。不推进 P5、商店或自动更新。
