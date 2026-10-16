# P4 生产渲染运行态的 30 分钟内存复核

日期：2026 年 10 月 15 日。延续 [开发态内存复核](Plugin_P4_Memory_Validation.md)，继续收敛 P4，不推进 P5。既有主题、外部视觉资源、播放逻辑、资源限额和验收数值不变，在线商店和自动更新保持未开放。

后续[完整 macOS 发布包复核](Plugin_P4_Packaged_MacOS_Validation.md)通过 full 分配栈将匹配的 4 个／1,664 字节来源定位到 WebContent 初始化的 HIServices 注册，报告仍非零。最新[解锁后的完整包缓存与活堆复核](Plugin_P4_Packaged_Cache_Heap_Validation.md)已完成两包各 48 次图片激活、缓存样本所有者及释放／复用观察、24 份跟踪快照和同进程对照；退出会话为零，剩余驻留和最坏负载仍待验证。以下保留本次生产夹具的历史结果及当时的归因限制。

## 运行态与可比较范围

`--soak --production` 使用独立的 Vite production 构建和 React DOM 19.2.7 生产模块；没有覆盖 `import.meta.env.DEV/PROD`，没有删除、拦截或清除计时条目。构建图必须包含 `react.production.js`、`react-dom-client.production.js`，拒绝 React development／refresh 模块。页面另存 `PROD=true`、`DEV=false`、React 版本及初始计时数量，活动检查点要求 measure 数量为零。

原生使用 `tauri dev --release --no-watch --no-dev-server` 启动优化宿主，记录 release 构建日志、进程路径和二进制摘要。前端从独立静态产物通过本机 loopback 加载，不使用 Vite 开发模块或 HMR。临时构建目录在结束后删除，生产入口与常规 `dist` 不包含该验收入口。

这是**生产 React 和生产构建条件的原生验收夹具**，用于排除开发 User Timing 的影响；不是完整、签名或嵌入资源的产品 `.app` 验收。Tauri 的 dev URL 加载方式、测试视图、临时窗口权限和资源探针仍是夹具条件。不能将开发态和本次运行的绝对内存差直接都归因于 React：构建优化、模块加载及初始驻留状态也有差异。旧／新分发路径在本次相同运行态内比较，原门槛不变。

## 事前计划

原 [`acceptance-soak.v1.json`](../scripts/extensions/acceptance-soak.v1.json) 的 1800000 ms、每分钟检查、610 秒到期检查、三次 9 分钟轮换及五个宿主 RSS 尾点均不修改。新增 [`acceptance-production.v1.json`](../scripts/extensions/acceptance-production.v1.json) 只规定运行态检查和后续自然恢复观察。原 [`acceptance-policy.v1.json`](../scripts/extensions/acceptance-policy.v1.json) SHA-256 仍为 `d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832`。

1280×820、宿主比例 1、质量模式、60 fps 策略，真实 WAV 与静音主题视频持续播放；不使用加速时钟、降帧或低画质。五个宿主尾点继续使用原 32 MiB 增长与 4 MiB／检查间隔门槛；WebContent 和 GPU 保持诊断数据，不新增或套用门槛。尾部间隔不等长，斜率不称为每分钟。

活动阶段结束并回核心后，保持原测试音频继续播放，额外自然观察 120 秒；在 60／120 秒检查受管理资源仍为零。此阶段与 30 分钟活动曲线分开。然后执行原有 100 次切换与 wave／spatial／earth 三轮对照，不在 p95 计时段执行堆扫描。

## 内存证据及限制

通过 macOS 应用 coalition 及已核验祖先的宿主 PID 分别归属 Rust/UI、WebContent 和 GPU，约每两秒采样、每 30 秒复核，进程变更不能拼接。独立观察器每两分钟保存配对 footprint；第 1／15／29 分钟另保存完整脱敏 VM 和 malloc 类型摘要。回核心后约第 1／60／110 秒重复摘要，用于观察已分配字节、原生类型数量与驻留容量的差别。

原始 `heap`／`vmmap` 文本保留，最终分析从原始文本重算。解析器增加 C++ 类型计数与缺失格式的回归测试：只有成功读取完整分配摘要且类型表未出现 `PerformanceMeasure` 时才记零；读取失败、格式未知记不可用。首个在线摘要的类行正则遗漏 C++ 类型，原始结果保留，最终类型比较使用修正后的解析器，不修改已采集的原始字节。

这些查询可能暂停或触碰进程内存，记录查询耗时和前后阶段；同步发生的查询也不能假定互不干扰。它们不提供完整 JS 活堆或精确 GC 事件。被动监听进程已有 GC 日志，不开启额外 JSC tracing；无日志不能推断无 GC，footprint 下跌也不能单独认定为 GC。

