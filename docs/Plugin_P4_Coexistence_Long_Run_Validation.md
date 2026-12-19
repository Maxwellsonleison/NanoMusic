# P4 新共存架构：完整 macOS 应用 30 分钟与内存归因

后续已完成[修复后的独立 30 分钟与活堆复核](Plugin_P4_Coexistence_Fixed_Long_Run_Validation.md)，旧 Scene runtime／renderer 已归零，剩余 RSS／原生 WebGL 仍待归因。本页保留修复前运行、发现与当时待办的原范围。

2026-10-16。**本轮完成修复前固定负载的 30 分钟基线，并定位、修复一处既有 Scene 诊断回调保留。P4 发布验收仍待完成。** 冻结 policy、现有主题算法、样式和播放逻辑不改；Windows 未实测项继续待验证，P5、在线商店及自动更新未推进。此前替换背景模型与共存短测证据均保留。

原始资料、两个活堆图、失败及复跑、源码／二进制摘要见[证据目录](plugin-p04-evidence/coexistence-30min-2026-10-16/README.md)。

## 实际运行范围

本机 macOS 27.0.1（26A434）、Apple M6、32 GiB。完整 `.app` 嵌入生产前端，生产 React 19.2.7、优化 Rust／真实原生 IPC、系统 WKWebView，ad-hoc 签名核验通过。它先导入普通 `main.tsx`／完整 App，再由独立 QA 驱动观察身份、资源和定向故障，没有模拟原生返回值或使用 React 私有状态。

本轮为后续同进程诊断编译 `tauri/devtools` 并允许 QA 窗口 Inspector，**前 30 分钟与随后三分钟恢复不连接 Inspector、不强制 GC、不清理缓存**。QA 还保留报告历史与弱引用登记，会产生自身开销；不能把探针开销算作普通产品泄漏。期间会做原生 footprint／vmmap／heap 观察，约 1.4–1.6 秒的完整检查可能暂停／触碰内存，因此也不是完全无扰动曲线，更不是无探针帧率、CPU/GPU 或显存验收。Inspector 的连接、短暂停靠后分离、快照、受控删除和关闭都在自然窗口之后单独记录。

CSS 视口 1280×820、DPR 2，质量／播放策略不变。使用新隔离标识 `com.nanomusic.p4matrix.r1792112716706`，未操作正式音乐库／偏好／插件仓库。自有 3,600 秒 WAV、360 行 LRC 避免窗口内自然换曲；默认 Loop all 行为未修改。自有 120 秒视频、真实双节点 PKG Scene 和网页用于前置矩阵；不是全量外部素材或最坏合法主题包。

## 固定规程与结果

规程在测量前保存为 `native-coexistence-soak-plan.v1.json`：

- 前置完整原生 12 路径 ×22 操作＝264 组、12 次附加画布故障和四轮／100 次选择先完成；宿主 RSS 原门槛通过。
- 真实单调时钟 1,800,037 ms，墙钟 1,800,045 ms；起点加每分钟共 31 个检查点。每 120 秒独立切换三角色组合、附加效果、歌词、全部关闭，共 14 次定时角色选择。
- 宿主主动选择原背景 wave→earth→外部 web→wave；计划点 540／1080／1620 秒，完成基线与恢复选择后的记录为 542.706／1083.192／1622.683 秒。插件没有更改背景选择。
- 每点原背景节点／context 申请、音乐元素／来源、队列、控件、音量、媒体生命周期和向前进度检查通过。earth／web 集成歌词优先，插件歌词暂挂；wave 允许宿主区域的插件歌词。
- 网页约九分钟跨自然续租周期，保持同一 iframe、load／ready 次数及有效音频／媒体接收。切回 wave 后活动端口为零；这补齐此前短于 20 秒的租约覆盖，但不等于网页导航／全部故障恢复语料通过。
- 退出插件的 15 项释放断言全部通过；恢复第 0／60／120／180 秒四点主题 session、待处理请求、资产字节、对象 URL、活动旧网页端口、失联播放视频、未清零的附加画布均为零。原背景和音乐继续，宿主自己的隐藏暂停歌曲视频按原行为保留。
- 页面 measure 与六份原生完整摘要的 PerformanceMeasure 对象均为零；18 个计划原生观察点无错误。被动 GC 日志事件为零，**不能推断未发生 GC**。

