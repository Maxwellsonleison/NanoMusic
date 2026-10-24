# 解锁后的 macOS 原生续验（2026-10-24）

产品仍为 `68349d0`；本轮 `2815d91` 修订显式组件 QA 入口和审查器，`971f97d` 修订静态捕获的初始化时钟。没有修改场景渲染、插件能力、播放策略或验收阈值。独立优化工作区运行，未修改主线程工作区。P4 与完整 CPU 求值层均未关闭，GitHub/Windows CI 继续按用户要求暂缓。

## 原生完整 App 边界窗口

独立打包的生产模式完整 App，真实 Rust 仓库、IPC、资源协议和 WebView；使用显式探针，包括逐次粒子绘制计数。因此这是带探针的功能/资源验收，不是普通发布包的性能结果。

- 12 类背景 × 22 个操作，共 264 组；12 次故障画布恢复、100 次实际选择、四轮释放检查通过。原生 Rust/UI 宿主的原有四轮 RSS 门槛通过；不包含 WebContent 或显存。
- 自然运行 **600064ms**（独立墙钟 600067ms），31 个采样点；三次背景切换保持原计划。随后恢复 **180045ms**，四个恢复点。所有规定的播放、控件、背景和释放检查通过，未连接 Inspector、未强制 GC 或施加缓存压力。
- 活动定义包含 64 项贡献（含 preset）、32 层和 2048 粒子；实际回执记录完整 2048 次粒子绘制，画布不超过规定的 1920×1080。32 个设置项来自上一轮的独立检查包，本次自然窗口未激活该检查包。
- 128 个自有 1024×1024 唯一输入图像；两次独立网页均完成 128 次唯一加载、32 次重复访问及随后 30 秒观察，失败数为零。原生包预检累计 3200 次解码且无失败。这些是不同用途/轮次的计数，不是 3200 个唯一图像。
- 最终实例和 staging 均为零，专属宿主、WebContent/GPU、监视器及防休眠进程已退出；普通应用存储未触碰。

详见 `raw/boundary-unique-resource-evaluation.json`、`raw/boundary-evaluation.json`、`raw/boundary-result.json.gz`、`raw/boundary-resource-receipts.json.gz` 及 `raw/boundary-source-bindings.json`。原始通用功能审查器的 `longRun: not run` 表示该审查器本身不计算自然窗口；本窗口由独立边界审查器按原计划复核，未改写原件字段。

归属进程的诊断观察见 [process-observations.json](process-observations.json)：WebContent RSS 在自然起点/终点/恢复末点约为 **574.39/595.70/597.06 MiB**。恢复后未回到自然起点；没有取得产品 JS 持有链或缓存淘汰归因，不能宣告内存稳态或据此修改产品。名义 RGBA 512MiB、弱 DOM 引用和 GPU 服务 RSS 都不是实际解码缓存驻留/淘汰或精确显存证据。

## 组件计时

初次启动失败的原因是旧完整验收程序尝试激活留存迁移用的 format 1 包。当前产品按设计拒绝该激活；失败原件以 `raw/failed-retired-v1-*` 保留，没有改写为通过，也没有重新开放旧包启用。

新的显式组件入口复用相同的交替顺序、种子和冻结 policy，比较冻结旧分发组件与当前 VisualThemeHost。两侧共用当前主题实现和样式，不是整套历史 App 的重建对照。当前格式插件的共存/释放由上面的完整 App 矩阵独立验证。

生产模式 React、原生 release 宿主、静态回环页面；它不是嵌入资源的普通签名产品包。1280×820 CSS 视口，实际 DPR 为 2，绘制策略 pixelRatio 为 1。wave/spatial/earth 各三轮、共 18 个采样臂；每臂预热 1500ms、采样 2500ms，最少 150 个不同显示时间戳。

| 主题 | 旧/新回调 P95 | 原回调上限 | 旧/新帧间隔 P95 | 原帧间隔上限 |
| --- | --- | --- | --- | --- |
| wave | 1 / 1 ms | 1.5 ms | 18 / 18 ms | 22 ms |
| spatial | 1 / 1 ms | 1.5 ms | 18 / 18 ms | 22 ms |
| earth | 1 / 1 ms | 1.5 ms | 18 / 18 ms | 22 ms |

三项均通过原门槛。这里的计时具有毫秒级量化，不能据相同的显示值推断亚毫秒等价。连续音频来源保持、时间前进、清理通过。组件入口不执行插件资源轮次或宿主 RSS 门槛，这两项明确标为未测；不把它们记为零或通过。

最终原生 WebView GPU 时序检查 36 项、哨兵 6 项通过；最终 Node 共 839 项，822 通过、17 跳过、0 失败，原件见 `raw/wkwebview-final.json` 和 `raw/node-final.log.gz`。

