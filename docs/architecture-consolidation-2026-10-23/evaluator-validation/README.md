# 帧求值边界、资源表与本轮验收

本轮产品提交 `9389710`；捕获和序列化 QA 为 `b42e81f`，打包共存诊断开关修订为 `129ef14`，GPU 重绘干预检查修订为 `e2a634b`。独立分支 `codex/architecture-consolidation-20261023`。主工作区没有修改，没有合并或发布；GitHub / Windows CI 按用户要求暂缓。

## 实现范围

`SceneFrameEvaluator` 在 Runtime 的脚本、Pose、粒子和世界矩阵更新完成后，统一发布节点、粒子、材质、指针、灯光、环境色、通用常量、Shader 常量和可见性。Graph 消费已提交的帧；运行时不再在 Graph 入口捕获 Mesh / Material，Graph 不再执行 RuntimeProperty 或音频平滑。Shader ABI 的数值规范化仍由渲染端负责。同一提交重复发布复用原输出，重绘不重新推进求值。

`SceneGeometryResourceTable` 使用弱源键、稳定 ID 和上传版本保存自有 CPU 数组；变化创建新数组，未变化共享该版本，旧帧不会随源属性改变。几何索引、属性、交错属性拆分、morph 数据、绘制范围、分组、包围体、粒子实例数及实例矩阵/颜色进入资源描述。`GraphGeometryCache` 创建自己的 Three 几何与上传数组，版本更新复用上传存储；布局变化、prepare、dispose 和资源退役释放自己的对象。WPE 语义别名写入图端几何，不再改变 Runtime 几何。

这完成了绘制输出和资源所有权边界，**完整纯 CPU Frame Evaluator 仍未完成**：`SceneRuntime.applyFrame()` 中仍保留修改兼容 Three 对象的脚本/变换/Puppet/文本/粒子准备代码，Texture / Video / Canvas 仍由运行时资源适配器提供句柄。Civil clock、事件/随机状态及该准备层还没有成为独立的纯求值内核。Seek 仍是有限步重放，不是任意时间的无状态采样；Legacy 没有删除。

## 验证结果

| 检查 | 本轮结果与范围 |
| --- | --- |
| Node | 824 项：807 通过、17 因本地/原生夹具不可用跳过、0 失败 |
| 发布前端 | 构建及反向扫描通过，普通产物不含 Scene 验收入口 |
| GPU 像素/状态 | Chromium 36 项；macOS 独立 WKWebView 36 项及 6 项颜色哨兵通过 |
| 完整应用浏览器 + 真实 Rust 仓库 | 137 项，0 错误；外部 web / Scene 桥为受控模拟，不能代替原生 |
| 完整打包 macOS 功能/资源 | 12 类路径、264 组、12 次故障注入、100 次选择、四轮释放通过；原 Host RSS 门槛通过，仅涵盖 Rust/UI 宿主 |
| 普通 macOS 包 | arm64 `.app` 构建、严格 ad hoc 签名校验通过；未公证，不代表 Windows 或 universal 验收 |

GPU 检查新增明确的渲染端诊断覆盖：先验证当前输出确实被黑色覆盖，再验证下一提交仍读到先前接受的历史像素。仅改变已冻结的原始常量已不能构成这种覆盖，因此保留原时序测试并补此干预，没有放宽阈值。

首轮打包共存 QA 停在“Active Scene lost diagnostic hooks”：旧 QA 仍要求普通发布包暴露已移除的入口。修订仅让专用 QA 构建显式启用诊断开关，普通发布边界保持原样。首轮失败和修订后结果分别归档。该功能矩阵运行期间存在独立场景采样负载，不能用于安静性能结论。

## 69 场景完整本机回归

本地有 70 份 `type=scene` 项目；`2870486914 / Luna PGR Refresh` 缺少可用的场景入口，被发现器排除。其余 **69 个场景全部**经真实 macOS WKWebView、固定民用时钟 `2024-01-02T04:00:00Z`、默认静音输入，在 0 / 1 / 5 / 10 秒采样。随后用旧产品 `b1094a6` 的独立源码副本运行相同输入；只覆盖捕获启动器和资源根目录配置的 QA 代码，旧渲染产品源码不变。

**276 / 276 张 Graph PNG 逐字节一致，69 个场景的兼容状态及原因也一致。** 前后全部 source / prepared 资源哈希一致。4 个完整兼容门槛通过、64 个保留降级告警、`3509243656` 保留空黑画面/56 项诊断。两版也都保留 `3014351069` 的两项输入资源不可用。候选和参考的捕获命令均因此返回门槛失败，不能把成功生成图片记为兼容性通过。逐景结果、图片/报告哈希见 [corpus-regression.json](corpus-regression.json)。

