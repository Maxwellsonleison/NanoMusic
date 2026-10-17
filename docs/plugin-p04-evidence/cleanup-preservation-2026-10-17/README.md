# P4 清理盘点与原地保全

2026-10-17。用户确认：唯一证据继续留在项目内或原位置，暂不迁移。此次只清理可重建的编译缓存；原生 trace、XML、分配 index、成功／失败／中止记录和原始副本全部保留。未运行新的内存对照或性能窗口，不改变已有验收结论。

## 候选与任务核对

只读核对起点为 `0d88cb7232372fea297ada2968241feeb00a1121`，分支 `codex/p4-candidate-20261017`，工作区原本干净。产品源码仍为 `04721827c8bcba4312af8fe685666bc3307ba1a5`，含 `94096bc` 资源句柄释放修复；严格数字身份 QA 为 `98d2b29`，最新带栈诊断实际构建来源 `da970fb`，二进制 SHA-256 为 `d5b27c9c0ba107e551384305d5cefe710e8d225106f64c183c4b1eb06621bf6e`。此次文档／保全里程碑不重新标定旧二进制或扩大其通过范围。

开始及实际删除前均未发现 NanoMusic 构建／测试／应用进程，当前用户可见 `lsof +D target` 为空且无警告。另一个项目 Unlimit 的 Vite 及工具运行进程保留。此检查不承诺捕获检查后任意新启动的任务；实际清理约 4.5 秒，没有并行构建。核对记录为 `processes-before.json`、`target-open-files-before.json`、`cleanup-result.json`。

## 占用及保留清单

单位 GiB=2³⁰ 字节；下表是 `du` 分配占用，原始字节数／逐文件 SHA 见清单。父子目录不可相加，APFS 共享块也不能由 `du` 推导独占物理占用。

| 路径 | 盘点占用 | 用途及处理 |
| --- | ---: | --- |
| `src-tauri/target` | 19.31 → 1.52 GiB | 删除 debug／release／两架构 release 下的 `deps`、`build`、`incremental`、`.fingerprint`；保留全部根二进制及应用包 |
| `src-tauri/target/release/bundle/macos` | 1.13 GiB，36 个应用 | 全部保留并逐文件哈希，包括 reference、普通发布、QA 以及失败／中止候选；不能假设带时间身份的 QA 可由 Git 字节一致重建 |
| `.p4-ordinary-evidence.local/20261017-run1` | 4.44 GiB | 7,112 文件，4,742,362,442 字节；原生性能 trace、完整 XML、配置与探索原件，原地保留 |
| `.p4-stack16-evidence.local/20261017-run1` | 2.50 GiB | 163 文件，2,678,611,458 字节；其中四份原生 index 共 2,595,557,952 字节；完整 App、前端、地址原件及出生记录保留 |
| `.p4-short-wave-evidence.local/20261017-run1` | 0.11 GiB | 198 文件，118,667,802 字节；两组短对照 App、前端、堆及原始采样保留 |
| `.p4-handle30-evidence.local` | 0.085 GiB | 修复后完整混合长测及首次失败 App 均保留；run2 清单为 188 文件／57,021,470 字节，run1 App 另有旧绑定 |
| `/private/tmp/nanomusic-ordinary-matrix-20261017-attempt1` | 4.44 GiB | 与项目内 7,112 文件全部匹配，仍保留原位置，不自动清除 |
| `/private/tmp/nanomusic-stack16-wave-20261017-run1` 及三个 XPC 原生 index | 约 0.29 GiB 目录，另有 XPC index | 四份 index 与项目内副本逐哈希一致；原路径及副本均保留，见 `verified-duplicates.json` |
| 其余 `/private/tmp/*nanomusic*`、系统临时 QA 前端 | 逐目录列于 `directory-inventory.json` | 包含冻结／恢复夹具、真实素材、旧 reference 构建、早期中止和复算产物；本次不删除或迁移 |
| `tests`、`docs`、`node_modules`、`dist`、Git | 保留 | 外部素材、夹具、阈值、依赖锁、当前前端和所有本地里程碑不变 |

