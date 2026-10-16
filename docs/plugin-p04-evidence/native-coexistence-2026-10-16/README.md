# 完整 macOS 应用原生共存追加证据

2026-10-16，当前格式 2／原背景共存范围。解释及矩阵见 [原生验证记录](../../Plugin_P4_Native_Coexistence_Validation.md)。P4 发布验收、Windows、无探针性能、新格式长时／最坏负载仍待验证；P5、商店、自动更新未启动，冻结 policy 未改。

- `summary.json`：当前严格依据为第 7 次：12 路径、264 组、12 次故障、100 次选择／四轮释放、网页端实际接收及宿主 RSS 原门槛均通过。早期缺失／不合规采样仍保留当时范围，不使用新断言覆盖旧结果。
- `attempt-6`：解锁后的完整生产 QA 包复跑，264 组、网页 ready／真实发送／端口关闭及宿主 RSS 通过。没有网页端接收摘要及读取 RSS 前后阶段双核验；以其保存的判定器版本解释结果。
- `attempt-7`：本轮最终严格复跑，当前独立判定器全部通过。自有网页经原兼容 API 实际收到 25 份音频与 4 份媒体快照，128 项合法音频、标题／播放／时间线正确；22 操作保留文档身份及接收状态，离开后端口关闭。宿主最终发送 240／38 份，不把发送数当网页最终接收数。五个同 PID、前后阶段一致的点：235.828／217.391／194.203／197.016／198.141 MiB；原尾部增长 −18.4375≤32、斜率 −9.575≤4，单位分别 MiB、MiB／轮。
- `followup-source/`／`followup-source-sha256.json`：最终 QA 探针、夹具、运行器与独立判定器副本。只新增 QA 观察／接收摘要和严格取样检查；受保护产品文件与上轮终点摘要一致，见 `before-followup/product-invariants.json`。
- `attempt-1`：初始化试图观察不可写 SDK invoke，0 组，失败／清理／源码保存。没有修改 SDK 安全属性。
- `attempt-2`：spatial 21 组后，在过早 DOM 脱离采样上失败；原始结果、即时尺寸、源码和清理保存。
- `attempt-3`：实际成功的完整生产 QA 应用原始结果、四轮资源、12 次故障尺寸、100 次选择、源代码、配置、签名、进程与日志。Scene 是自有真实 PKG，歌曲视频是实际播放器路径。RSS 阶段有跨活动期标签，不能当冻结 RSS 验收通过；尚无 iframe ready／音频桥正向证明。
- `attempt-4`：加入网页／端口观察后，197 组完成，在外部视频的弱引用总数相等断言上失败（2→1）；不是播放器崩溃，不删失败。该轮尚未覆盖修订后的逐元素来源检查，第 6、7 次已独立复跑通过。
- `attempt-5`：锁屏预检，0 组，没有启动应用／监控。当时请求解锁；其后另开第 6、7 次，未覆盖此目录。
- `attempt-*-console.txt`：各运行器的控制台记录。每轮原始源码副本证明其断言版本，不能以最终工具代码反推早期运行覆盖了新增检查。
- `native-ui-tunnel.json/png`：第四轮 tunnel 的代表实际 UI 观察。第 6、7 次各有真实网页 AX／截图；其 AX 中临时 QA 会话 token 已标注遮盖，原始本机临时文件仍保留。第 7 次其他两张实际内容为准备歌曲视频时的音频界面及歌曲视频后恢复音频，按内容命名；标题可能仍显示上一阶段，不能以文件或标题代替 Scene／歌曲视频的逐项截图验收。强矩阵断言来自应用内探针，与普通无探针发布 UI 冒烟分开。
- `fixture-inventory.json.txt`、`fixture-compose.swift.txt`：自有／生成媒体、格式 2 两版本包和实际 Scene 的逐文件摘要／组合源码。大视频／音频夹具未放入 Git；本机 `/tmp/nanomusic-native-coexistence-fixtures-20261016` 保留，生成器可重建。媒体容器摘要可能随 AVFoundation 元数据变化，以各轮 inventory 为准。视频组合日志在夹具目录 `video-composition.txt`（如有归档副本则另存）。
- `frontend-final.txt`：748 通过；`extensions-final.txt`：其中扩展 119 通过；`evaluator-tests.txt`：独立判定器拒绝缺失／重复检查、非生产态、无故障清理、无网页消息、端口未关、资源残留、混合 PID 及超原 RSS 阈值。`contracts-final.txt`、`typecheck-final.txt`：契约及类型检查通过。
- `ordinary-release/` 与 `ordinary-build.txt`：普通生产 dist、完整普通 `.app` 构建及签名核验；`dist-absence.json`／manifest 记录没有新矩阵入口、探针、alias，锁屏期间未再次启动普通包，不计为新 UI 实测。原有 Scene 诊断工具仍按既有构建行为存在，未以“无新增探针”声称删除全部原诊断代码。
- `before-source.json`、`source-comparison.json`：本轮起点与终点摘要；受保护产品文件中仅附加画布 context 失败显式释放发生变化。App／原主题／播放器、CSS、调度、限额、policy、Rust 仓库及命令保持本轮起点摘要。
- `final-source/`、`final-source-sha256.json`：上轮结束时工具、断言及产品修正文本副本，保留其当时尚待复跑的范围；最终版本与已实测结果见 `followup-source/` 和 `attempt-7`。
- `prior-validation-summary.json.txt`、`prior-platform-matrix.json.txt`：本轮修改根汇总前的原字节副本。根汇总中的历史替换数据仍原值保留；首轮共存目录不改写。
- `cleanup.json`：各已运行应用／监控／临时防休眠进程均退出；独立 QA 仓库及夹具保留，正式用户仓库未操作。不主动结束共享 WebKit 服务，不以主进程退出推断所有系统缓存已释放。
- `before-followup/`：用户解锁继续前的原生记录、文档、根汇总及旧 inventory 快照，不回写先前失败。新增 `followup-frontend.txt`／`extensions`／`contracts`／`build` 对应当前 748（含扩展 119）通过、契约及普通前端构建；`followup-production-entry-check.json` 确认网页接收探针没有进入普通 dist。
- `receipt-fixture-*`：第 7 次新夹具的清单、AVFoundation 组合记录与网页文本；原夹具不覆盖。网页 QA 摘要只被探针观察，不在产品消息桥注册新命令。
- `followup-process-exit-observations.json`：两轮被核验的宿主／WebContent／GPU PID 在各自结束后均不再存活；没有主动结束共享服务。`followup-process-residency-diagnostic.json` 为全短运行驻留范围，不能当静置尾部、JS 活堆、分配器／缓存归因或 GPU 显存门槛。
- `inventory.json`：本目录逐文件字节／SHA-256，排除自身；此前 inventory 原文保存在 `before-followup`。

WebContent、GPU 与宿主 RSS 分开采样。短功能探针会记录报告和计数，其内存开销不能混成普通产品泄漏结论。旧替换模型的缓存、JS 堆、30 分钟和 4 个／1,664 字节原生分配结论保持各自历史范围。
