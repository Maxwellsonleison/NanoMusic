# P4 解锁后的 30 分钟与 WebContent 内存复核

日期：2026 年 10 月 15 日。本轮只收敛 P4。数值门槛、产品画面、播放规则、会话轮换和资源限额不变；不开放在线商店、自动更新，不推进 P5。此前锁屏中断、尺寸不符和 earth 超限的证据继续保留。

本文保存开发运行态的历史曲线。后续生产 React／优化宿主的完整 30 分钟及原生报告短基线见 [生产运行态复核](Plugin_P4_Production_Memory_Validation.md)，不将两种运行态的绝对内存差全部归因于单一因素。

## 验证方法与归属

使用系统 WKWebView、Tauri dev/debug、React DOM 19.2.7 开发运行态和独立测试应用。解锁状态前检后，在真实 1280×820 窗口中持续播放带静音视频和频谱的旧格式主题包 30 分钟；音频使用测试 WAV 循环。真实时钟运行，不缩短 9 分钟轮换和 10 分钟到期时间。每分钟保存可见性、音视频活动、资源计数及音频源连续性，末尾回核心并执行原规程的 100 次切换与三主题计时。

原始阈值来自 `acceptance-policy.v1.json`，SHA-256 为 `d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832`。只对 Rust/UI 宿主使用原有 32 MiB 尾部增长和 4 MiB／检查间隔斜率门槛；没有临时将这一门槛套用到 WebContent 或 GPU，也没有新增 renderer 内存通过阈值。长时计划在启动前保存，尾部检查点固定为第 1、7、13、19、30 分钟。

通过 `lsappinfo` 的应用 coalition 将 Rust/UI、WebContent 和 GPU 服务分别归属，每 30 秒复核、约每 2 秒采样。进程变更、归属歧义或覆盖不足不能拼成连续曲线。GPU 服务 RSS 不代表总显存。临时置顶和 `caffeinate` 随测试退出释放，不修改用户应用或系统设置。

主长时验证只观察，不清理 User Timing、不强制 GC、不施加内存压力、不清理缓存。额外每两分钟运行 `footprint`，选定时刻保存 `vmmap -summary` 和原生 malloc 类型摘要。`heap --sortBySize --noContent --quiet` 不读取对象正文或启用分配栈；它仍可能暂停进程或触碰内存，记录耗时，不在渲染计时段执行。最初 VM 输出过滤漏掉部分 WebKit/JSC 行，原始记录保留，另存完整脱敏摘要补充，不能把漏行当作零内存。

## 如何区分缓存、GC 和保留

RSS 是驻留页；`footprint` 是内存计费口径；malloc 已分配字节、分配器空闲容量和 JS 活对象是另外的指标。不能直接把 RSS 减 footprint 当作缓存大小，也不能将巨大虚拟地址预留当作活堆。

- RSS 增长而分配字节不增，支持继续检查驻留、共享页和分配器容量；不能据此确定缓存的所有者。
- footprint 或 RSS 的向下台阶本身不是 GC 证据。本轮被动监听本进程已有 GC 日志，不启用额外运行时追踪；没有日志也不代表没有 GC。
- 同一类型对象持续增加支持检查保留来源；对象本体字节并不包含其引用的全部字符串、详情和 JS 图。需要独立干预或保留路径才能作进一步归因。
- 资源计数归零只证明受管理资源已释放，不能替代整个 WebContent 的堆分析或发布构建长稳验收。

## 独立 User Timing 对照

主验证结束后，使用新的独立原生进程运行 `memory-control-plan.v1.json`：相同主题和播放，先自然运行 180 秒；记录 measure 数量及前十个名称，只执行一次 `performance.clearMeasures()`；再观察 120 秒自然行为。清除前、清除后及自然观察后分别预留 10 秒读取 malloc 摘要。没有调用 `clearMarks()`、强制 GC 或缓存清理，也不改生产 React 或主题调度。

