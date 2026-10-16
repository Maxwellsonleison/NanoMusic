# 2026-10-15 解锁后 P4 证据

主记录：[P4 内存复核](../../Plugin_P4_Memory_Validation.md)。本目录的开发态诊断不等于发布构建内存验收，Windows 未执行。数值阈值未修改，P5 未启动。

- `native-30min/`：未经清理计时条目或强制 GC 的完整 30 分钟、100 次切换、三主题计时及原判定器结果。`process-samples.json` 的 WebContent 候选须与 `coalition-process-samples.json` 配合解读。
- `memory-analysis.json`：持续阶段的配对 RSS／footprint、WebKit 分配器摘要和两份原生 malloc 类型摘要的派生值。第 1802 秒的切换边界样本单独保存。
- `timing-control/`：新进程的独立 User Timing 清除对照，包含事前计划、JS 条目计数、原生类型摘要和单独的常规检查；不与主曲线拼接。
- `vendor-inspection.json`：本地 React DOM 版本、开发版计时调用位置和开发／生产版源码摘要；没有修改依赖源码。
- `source-invariants.json`：关键产品源码与此前复核的比较、生产前端产物中诊断标记的排除结果。
- `checks.json` 与文本日志：本次检查范围。此前 Rust 和 macOS 发布构建证据继续保留，不声称本轮重跑。

主运行在新增独立对照分支前已加载应用。其 `source-manifest.json` 记录当时源码；独立对照另存一份。Vite `hmr:false`、Tauri `--no-watch`，没有在主运行中热替换模块。当前工具新增的 `--memory-control` 仅进入独立 DEV 分支，普通 `--soak` 逻辑保持不变。

最初已运行的 VM 观察器载入了不完整的输出过滤函数，`vmmap-00/08/15.txt` 保留当时结果；它们遗漏的 WebKit/JSC 行不能解释为零。补充完整脱敏输出在 `memory-observations/vmmap-early-full-summary.txt` 和 `memory-details/vmmap-full-*.txt`。当前工具已修正过滤并有回归测试，补充元数据说明了这一差别。

malloc 查询不包含对象正文或地址，不启用分配栈，不强制回收；查询可能暂停或触碰目标内存，耗时保留。GC 只监听进程既有日志，零事件不能证明没有 GC。清除条目后的 RSS／footprint 与 malloc 字节须分别解读，不能将差值全部称为缓存。

历史锁屏中断、viewport 不符和 earth 超限在相邻证据目录继续保留。`.txt` 日志是 `.log` 的副本，避免被仓库的日志忽略规则遗漏。
