# 数字身份 QA 的完整混合 30 分钟与恢复

2026-10-17。实际运行源码提交 `8f87ba77d10ca594f0b37d9ddb85c8b0073a2fcb`，本地标签 `codex/p4-candidate-20261017-qa-ready`。`run/candidate-run-binding.json`、嵌入模块清单及运行配置绑定本轮应用，不能用后来增加的 boundary/user-paths QA 代替其源码。

前置完整原生共存矩阵 264 组、12 条背景路径、12 条故障路径及四轮各 25 次选择通过。Rust/UI 宿主原门槛下增长 0.09375 MiB，拟合斜率 −7.76875 MiB/轮；这是四轮测量，不能套到后续 WebContent 曲线。自然窗口 1,800,039 ms，31 个检查点、三次原背景轮换通过；恢复 180,011 ms、四个检查点通过。未改负载、阈值、画质或播放行为。

| 进程 RSS（MiB） | 自然窗口首点 | 末点 | 最大值 | 恢复结束前末点 |
| --- | ---: | ---: | ---: | ---: |
| Rust/UI 宿主 | 196.00 | 199.84 | 205.59 | 200.88 |
| WebContent | 271.81 | 303.38 | 303.38 | 304.13 |
| GPU 服务 | 96.58 | 97.64 | 100.91 | 98.13 |

严格同 PID／coalition、实际自然窗口内数据见 `run/soak-analysis.json` 与原始进程样本。首末背景／角色不同，不能把总差当成同态泄漏斜率。GPU RSS 不是 VRAM。

18 个预定原生观察点全部完成，无观察错误。1→15→29 分钟 WebKit 分配器已分配约 103.2→111.0→112.4 MiB，驻留 227.2→241.4→245.9 MiB；恢复 170 秒约 114.3／246.7 MiB。驻留与已分配不等，存在额外驻留，但已分配也增长，不能将全部差异归为分配器、缓存或 GC。被动日志未报告 GC，不能据此断言没有 GC。小夹具缓存对象数不证明载荷或淘汰上界。

恢复开始退役 session 的弱引用为 1，60／120／180 秒自然检查均为 0。Inspector 关闭的 29 分钟及恢复后 context 扫描均未见原生活动 WebGL context，完整解析成功。恢复后两次快照中实际编译类 `Ri`（SceneRuntime）、`Kr`（renderer）、`Ie`（ThemeSession）均为 0。仍有同一个 805 字节 WebGL JS 节点，最短报告路径 `Window → Structure → WebGL2RenderingContext`；不能将其等同仍持有原生 context 或旧 renderer，也不能只靠最短链证明唯一持有者。旧 QA 基线不再保留 DOM。

两份快照记账总量 23,166,619／25,684,700 字节，第二份主要增加 FunctionCodeBlock；两份均含约 16.79 MB 的活动 2D 画布记账。它们是诊断采样后的 JS／原生背衬记账，不是纯 JS 活堆、RSS 或无探针性能。原生 `leaks` 仍报 4 个／1,664 字节，不能标成零泄漏。此前独立 full 栈对照定位过 HIServices 初始化注册；本轮无栈记录，块数相同不能单独确认全部同源。

`diagnostic-journal.json` 明确记录自然／Inspector 边界及目录命名修正。`native-inspector-before-snapshot1` 的原临时目录名含 before-inspector，但实际扫描发生在 Inspector 打开之后，不能用于无 Inspector 结论。

结论：本轮没有复现旧 runtime／session 或带原生背衬的退役 WebGL context，但 WebContent RSS 和分配量剩余增长仍待解释。P4 发布验收、最坏合法资源载荷与淘汰、完整用户路径、正式无探针性能及 Windows 均未因此通过。不推进 P5、商店、自动更新。保留全部旧证据。