假设来自实际原生堆的 `WebCore::PerformanceMeasure` 增长，以及本地锁定的 React DOM 开发版源码：`logComponentRender`、触发和 effect 记录调用 `performance.measure()`，详情可包含组件属性；本地生产版没有这些开发计时调用。保留本地版本、SHA-256 和源码位置，不把该观察外推到所有 React 版本。独立清除对照用于检验开发态记录的贡献，不能覆盖原 30 分钟曲线，也不能将干预后的数据写作未经干预的长稳通过。

## 结果与剩余范围

30 分钟主测试退出码 0，实际单调时钟 1800.308 秒、墙钟 1800.315 秒。31 个活动检查点（包括 610 秒额外检查）均保持可见和一个实际播放的视频，无悬挂读取或脱离页面继续播放的视频，原音频源连续。三次轮换相对起点为 540.012、1080.016、1620.026 秒，原实例均释放；610.002 秒原生返回 `PERMISSION_DENIED`，前端返回 `CANCELLED`。回核心后所有主题实例、会话、URL、预留字节、读取、视频源、调度、订阅和定时器归零，测试音频自己的 URL 在最终停止时释放。

| 检查                        | 实测                                                         | 判定范围                         |
| --------------------------- | ------------------------------------------------------------ | -------------------------------- |
| Rust/UI 长时尾部 RSS        | 最大增长 −7.42 MiB，斜率 −1.45 MiB／检查间隔                 | 原门槛通过；不代表 renderer      |
| 长时后四轮 100 次切换       | 受管理资源回到基线；宿主 RSS 增长 0.203 MiB                  | 原门槛通过                       |
| 长时后 wave／spatial／earth | 旧／新回调 p95 均 1 ms；帧间隔分别 19／19、18／18、18／18 ms | 18 段、2700 回调，原分发门槛通过 |
| WebContent 固定五个尾部 RSS | 第 1 到第 30 分钟增长 111.95 MiB                             | 诊断，未标记内存稳定             |
| GPU 服务 RSS                | 尾部最大增长 −4.20 MiB                                       | 进程 RSS，不是显存验收           |

只读 VM 观测从第 64.4 秒到第 1800.2 秒，共 16 个持续阶段配对样本，RSS 从 211.44 到 323.22 MiB，footprint 从 109.97 到 170.80 MiB；第 1802.3 秒的样本已经属于回核心后的切换边界，单独保存，不混入上述净增长。footprint 有 1 MiB 和 21.25 MiB 向下台阶，RSS 在这些采样点没有下降；被动日志未收到匹配 GC 事件、无错误输出，不能把这两个台阶认定为 GC。

完整 `vmmap` 的 WebKit malloc zone 早期／15 分钟／29 分钟已分配字节约为 65.0／100.4／140.4 MiB，分配数 195347／356230／526530。驻留容量和分配器碎片也增加，说明存在分配器／驻留贡献，但不能量化为全部缓存。第 7.46 和第 29 分钟的原生 `heap` 摘要分别有 11557、46805 个 `PerformanceMeasure`，同期所有 malloc zone 的已分配字节增加 62.31 MiB。这是持续对象保留的直接证据；对象本体从 0.53 到 2.14 MiB 不等于它引用的完整内存，不能拿它直接解释全部 RSS 差值。

完整 VM 摘要末次在第 29 分钟；计划中的第 1802 秒补采因长时阶段已经完成而停止，没有填成零或补作持续阶段样本。第 30 分钟仍有配对 footprint／RSS。

两次 heap 查询耗时约 0.89／1.07 秒，不与三主题计时重叠；同一时刻的晚期 VM 查询约 0.65 秒，可能与 heap 相互干扰。早期 heap 前后几秒 RSS 无明显阶跃，但这不能保证查询完全没有扰动。主运行没有强制 GC 或清理计时条目。

独立干预阶段完整运行 332.2 秒（包含三次检查窗口）。JS measure 从初始 136 条增长到第 1／2／3 分钟的 1703／3265／4821 条，主要为频谱视图组件 `AudioNode` 和 React `Update`。清除前实际已有 5067 条，`clearMeasures()` 同步返回后为 0；随后 React 更新又产生新条目，所以后续快照不再为零。