该固定负载的功能与释放判定通过；不把旧模型结果、诊断阶段或修复后的短测合并为“修复后又完成一次 30 分钟”。

## RSS、分配量与图形归属分开解释

自然窗口内按准确开始／结束时间筛选的 OS 采样如下，首尾不包含 Inspector，也不含起点之前的完整矩阵：

| 进程 | 首点 RSS MiB | 末点 RSS MiB | 窗口采样峰值 MiB |
| --- | ---: | ---: | ---: |
| Rust/UI 宿主 | 203.27 | 198.48 | 206.78 |
| 页面 WebContent | 293.05 | 322.45 | 322.48 |
| GPU 服务 | 112.00 | 126.31 | 126.67 |

WebContent 仍增长约 **29.41 MiB**。不同背景／角色阶段不能合成同场景泄漏斜率；GPU RSS 不是 VRAM。宿主冻结门槛 32 MiB／4 MiB 每轮用于原四轮取样，没有新增、套用或放宽 WebContent 门槛。

原生完整检查的 malloc 总分配、WebKit 区分配／驻留和 footprint：

| 检查点 | malloc 已分配 MiB | WebKit 区已分配／驻留 MiB | footprint MiB |
| --- | ---: | ---: | ---: |
| 活动第 1 分钟 | 84.97 | 78.7／241.2 | 376.92 |
| 活动第 15 分钟 | 86.50 | 111.5／255.7 | 533.64 |
| 活动第 29 分钟 | 93.26 | 87.0／259.8 | 568.97 |
| 退出插件后约 1 秒 | 93.67 | 87.0／260.8 | 610.74 |
| 恢复约 60 秒 | 92.11 | 86.0／261.0 | 573.61 |
| 恢复约 170 秒 | 91.51 | 85.4／261.5 | 574.34 |

vmmap 的显示值有舍入，工具顺序采样不原子，不能用相邻工具差额精确量化 GC。footprint 包含图形等归属；例如第 15 分钟 `owned unmapped (graphics)` 显示 resident 708.0 MiB、dirty 420.1 MiB，这不是 WebContent 映射 RSS 或精确显存。恢复段 RemoteImageBufferSetProxy 曾短暂为 40，随后回到 15，不能把瞬时峰值当持续保留。

六份完整摘要中 CachedImage 均为 3、CachedScript 均为 16。它们没有随此固定负载增多，**但类型计数不等于解码载荷、缓存淘汰上界或完整缓存归因**；插件自身资产字节为零。本轮不能替代新格式最坏合法负载的缓存验收。

## 找到实际可达保留：Scene 的全局诊断函数

首份快照时已经离开 Scene 三十余分钟，仍有 `Window.__nanomusicSceneTrace`／`__nanomusicDownloadGraphPassEvidence → Function → JSLexicalEnvironment.h → SceneRuntime` 的实际图边。通过构建产物 AST 与 SHA 绑定，压缩类 `Ri` 确认为 SceneRuntime，`Fe` 为 ThemeSession。不是跨构建硬编码名称。

`StaticSceneCanvas` 原本在挂载时向 window 发布 11 个诊断函数，卸载会 dispose runtime，却没有撤销这些引用。**这是一处生命周期结束后的实际可达对象保留，不是仅凭 RSS 曲线猜测。** 主题 session 类在两份快照中均为零，不能把此问题算成插件 session 泄漏。

只在同一已完成自然窗口的 QA 进程中，受控移除这 11 个过期函数，再取第二份手动快照：

| 活堆图指标 | 快照 1 | 移除后快照 2 |
| --- | ---: | ---: |
| 图内报告总量 MiB | 279.35 | 151.24 |
| SceneRuntime／其 renderer 节点 | 1／1 | 0／0 |
| ThemeSession | 0 | 0 |
| WebGL2RenderingContext 类节点（含原型） | 3 | 2 |