清理只使用 `cleanup-plan.json` 显式目录白名单，执行前复核目录 inode、路径无符号链接、活动进程、打开文件及复算通过。跨目录硬链接使单独 `du` 求和偏高，已按唯一 inode 核对。实际 `target` 占用减少 **19,097,034,752 字节（17.79 GiB）**；同时系统 `df` 可用空间增加约 17.11 GiB，后者包含系统其他并发写入，不能视为此次删除的独占物理释放。下一次 Rust 构建会重新生成缓存、耗时增加；清理没有改产品代码。

## 保全与复算结果

清理前后均校验 **2,406 份历史清单文件、7,661 个本地原始文件（7,596,663,172 字节）及全部 36 个发布应用包**，与原清单完全一致。新旧清单本身的 SHA、候选依赖锁／配置及本地 refs 另行记录。旧清单、旧路径及原字节不改写；本次清单建立原地查找入口，**不是迁移、Git 大文件备份或异机备份**。临时目录仍可能被系统清理，当前同卷副本也不能抵御磁盘损坏或换机。

三套离线复算分别通过：普通 OS CPU／GPU 过滤指标、短时进程归属／分配桶／四份上下文图、最新 16KiB 分组／当前不可达块历史／固定身份原生汇总。复算只读历史输入，输出到新临时目录；命令、退出码及结果见 `*-replay.json`。这验证已有结论可复算，不代表新长测／正式性能通过。

完整 XML 可读性单独检查：32 个普通 XML 解析通过；Instruments 内部 1,294 个 `.xml` 实为 zlib 压缩数据，识别格式后解压解析全部通过。初次通用解析失败结果保留于 `xml-readability.json`，修订结果见 `xml-readability-format-corrected.json`；未改原件。12 个 trace 原生 TOC 导出中 11 个成功；旧失败的 `reference-earth-ca-discovery.trace` 仍报缺少 run 数据（本次 export 退出10），与其历史 record 失败范围一致，原件继续保留。详见 `trace-readability.json`，不能用 TOC 成功声称每个事件或精确显存已验证。原生 index 已完整流式读取并匹配 SHA；本次没有从离线 index 重建全部历史地址，已保存栈文本可复算不等于原生日志所有功能已重新验证。

只读工具遇到两项环境问题均在删除前阻断并保留记录：系统 Python 无 `hashlib.file_digest`，改为分块 SHA；`ps` 含非 UTF-8 命令字节，改为替换解码并保持进程／打开文件检查。没有调整产品或验收阈值。

## 查找、恢复与后续顺序

`retention-register.json` 是原地保留入口；`retained-apps.json` 包含 36 个完整应用文件哈希；四组旧 `local-raw-inventory.json` 保持原样；`verified-duplicates.json` 逐项指向原件和同字节副本。`milestones-before.json` 保留清理前 refs。Git 恢复源码／配置，应用包和忽略原件需按这些路径分别取用；不能以 `git checkout` 恢复被忽略的大体积文件。

本轮本地文档／保全恢复点为 `codex/p4-candidate-20261017-preservation`；保留原有全部 refs，不推送或发布。该恢复点仍只包含版本化材料，不包含忽略的大文件。

下一项仍是 [预热后的两臂恢复对照](../stack16-wave-2026-10-17/next-control-design.json)，**本轮未执行**：每臂预热五分钟，两次 60 秒活动／120 秒恢复，每臂 11 分钟；固定 wave，比较无插件与冻结最小三槽包各自预热基线后的同态差额。需先实现独立 QA 适配并绑定新构建，不能用现有禁止插件的 fixed-wave 检查冒充三槽实验。自然窗口不加栈日志／Inspector／强制 GC／缓存压力；只读 malloc／驻留检查按相同时间单独标记，不混正式无探针性能。

随后分别补更多唯一资源与恢复载荷／淘汰上界、进度条键盘与 VoiceOver、正式帧／精确显存及 Windows 实机。32 MiB／4 MiB 每轮仍只适用于原四轮 Rust/UI 宿主检查；不设新 WebContent RSS 门槛。视觉、画质、播放、权限及预算不变，仅有复现与持有链指向产品时才修复。P4 未关闭；Windows 未实测，P5、在线商店及自动更新均未启动。