QA 审查新增缺失作用域/音频连续性/清理/错误记录和重复轮次的拒绝检查，11 项针对性测试通过；类型检查、普通前端构建和发布边界检查通过。旧格式样例字节与冻结 policy 不变。计时入口增加临时防休眠和运行中锁屏检查；遇到锁屏即保留不完整证据并停止给出计时结论。

## 最终场景与保留项

初次解锁后完整捕获 69 景/276 张 Graph 图；与旧产品 `9389710` 的存档比较，268 张逐字节一致，八张差异集中于 `2256909779`（Timeless）和 `3288381550`（神里绫华）。兼容性诊断和资源不可用记录相同，原件见 `raw/corpus-original-comparison.json`，没有将差异改写为零。

随后在同一白天环境，以未更改渲染代码的旧产品 `b1094a6` 重新捕获这两个场景，八张图全部与当前产品相同，见 [same-environment-controls.json](same-environment-controls.json)。源码检查发现旧捕获器在 `load()` 完成后才固定民用时钟，而加载已经推进脚本并保存可恢复基线；跨图层查询可以保留初始化时的日夜状态。只在截图前固定时间并不能消除它。

`971f97d` 将静态及属性变体的时钟固定提前到加载前，增加初始化时间字段；显式 live startup/音乐/视频探针仍保留实时初始化。普通发布边界检查通过，这个模块不进入普通发布资产。相同白天环境下，该 QA 修订前后的当前产品 69 景/276 图全部一致，见 [clock-fix-daytime-control.json](clock-fix-daytime-control.json)。

修正后的当前产品与旧产品分别完成完整 69 景，0/1/5/10 秒共 **276/276 张 Graph PNG 逐字节一致**；输入、初始化时间、资源准备标识、全部未决诊断和资源不可用清单相同。逐景报告及图像哈希见 [corpus.json](corpus.json)。旧版的 42 份场景实现文件与 `b1094a6` 精确相同，仅叠加 QA 时钟/启动器；绑定和可检查补丁见 `raw/pinned-reference-source-check.json`、`raw/reference-qa-clock-overlay.diff`。

兼容门槛仍为 **4 通过 / 64 有界降级 / 1 未支持空黑**；`3509243656` 的空黑与 56 项诊断保留，`3014351069` 的 `pass:595:base`、`pass:603:base` 输入不可用仍保留。两次捕获命令均以兼容门槛退出码 1 结束，完整索引均包含 69 份捕获报告，未把退出码改为 0。原 51 景部分结果留在上一轮，本轮没有拼接它们。

这是 NanoMusic 本机新旧实现回归，不是 Wallpaper Engine 原生真值，也不证明所有场景已兼容。

仍需：完整普通产品/P0 的 OS/GPU 性能对照、精确显存、浏览器解码缓存淘汰及未覆盖的最坏组合、VoiceOver、Windows；完整 Frame Evaluator 中的 VM/Puppet/粒子准备迁移仍待完成。用户暂无真实 Wallpaper Engine 环境，其原生真值保持 **0/69**。未启动 P5、发布、商店或自动更新。

## 复算与归档

本目录保留小型 JSON/压缩原件、源码/构建绑定及哈希清单；原始壁纸和大型 PNG 不提交。完整本地原件位于 `/private/tmp/nanomusic-native-unlocked-*20261024`，临时目录不构成异机备份。

只复核已归档证据（不启动应用、不写入仓库）：

```text
node docs/architecture-consolidation-2026-10-23/native-unlocked-validation/verify.mjs
```

原生入口继续使用新的绝对输出目录：组件计时为 `theme-native-acceptance.mjs --production-timing`；当前格式完整 App 为 `theme-native-coexistence.mjs --boundary --natural-only`。旧默认 format 1 全流程保留为历史诊断，不能作为当前插件模型的验收入口。

离线脚本核对归档哈希及已记录的原生门槛，图像部分检查报告中的 SHA 对，不声称仓库内含原始 PNG。若本机完整原件仍在，可重新读取实际图像与报告：

```text
python3 docs/architecture-consolidation-2026-10-23/native-unlocked-validation/raw/compare-pinned-corpus.py /private/tmp/nanomusic-native-unlocked-pinned-candidate-20261024 /private/tmp/nanomusic-native-unlocked-pinned-reference-20261024 /private/tmp/nanomusic-recomputed-corpus.json
```

最终聚合范围见 [validation.json](validation.json)；源文件作用域见 [source-scope.json](source-scope.json)，归档校验见 [inventory.json](inventory.json)。QA 窗口、监听端口和专属进程的退出检查见 `raw/final-cleanup.json`。