这建立了保留链与清除后的因果对照，但**不能把约 128 MiB 的报告下降写成同等真实 RSS／显存泄漏或回收**。WebKit 的[WebGL memory cost 实现](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/html/canvas/WebGLRenderingContextBase.cpp)明确采用供 GC／Inspector 使用的粗略估计；剩余一个大 WebGL 报告节点仍有内部根路径，不能据两份图断定唯一所有者或其实际载荷。继续保留该待追查项。

## GC 与分配器驻留：证据和限制

WebKit 上游[堆快照构建](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/JavaScriptCore/heap/HeapSnapshotBuilder.cpp)执行同步 full GC。本轮手动快照只在自然窗口之后进行；上游解释方法，不保证与本机系统二进制逐行一致。没有用空 GC 日志认定自然运行不回收，也没有将 Inspector 引起的变化并入正常曲线。

连接前、连接后、手动快照前／后、移除回调后／快照 2 后和关闭 Inspector 后，共七组同页面 PID 66224 的原生扫描均核验宿主／renderer 归属，排除新增 Inspector 前端进程。连接前 WebKit 区分配／驻留约 91.4／262.0 MiB，关闭 Inspector 后为 45.6／290.2 MiB：**已分配显著下降而驻留仍高，支持存在分配器驻留部分，不能据此把剩余 RSS 全部归因于分配器。** 连接本身已有分配下降，不能把全部下降算给第一份快照的 GC。原始逐操作记录保留。

七组 `leaks` 均报告 **4 个／1,664 字节**、退出码 1。没有排除或压制非零结果；本轮没有开启 MallocStackLogging，也没有新栈归属证明。旧 HIServices 启动栈结论保持原范围，不能据同大小／类型将本进程四块逐一宣告安全或已解决。原生不可达扫描也不覆盖已证明的可达 Scene 保留或全部 JS 泄漏。

## 修复与回归边界

新增 Scene 诊断回调所有权清理：挂载时捕获本实例发布的函数，卸载时只删除仍等于本实例值的 11 个函数。新 Scene 已覆盖的回调不会被旧清理误删。活跃 Scene 的诊断入口不变，绘制、媒体、样式、权限及原资源预算不变。

752 项前端测试通过，含扩展 121 项；契约、类型、普通生产前端构建通过。真实原生短回归额外检查：Scene 活跃时 11 个函数存在，切离后为零。首轮短回归在 Scene 尚挂载时发生瞬时 RAF 总数 1→2 的释放判定失败，其他资源断言通过，保留全部记录且未放宽门槛；同源第二次复跑 264 组、100 次选择／四轮释放及原宿主 RSS 门槛通过，且确认 11 个活跃钩子在卸载后归零；第一次 RAF 单点失败仍保留，不能仅以复跑通过宣告其原因已确定。

**本轮 30 分钟发生在修复之前。** 修复后的完整 30 分钟、最坏合法负载、剩余 WebGL／图形与 WebContent 差额、RAF 单点计数波动的进一步归因、全量外部语料及无探针性能仍待验证。Windows 全部未实测项保持待验证；不推进 P5。

## 复跑

下列命令现在使用宿主图层，沿用原来的切换和恢复时间表。本文历史数据包含格式 2 包操作，不能与新版内存数据直接合并。历史管理矩阵单独运行，见[退出方案第十六步](Plugin_Playback_Adapter_Exit.md#第十六步实施记录)。

```bash
python3 scripts/extensions/generate-native-coexistence-fixtures.py --out /new/absolute/fixtures --audio-seconds 3600
node scripts/extensions/theme-native-coexistence.mjs --soak --fixtures /absolute/fixtures --output /new/absolute/run
node scripts/extensions/theme-native-soak-observe.mjs --input /absolute/run --output /new/absolute/observations
node scripts/extensions/native-coexistence-soak-analysis.mjs --input /absolute/run --observations /absolute/observations --output /new/absolute/report.json
```

前两条长时驱动／观察器应在独立终端并行；没有新目录不得覆盖旧结果。自然运行与三分钟恢复后，QA 应用保留独立诊断窗口，完成 Inspector 调查后点 `Finish QA memory diagnostics` 保存最终结果并结束；最长等待 15 分钟，超时原因会单独记录。不要在自然窗口打开 Inspector 或执行 GC／缓存／内存压力命令。无需修改正式应用权限或用户仓库。