回核心约 85 秒后补一次 `leaks --noContent --nostacks --quiet PID`，限时 20 秒，不保存对象正文、地址或 memory graph。它检查原生 malloc 的可达性，可能暂停目标；不调用 JSC GC、缓存清理、压力或分配器释放 API。报告零个原生不可达块也不能排除仍可达的保留或 JS cell 泄漏；非零结果须结合类型和工具局限判读，不能直接等同于插件泄漏。扫描失败记录待验证，不替代资源或性能门槛。

RSS、物理 footprint、malloc 已分配字节和 WebKit zone 容量分别记录，不将相减值统一称作缓存。稳定的已分配量加较高驻留容量支持分配器／页面复用解释；具体缓存所有者、活 JS 对象或实际泄漏仍须相应证据。不能把巨大未分配 VM 预留、GPU 服务 RSS 写成活堆或总显存。

## 结果

生产渲染夹具主进程退出码 0；真实单调时钟 1800.306 秒、墙钟 1800.312 秒。三次轮换在起点后 540.014／1080.021／1620.021 秒，610 秒未续期实例按原有错误码拒绝；所有活动检查点和恢复检查点的 measure 均为零，六份原生类型摘要也均无 `PerformanceMeasure`。因此本次曲线已排除前轮确认的 React 开发计时条目积累。

| 检查                          | 实测                                          | 判定范围                   |
| ----------------------------- | --------------------------------------------- | -------------------------- |
| 30 分钟播放、轮换、到期及清理 | 三次轮换，回核心受管理资源为零，音频源连续    | 原生命周期门槛通过         |
| 宿主 RSS 固定五个尾点         | 最大增长 0.50 MiB，斜率 −2.7625 MiB／检查间隔 | 原 32／4 门槛通过          |
| 恢复后 100 次切换             | 资源回到基线；宿主增长 0.0625 MiB             | 原门槛通过                 |
| wave／spatial／earth 三轮对照 | 旧／新回调 p95 均 1 ms、帧间隔 p95 均 18 ms   | 2700 回调，原分发门槛通过  |
| WebContent 固定五个尾点       | RSS 最大增长 48.69 MiB                        | 诊断，无新增 renderer 门槛 |

每两分钟配对曲线的严格持续阶段覆盖第 60.5～1680.2 秒，共 15 点：RSS 156.81→206.27 MiB、footprint 101.38→87.63 MiB。前两分钟之后的 14 点中，RSS 190.03→206.27 MiB，footprint 87.64→87.63 MiB。第 18 分钟轮换附近 footprint 峰值 127.67 MiB，第 20 分钟回到 86.22 MiB。第 30 分钟边界样本开始采集时已超过主活动记录的结束点，单列保存，不能混为连续播放净增长。第 29 分钟另有独立完整分配摘要。

| 分配检查点        | malloc 已分配 | WebKit zone 已分配 | zone 驻留 |  footprint |        RSS |
| ----------------- | ------------: | -----------------: | --------: | ---------: | ---------: |
| 活动第 1 分钟     |     66.67 MiB |           62.5 MiB | 111.3 MiB | 101.38 MiB | 156.81 MiB |
| 活动第 15 分钟    |     38.99 MiB |           34.4 MiB | 144.1 MiB |  89.67 MiB | 197.52 MiB |
| 活动第 29 分钟    |     40.20 MiB |           33.1 MiB | 150.2 MiB |  87.92 MiB | 206.42 MiB |
| 回核心后约 1 秒   |     42.04 MiB |           36.9 MiB | 150.3 MiB |  88.42 MiB | 206.64 MiB |
| 回核心后约 60 秒  |     38.69 MiB |           35.6 MiB | 150.3 MiB |  78.78 MiB | 206.42 MiB |
| 回核心后约 110 秒 |     36.10 MiB |           31.1 MiB | 150.3 MiB |  75.20 MiB | 206.50 MiB |

zone 数值为 `vmmap` 的舍入显示，不能与所有 malloc zone 总量逐字节相等。六次完整摘要查询约 1.36～1.66 秒，均未进入 p95 段；晚期 VM 查询可能与另一个观察器同时发生。首轮查询前后约 12 秒 RSS 没有同步大幅阶跃，但不能因此宣称查询完全没有扰动。110 秒摘要在原生可达性扫描之后，其驻留值保留该干扰限制。

分配器、缓存和泄漏分别判读：