| 独立对照阶段          | 原生 PerformanceMeasure 数 | malloc 已分配 |        RSS |  footprint |
| --------------------- | -------------------------: | ------------: | ---------: | ---------: |
| 约 3 分钟、清除前检查 |                       4827 |     73.90 MiB | 226.97 MiB | 122.34 MiB |
| 清除后检查            |                          8 |     63.68 MiB | 227.75 MiB | 122.84 MiB |
| 其后自然观察结束      |                       3369 |     70.85 MiB | 228.91 MiB | 120.86 MiB |

三个原生查询分别耗时 0.774／0.750／0.767 秒。JS 与原生查询异步，清除前查询比实际清除早约 10 秒，清除后仍持续渲染，不能要求计数逐条完全相等。清除后的自然阶段还包含一个 10 秒检查窗口，随后才计满 120 秒。全程保持一个播放视频、原音频源和可见性，回核心的受管理资源归零，无强制 GC。

**已确认的贡献是开发版 User Timing 条目的持续保留**：一次清除使原生条目几乎归零，已分配字节下降约 10.22 MiB，再继续渲染又增长。RSS 和 footprint 没有同步随 malloc 字节下降，支持分配器／页面驻留延后回收的解释；缓存所有者和各项占比仍未直接确定。自然阶段 footprint 下降也没有直接 GC 事件，继续不将其标为已确认 GC。

不能把 3 分钟干预的释放量线性外推为 30 分钟全部增长，不能因清除缓冲有效而宣布发布构建无泄漏。本轮未改生产依赖或增加全局定时清理，保留现有视觉和播放；发布运行态需继续取得无开发计时记录条件下的长期分配、活堆和资源释放证据。此次发现也意味着今后开发态夹具的内存结果必须标注 User Timing 累积，不能与发布基线混用。

独立对照之后的常规 100 次切换、三主题计时和宿主 RSS 门槛也通过，页面无错误；测试服务、宿主、WebContent、GPU 及保活进程退出后已复查消失，记录在 `cleanup.json`。

全量顶层与扩展测试 730 项通过，含扩展 101 项；契约一致性、前端构建、新工具格式和差异检查通过。关键产品源码与上轮摘要一致，新增诊断标记未进入生产前端产物。本轮没有重建 macOS 发布二进制或重跑 Rust，沿用先前证据并明确其时间范围。原始记录、计划、两种运行的源码摘要、检查日志和派生结果见 [本轮证据](plugin-p04-evidence/unlocked-30min-2026-10-15/README.md)。

发布验收仍待完成，Windows 未实测项继续待验证。发布构建的长期活堆／缓存归属、完整 P0 二进制、最坏合法主题包、GPU／显存、完整原生 UI 和 Scene 正式素材继续按原范围验收。

## 复跑

在可用的 macOS 桌面运行主验证，并在另一个终端附加只读观察器；输出目录须为新的绝对路径：

```bash
node scripts/extensions/theme-native-acceptance.mjs --soak --output /absolute/new-soak
node scripts/extensions/theme-memory-observe.mjs --input /absolute/new-soak --output /absolute/new-soak/memory-observations
node scripts/extensions/theme-memory-details.mjs --input /absolute/new-soak --output /absolute/new-soak/memory-details
node scripts/extensions/theme-retention-observe.mjs --input /absolute/new-soak --output /absolute/new-soak/retention-late --mode soak-late
```

等待主验证结束并关闭其服务器后，再运行独立对照，同时附加类型观察器：

```bash
node scripts/extensions/theme-native-acceptance.mjs --memory-control --output /absolute/new-control
node scripts/extensions/theme-retention-observe.mjs --input /absolute/new-control --output /absolute/new-control/retention --mode control
```

`theme-memory-details.mjs` 应在主运行写出 coalition 采样后启动。所有诊断只支持本机 macOS，不模拟 Windows 的通过结果；观察失败和指标缺失应明确保留。