这属于 NanoMusic 自身回归。两个工作区均缺少 Native 基准清单及帧，69 个可用资源的 Wallpaper Engine Native 当前证据为 **0**；审计命令以失败状态返回。没有将这些 WKWebView 图片登记成 Native 真值，没有生成伪基准。真实 Wallpaper Engine 的全帧、区域、随机/事件、多次采样和时间序列门槛仍未通过。

新启动器支持独立端口、应用身份及明确的 `--asset-root`，不停止已运行的主线程应用。首次隔离运行未配置资源根目录，出现更多 unsupported/空画面，原始失败保留在本机；补同一合法资源根后四个重点场景 12 张图与前版完全一致。资源设置仅写入专属 QA 应用。

原始捕获仍在 `/private/tmp/nanomusic-evaluator-full-corpus`、`/private/tmp/nanomusic-evaluator-reference-corpus`。PNG/大型 Pass 报告未提交，Git 中保留逐项哈希；临时目录不是异机备份，素材原件未移动或删除。

## P4 等字节序列化对照

执行此前 2026-10-18 方案：两组都为无插件 wave、同一自有一小时 WAV、音量/队列/视口/质量、相同冻结标量记录和预编码数组、相同真实 artifact IPC 和时序。A=S 每次 JSON→TextEncoder→Array.from；B=P 直接发送预编码数组。报告中的宿主选择臂都为 A，以保证均不安装插件；控制器 A/B 与 `serialization.mode=S/P` 明确区分实验条件。

冻结 QA 为 `e2a634b`，产品仍是 `9389710`。两组先完成安装包构建并验证签名，再顺序运行；开始计量前，构建、浏览器及全部场景采样已结束。每组 5 分钟预热、两轮 1 分钟负载和 2 分钟恢复，加固定采样保护窗。没有 Inspector、AX、强制 GC、栈日志或缓存压力。

- A 实际 688102 ms，B 688142 ms；每组七个原生点均通过身份、时点、跨阶段检查。
- 每组 52 次写入、49 份唯一 payload：实际文件的字节数和 SHA-256 全部与冻结清单相符，两组完全相同；pending=0。
- 当前运行的插件包/实例全程 0，背景、媒体、控件、队列和事件不变量通过；全部绑定进程退出，清理无错误。

相对各自暖基线，最终恢复点的变化如下，单位 MiB：

| 指标 | A：现编码 | B：预编码 |
| --- | ---: | ---: |
| native malloc | +4.376 | +5.369 |
| WebKit allocator allocated | +3.9 | +5.4 |
| WebKit allocator resident | +7.8 | +23.2 |
| WebContent RSS | +12.969 | +25.359 |

**现编码不是本对照中驻留增长的唯一必要因素。** 预编码也增长且暖基线校正驻留更高；本次不能用“重复 JSON 编码”单独解释增长。共同 IPC、预载/QA 持有、JSC 分配器及 GC 时机仍需区分。单次顺序对照与预载大 payload 本身有局限；没有产品 JS 持有链，没有据 RSS 修改产品缓存或宣告零泄漏。

原始小型标量、脱敏 heap/vmmap、绑定、时点和清理记录已压缩归档；逐项原文/压缩哈希见 [serialization-raw-inventory.json](serialization-raw-inventory.json)。分析与实际字节核对见 [serialization-control.json](serialization-control.json)。用 `scripts/extensions/native-serialization-analysis.mjs <本目录/serialization-raw 的绝对路径> <新输出绝对路径>` 已从归档复算，数值与原件一致。全量出生观察和 payload 原件留在本机运行目录，输入标量源在既有 2026-10-18 归档中。

## 正式验收状态

P4 **未关闭**，不推进 P5、商店、自动更新或发布。冻结 policy 的 SHA-256 不变。仍缺正式 callback/frame-gap P95 与最低帧数、精确显存、最坏合法包及唯一资源/缓存淘汰、进度条键盘/VoiceOver、完整原生外部素材/平台矩阵和 Windows。历史长测只代表当时的候选，本次两臂诊断不能替代新产品的全部长期/性能验收。

下一阶段应分别推进纯求值准备层迁移，以及共同 IPC/已知 QA 根/分配器的定向归属；先取得持有链再修产品。Native 真值需要具有 Wallpaper Engine 版本、资源哈希、受控输入/录制几何和真实帧的基准。不能用本次 276 张零差异图片关闭 Native 或 P4。
