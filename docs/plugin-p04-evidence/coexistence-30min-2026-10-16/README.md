# 新共存架构：完整 macOS 应用 30 分钟证据

2026-10-16。详见[验收与归因记录](../../Plugin_P4_Coexistence_Long_Run_Validation.md)。P4 仍未发布验收完成；Windows 未实测、P5／商店／自动更新不推进，冻结 policy 不改。

- `plan-before-run.json`／`policy-before-run.json`：测量前固定规程与原数值门槛。前 30 分钟与三分钟恢复没有 Inspector、显式 GC、缓存清理或压力 API；原生检查有扰动限制。
- `natural-and-diagnostic-run/`：完整打包生产 QA `.app` 构建、ad-hoc 签名、独立标识、真实后端、具体源码副本与输出。编译 devtools，仅在自然／恢复结束后连接 Inspector。自然窗口 1800.037 秒／墙钟 1800.045 秒，31 点、3 次宿主背景轮换、14 次定时角色选择、4 个恢复点；`soak-functional-evaluation.json` 通过。这个包运行的是**修复前**源码。
- `native-observations/`：15 个活动 footprint 点及 3 个恢复点，共 18；其中 6 份完整 vmmap／heap，归属前后核验、耗时、被动 GC 日志与错误记录。没有匹配 GC 日志不代表无 GC。原始 zone 与图形归属数据不等于精确 JS 活堆／显存。
- `natural-memory-analysis.json`：只筛选自然窗口的宿主／WebContent／GPU 曲线；WebContent293.046875→322.453125 MiB，剩余增长不宣告完全归因。分配、驻留、footprint 分开。
- `paired-*`：连接 Inspector 前／后、手动快照前／后、受控移除旧回调后、快照2后及关闭 Inspector 后，七组显式锁定页面 PID66224 的原生检查，排除 Inspector前端。每组 leaks4块／1664字节、退出1均保留；无本轮 MallocStackLogging 栈来源证明。
- `snapshots/*.json.gz`：两份原始 WebKit Inspector v3 活堆，未裁剪或改写；provenance 保存原始／压缩摘要。报告总量包含粗略原生／WebGL估算，不能当纯 JS、RSS或VRAM。对应 UI 请求及保存、删除过期回调脚本、语义路径和派生分析在 `natural-and-diagnostic-run`。
- `scene-class-provenance.json`／`session-class-provenance.json`：通过实际生产 bundle AST、方法与SHA绑定本构建的 SceneRuntime=Ri、ThemeSession=Fe；不可跨构建硬编码类名。语义证据为 `Window.__nanomusicSceneTrace/DownloadGraphPassEvidence→Function→JSLexicalEnvironment.h→Ri`。
- 受控删除仅在自然窗口后对这份独立 QA 应用的 11 个已过期 Scene 函数实施。快照1中 Ri／renderer各1，删除并再次快照后各0；Fe两次均0。该可达保留得到确认，但128MiB级估值下降不等于等量真实RSS释放；剩余 WebGL内部根和图形载荷继续待查。
- `StaticSceneCanvas-before-cleanup.tsx.txt`／`before-product-source.json`：产品修复前原字节与受保护文件摘要。`source-after-fix/`、`source-after-fix-sha256.json` 和 `protected-source-comparison.json`：仅 Scene 卸载诊断回调所有权清理改变了已存在的受保护产品文件；新 helper 单独记录。App／主题绘制算法／播放／CSS／限额／policy／Rust入口及仓库未改。
- `fixed-regression-attempt1/`：241组后，Scene 仍挂载时瞬时RAF1→2失败，其余释放断言通过；完整失败保留，不放宽门槛，不把失败写成确定的泄漏或已确定的噪声。
- `fixed-regression-attempt2/`：同源完整生产 QA 短复跑264组、12次故障、100次选择／4轮释放、网页真实接收及原宿主RSS门槛通过；额外证明Scene活跃时11个钩子存在、离开后0。**不等于修复后已重跑30分钟。**
- `frontend-final.txt`／`extensions-final.txt`：752项通过，含扩展121；`targeted-tests.txt`／`cleanup-typecheck.txt`／`contracts-final.txt`：生命周期所有权、迟到清理、新规程负例、类型与契约检查。相关Rust文件未改，105通过／5既有忽略沿用先前明确范围，不声称本轮重跑该库测试。
- `production-build-final.txt`／`production-entry-check.json`：普通前端重新构建且不包含新增长时入口、QA按钮或接收探针。普通产品仍保留活跃 Scene 的既有诊断能力，关闭 Scene 时清理其所属函数；未以“无新增 QA入口”声称删掉全部原诊断代码。
- `prior-validation-summary.json.txt`／`prior-platform-matrix.json.txt`：更新根汇总前原文；根历史替换对象原值保留。`summary.json`／`platform-matrix.json` 分开记录已完成和未完成范围。
- `cleanup.json`／`natural-run-process-exit.json`：自然运行、两个短测及对应WebContent／GPU均退出，监控与临时防休眠进程停止；QA库／大媒体夹具留在本机临时目录，未动正式库、不主动结束共享系统进程。
- `inventory.json`：此目录逐文件字节与SHA，排除自身。

原始大音视频不加入Git，可用生成器重新建立；容器摘要可能随AVFoundation元数据变化，以本轮清单为准。修复后全长复测、最坏合法负载、剩余WebGL／WebContent归因、RAF单点计数波动、完整外部语料／无探针性能及Windows继续待验证。