- **分配器／页面驻留有直接支持证据**：第 1～29 分钟 zone 已分配量从 62.5 降至 33.1 MiB，驻留却从 111.3 升至 150.2 MiB；回核心后分配和 footprint 继续下降，zone 驻留仍约 150.3 MiB。剩余 RSS 上升不能直接解释为同等数量活对象增长，但各口径差值也不能统一命名为缓存。
- **可见资源缓存仍有保留**：`CachedImage` 数量 9→10→12，回核心后仍为 12；脚本缓存为 6、资源计时为 11，没有随时间连续累积。图片条目与三次轮换的数量变化相符，尚未直接证明具体保留路径或长期淘汰上限。对象本体总增量很小，关联图像／脚本负载未计量，不能据此分摊全部 RSS。消息事件 2451→112→28→0；媒体播放器回核心时从 2 降为 1，剩余测试音频仍播放。没有观察到活动媒体对象逐次累积。
- **实际泄漏仍须单独归因**：回核心 85 秒的 `leaks` 扫描耗时 0.955 秒，报告 4 个不可达分配、共 1664 字节，为 `NSMutableDictionary` 及存储和字符串。工具退出码 1 与报告非零相符，保留原始发现，不改写成零泄漏；它不直接证明由主题包导致，也不能代表完整 JS 活堆。

为追查该发现，主过程结束后增加独立的 `--production-baseline`：相同生产 React／优化宿主和初始功能检查，直接回核心保持原测试音频 120 秒，不做 30 分钟主题播放、不运行切换或 p95 门槛。在同样的核心第 85 秒扫描，耗时 0.929 秒，也报告 **4 个／1664 字节**，字典、存储和两个字符串的类型／大小结构与主过程一致。

因此这一原生报告在短启动基线中已经存在，本次工具检查没有检出相对基线新增的不可达块。没有分配栈或精确保留路径，仍不将其归因到主题、WebKit 或 Tauri 的某一调用，不将其抹掉或宣称已修复。两次均是非零工具报告，工具退出码 1 作为观测结果保留；它们不覆盖主验收进程退出码 0。短基线明确只做归因对照，不计为长时／性能通过。

首次短基线的 runner 收尾误用了完整运行的检查项数量，因而退出 1；原始完整采样和错误保留。修正为短基线实际的 10 项启动检查，并显式保存页面错误后，有界复跑两分钟，runner 退出 0、页面错误为空，仍报告相同的 4 个／1664 字节及类型结构。比较的是数量、大小和类型，不是跨进程分配身份或调用栈。

被动 GC 监听在覆盖窗口内没有匹配事件、无错误输出，约在回核心后 2 秒因 VM 采样计划结束而停止。后续恢复下降也不能据这些日志认定为 GC。本次没有强制回收、缓存淘汰或分配器压力释放来得到结果。

**本次范围内，持续的同类计时／消息／媒体对象积累没有复现，剩余 RSS 与较高的驻留容量相符；尚未将缓存全部负载、4 个原生不可达块或 JS 活堆归因完成。** 图片缓存淘汰、更长多轮运行、完整嵌入／签名产品、完整 P0 与最坏合法包、GPU／显存和 Scene／原生 UI 仍保留原验收范围。Windows 未实测项继续待验证，正式 P4 未宣布通过。

731 项顶层与扩展测试通过，其中扩展 102 项；普通前端构建、契约一致性、格式与差异检查通过。关键产品代码未改动，新增入口未混入普通生产产物。原始计划、两种构建状态、源码摘要、主运行与短基线及派生数据见 [本轮证据](plugin-p04-evidence/production-30min-2026-10-15/README.md)。

## 复跑

在解锁、可见的 macOS 桌面运行，使用新的绝对输出目录。主过程约 34 分钟，外加原生构建时间。观察器在独立终端运行；GC 观察器需等 coalition 文件生成后启动。

```bash
node scripts/extensions/theme-native-acceptance.mjs --soak --production --output /absolute/new-production
node scripts/extensions/theme-memory-observe.mjs --input /absolute/new-production --output /absolute/new-production/memory-observations
node scripts/extensions/theme-production-memory.mjs --input /absolute/new-production --output /absolute/new-production/production-memory
node scripts/extensions/theme-memory-details.mjs --input /absolute/new-production --output /absolute/new-production/memory-details
node scripts/extensions/theme-native-leaks-observe.mjs --input /absolute/new-production --output /absolute/new-production/native-leaks
```

可选的原生报告短基线（同时在另一终端运行扫描器）：

```bash
node scripts/extensions/theme-native-acceptance.mjs --production-baseline --output /absolute/new-baseline
node scripts/extensions/theme-native-leaks-observe.mjs --input /absolute/new-baseline --output /absolute/new-baseline/native-leaks
```

主进程结束后可重算报告：

```bash
node scripts/extensions/theme-production-report.mjs --input /absolute/new-production --output /absolute/new-report
```

观察计划在首次执行前保存。不得因结果不理想放宽阈值、清除历史失败或只保存重跑中的通过结果。
