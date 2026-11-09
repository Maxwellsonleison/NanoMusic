# 生产渲染运行态 P4 证据

主文档：[生产运行态内存复核](../../Plugin_P4_Production_Memory_Validation.md)。Windows 未执行，正式 P4 与完整产品 `.app` 验收继续待完成。

`native-30min/production-build.json` 保存实际 Vite 构建图中的 React 模块和产物摘要；`theme-p4/production-runtime.json` 保存页面运行标志。`native-profile-observation.json` 记录实际加载的 release 可执行文件，`source-manifest.json` 保存二进制与源文件摘要。不要将 loopback 静态加载和显式测试视图写成签名产品 `.app` 的完整验证。

`theme-p4/followup.json` 的活动 30 分钟和 `productionRecovery` 分开；后者是回核心后的 120 秒，不计入活动运行时长。后续 100 次切换与三主题计时保存在 `native-acceptance.json`，原判定器结果保留不改。各进程通过单独的 coalition 证据归属，不能单凭候选 PID 解释内存。

`production-memory/` 保留第 1／15／29 分钟，以及回核心后约第 1／60／110 秒的 footprint、完整 VM 和 malloc 类型摘要。`memory-observations/` 保存每两分钟的配对曲线；第 30 分钟边界之后的数据不混入持续阶段净增长。`memory-details/` 保存被动 GC 日志观测和选定 VM 摘要，零日志不代表零次 GC。

`native-leaks/` 是回核心后约 85 秒的原生 malloc 可达性扫描。无对象正文、地址、栈记录或 memory graph；只读查询仍可能暂停／触碰目标。最后一个恢复堆摘要发生在扫描之后，其驻留值可能受扫描影响，不能自动称为完全无干扰的自然恢复。扫描不能穷尽 JS cell 或仍可达保留。

最终内存分析使用回归测试后的解析器重读原始文本。首个在线摘要的类行正则遗漏 C++ 类型，原始字节未受影响，后续在线摘要沿用已载入的解析函数；不修改原始 JSON。`parser-correction.json` 记录修正及首个摘要重算，最终分析补全全部 C++ 类型。通用 VM 观察器原先固定写有 debug 运行态标签，这是旧文案；实际运行态以构建图、页面标志和加载的二进制为准，未来工具文案已改为中性表述。相关源码摘要在 `observer-source-at-launch.json` 单独保留。

计划与运行态记录在执行前写入相应目录。原始日志另存 `.txt`，避免仓库的 `*.log` 忽略规则遗漏。历史开发态、锁屏中断和 earth 超限继续保留在相邻目录，没有追溯改写为通过。

主扫描报告 4 个／1664 字节原生不可达分配；短核心基线也出现相同类型和大小结构，不据此声明来源已定位。`core-baseline-initial/` 保存首次两分钟采样及 runner 的收尾判定错误：它误用了完整检查项数量，页面、资源与扫描已完成，但工具退出码 1；修正后的有界重跑在 `core-baseline-recheck/`，不覆盖首次原始记录。两次短基线均不计作长时或 p95 验收。
