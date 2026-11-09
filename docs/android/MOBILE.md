当前Android M3包已更新为 **`fa74471b04175c55630722cc952a272cf564fc8961e576e3e76bf02f0419b9f3`**，源码`d422d86557b2cf9752038e08022ba62511008c83`。Android限定平面图前缀生命周期与FontFace所有权修复已复验；含model/Puppet栅格图保持原顺序，未降低画质或音频保护。新包70Scene/8代表视频双向、12严格像素、546原始资产、同实例恢复、865核心及macOS构建/临时签名通过，并完整采集20分钟；20分钟平均6.88次提交/s，内存/温度/最低帧率及部分短窗口桥接门槛未过，**整体M3仍PARTIAL**。完整76视频/132普通性能/特殊深验收本轮未重跑。详见[当前报告](CLOSEOUT.md)与[逐项证据](gpu-performance-verification.json)；下文其他SHA均为历史，不能继承为当前包通过。

# Android M1 → M2 → M3

最新收尾包为 `7667f30c81094a797428f0e6cf065d037dcf255d5e8c31b4ce1cada9ba0d1b93`，源码 `3127bd26`。新包修复自动网络校时导致的已观察收听区间遗漏，保留历史1次/5003ms损失；安卓窄屏警告不再覆盖迷你播放器。原地升级、真实60次并发同步、历史警告横竖屏操作、856脚本、113Rust/5忽略、11JVM、macOS构建及临时签名通过。其余短测、30分钟后台、20分钟重场景与全资源验收顺序执行中；以 [当前收尾报告](CLOSEOUT.md) 和 [任务状态](closeout-tasks.json) 为准。以下8da、b48及更早数据均为历史，不能继承为当前包通过；M3仍PARTIAL。

## 历史阶段记录


当前安装包已更新为`8da8fc5442729e287cf6c331623185b5fbc385eed127d6fd006c71700fec020f`，源码`c34f9fc`，407文件快照及独立记录位于`tests/.android-closeout/journal-v7/`。修复真实并发同步锁升级冲突及恢复后残留的临时错误提示，未改变渲染或PCM/FFT。新包60次真实并发同步0错误（旧包7/60），升级保留3首音乐/149资源/固定历史统计。核心856、Rust113通过/5忽略、JVM9、macOS构建与临时签名通过。新包短时与长期/全资源验收顺序进行，不继承下方旧包结果；M3仍PARTIAL。

历史v6收尾包为 `b48e659c5e30841ecf5ddfc6b3421db7413dba32848a1ce2259537aa852c917c`，407文件源码快照及独立验收在 `tests/.android-closeout/journal-v6/`。新增后台收听记录：播放服务独立线程写入有8192行上限的WAL队列；前台另行同步，通过同事务收据防止重复计数，仅在统计提交后清理已关闭区间。PCM/FFT、500ms保护、GPU帧数约束与渲染资源规格不变；桌面计时器保留。真实M4A短测已验证跳转不膨胀时长、暂停不计时、循环只记一次、界面进程缺席20秒后不重复记录；固定结束时间窗口另存原始证据。新包升级保留原3首歌曲、149资源和固定过去区间统计，冷启不会擅自播放；6次渲染器退出、9步烟测、真实焦点、12次PCM、854项脚本、9项JVM、Rust112通过/5忽略、macOS构建与临时签名检查通过。同包30分钟后台（15分钟主页+15分钟强制IDLE）已通过：原生累计1799.843秒、持久统计1804.020秒，覆盖100.23%，0写入错误/遗漏/容量拒绝，休眠设置与原状态恢复；20分钟重场景和全资源回归继续进行，**M3仍PARTIAL**。旧包451的30分钟原生进度约1800.6秒，但旧界面统计只记68.3秒，这是本次修复依据，不是新包通过证据。

当前收尾任务与状态见 [closeout-tasks.json](closeout-tasks.json)。历史恢复验证包 `451bc046b76e00a15457ba8579f8d3c53c8f6716a5add6377014c5a0196b82dd` 补上 Android 16 禁止后台弹出恢复页面的边界：后台失败时清理界面进程，音乐服务保留；下次由用户打开时创建新界面并说明恢复。新包六次真实渲染器退出验证通过，覆盖前台播放/暂停、重复进入、后台播放和后台暂停后重开。暂停后台的首次调试连接超时发生在注入之前，不计为通过；随后通过确认归属的独立 WebView 进程执行真实退出验证。9步界面烟测、真实音频焦点、852项核心测试、6项Android JVM测试、macOS构建与签名通过，Rust为108通过、5忽略。源码401文件快照、APK与原始记录位于 `tests/.android-closeout/recovery-v4/`。

普通Scene脚本健康度与CPU耗时已在宿主采样器补齐，无像素读回或Pass重放；当前包31秒短测可取得真实脚本数据和完整请求计数。这不代替重场景长测。上一恢复包77792的20分钟实际M4A音乐结果为3.95次完整帧提交/秒、PCM99.61%、13次过期丢弃，仍未达标，不能继承为新包验收。两个缓存原型无稳定收益或存在退化，均未采用。自发SIGTRAP根因、普通Scene流畅度、实际呈现/音画/受控功耗仍有缺口，M3仍PARTIAL；以下e9数据是最近一次完整全库性能基线。Android CI配置已推送，但GitHub账户账单/额度限制使云端任务未启动；当前407文件源码已另行完成未签名Release构建（95827ea0），包信息、ZIP与ELF 16KB对齐检查通过；该产物未安装，不能继承Debug运行结论，正式签名仍待配置。

最新结果见 [目标生命周期与脚本优化报告](MATERIALIZED-LIFETIMES.md)。新e9包重新完成70 Scene双向烟测与66普通Scene冻结对照，最低门槛为50/132窗口、双向25/66场景；同包OFF/ON/OFF总体中位仅1.01×，仍未解决绝大多数普通场景卡顿。局部减少了目标初始化与无用图层快照；20分钟重场景约2.85次提交/秒、PCM约89%，另有一次WebView崩溃，**整体M3仍为PARTIAL**。特殊3D深度优化继续暂缓。机器状态见 [gpu-performance-verification.json](gpu-performance-verification.json)。[上一轮29/66报告](ORDINARY-SCENE-PERFORMANCE.md)及本页下方均为历史，不可继承为新包通过证据。

后续的 Android 自动全屏、播放器控件与歌词链接适配，以及当前导入库全部 Scene/视频的逐项真机回归，见 [沉浸布局与场景回归](IMMERSIVE_SCENES.md)。本页保留 M1–M3 的历史证据。

Earth、Three Body、UnclePanda 的独立 3D 模型接入与后续真机验收见 [Android 独立模型](MODEL3D.md)。

重场景原生 PCM、桥接、脚本及 GPU/合成队列的后续定位、最小优化与最终真机结果见 [模型报告后续调查](MODEL3D.md#重场景音频与帧调度2026-10-27-后续调查) 和 [机器可读性能证据](audio-performance-verification.json)。桥接超时修复和完整渲染回归已通过，重场景稳定 30 FPS 仍为未达成；本页早期 M3 数据保留为历史记录。

重场景约 6 帧的后续 GPU Pass 测量、静态缓存/合批取舍和 Android 需求裁剪，见 [GPU 后续报告](MODEL3D.md#重场景-gpu-pass-与需求裁剪2026-10-27)。同包对照确认 UnclePanda UI 2 的横竖屏完整帧提交率提升，原始模型/效果/分辨率保持；静态缓存原型无收益，已移除。

历史需求裁剪和驻留优化证据：[gpu-performance-verification-before-ordinary.json](gpu-performance-verification-before-ordinary.json)。该历史包曾完成 70 Scene 横竖屏、17 个模型像素等检查；最新包的复验范围与缺口必须以普通 Scene 性能报告为准，不能套用历史通过项。

工作分支：`codex/android-mobile-integration`，承接尚未提交的 M0 改动。M0 历史 APK 已原样保存在 `tests/.android-m0/artifacts/NanoMusic-M0-debug.apk`，避免被后续构建覆盖。

## M1：已实现并完成核心真机验证

- 原生 Tauri Android adapter 使用 `ACTION_OPEN_DOCUMENT`，支持多选音频、取消、持久只读 URI 授权和逐文件错误。
- 按 URI 的 SHA-256 分配应用私有目录，64 KiB buffer 流式复制、临时文件完成后重命名。来源 URI、显示文件名、持久授权结果保存在私有 `source.json`。原媒体只读，`content://` 不会冒充文件路径。
- 实际副本进入共享 Rust/Lofty/SQLite 音乐库；应用重启后可直接访问副本。原始文档撤销授权不会使已导入副本凭空失效；重新读取来源需要有效授权。
- 支持为当前歌曲选择 `.lrc`，限制 2 MiB，写入同名私有副本；复用歌词解析与播放时间契约。媒体单文件上限 2 GiB，错误不会报告为导入成功。
- 未请求整个共享存储或 `MANAGE_EXTERNAL_STORAGE`；M1 首版选择 SAF，不实现全盘 MediaStore 扫描权限。

真机证据位于 `tests/.android-m1/`：

| 检查 | 实际结果 |
| --- | --- |
| 系统文档选择与持久授权 | PASS；真实 `content://com.android.providers.media.documents/...`，persistedReadGrant=true |
| 文件副本 | PASS；电脑源文件、手机共享目录副本、应用私有副本 SHA-256 一致 |
| 元数据 | PASS；WAV 30 秒；真实 OGG `I hate me` / `Lily.μ`，261265ms |
| 批量/重复导入 | PASS；同 URI 使用同目录和 SQLite 主键，没有生成重复歌曲 |
| 取消 | PASS；库数量不变，无操作错误 |
| 冷启动恢复 | PASS；私有库记录保留且可访问 |
| 前台基本播放与暂停 | PASS；实际 WebView Audio 播放，进度 1.250667→2.785092 秒，暂停后停止 |
| LRC | PASS；4 行已导入并读回原文，消费现有共享时间轴 |
| 基础 UI smoke | PASS；9 步，包含真实系统选择器与取消 |
| 桌面回归 | macOS app 构建成功；Rust 107 PASS / 5 ignored；扩展 136 PASS |

M1 限制：一首原桌面库中的 M4A 仍只有文件名回退、无 Lofty 时长；不把它算作完整格式验收。WebView 播放的结束/重新加载曾触发旧的媒体错误分支，现已避免可读副本因 codec/abort 错误被删除库记录；M2 用原生权威状态替换该临时播放路径。空间歌词在手机的默认 3D 排版明显过大，留给 M3 调整，不能据此声称可视化已兼容。

## 真实库复制

用户授权后，按只读来源复制到手机独立目录，未覆盖原桌面库：

| 电脑来源 | 手机目录 | 文件数 | 逻辑字节 |
| --- | --- | ---: | ---: |
| `~/Music/音乐库/音乐` | `/sdcard/Music/NanoMusicLibrary/音乐` | 783 | 6298804920 |
| `~/Music/音乐库/bilibili` | `/sdcard/Music/NanoMusicLibrary/bilibili` | 65 | 305126519 |
| `~/wallpaper scene` | `/sdcard/Download/NanoMusicVisualLibrary/wallpaper scene` | 1112 | 13856536709 |
| `~/we engine/assets` | `/sdcard/Download/NanoMusicVisualLibrary/assets` | 2945 | 79577924 |

ADB 均报告 0 skipped；各目录抽样哈希与来源一致。详细清单和核对保存在 `tests/.android-m3/source-transfer-inventory.json`、`transfer-verification.json`。473 条桌面歌曲已在复制后交给系统媒体扫描器登记，以便 ColorOS 文件选择器查找。**复制到共享目录和被本应用授权导入是两个步骤；Wallpaper Engine 文件就位不代表可以播放。**

## 已复现的问题与修复

1. Tauri Android `app_data_dir()` 实际为 application dataDir，而 Kotlin `filesDir` 是其 `files/` 子目录；首次索引失败“不是可读取的目录”。按实际 SDK 实现修正 scanner 与 asset scope，保留已复制文件后复测通过。
2. ColorOS 的最近文件/搜索依赖系统索引，ADB 复制后不会自动出现；仅对本轮复制的音频调用系统媒体扫描，再使用真实 SAF 页面选择。
3. 原错误提示只属于播放页的问题沿用 M0 共享可关闭错误提示；部分失败明确显示。
4. M2 首次 Kotlin 构建发现 Tauri 生命周期回调参数是 `AppCompatActivity`，不是 `Activity`；按已安装 Tauri API 修复。

## M2：原生播放核心验收通过，硬件与长期场景未完全验收

Media3 1.11.1 / ExoPlayer + MediaSessionService 拥有队列、位置、循环、随机、音量和定时停止状态。为读取 Media3 的 Kotlin 2.2 metadata，仅升级 Android 工程 Kotlin 插件至 2.2.0；前端锁文件和 Cargo.lock 没有升级。播放器运行于独立的 `:playback` 进程；共享 React 通过 MediaController 适配器控制。Android 不启动 HTMLAudioElement 或第二个 Web MediaSession，桌面继续沿用原播放管线。

| 实测项 | 结果与证据 |
| --- | --- |
| 播放、暂停、进度、队列、跳转 | PASS；`tests/.android-m2/native-playback-result.json`、`queue-seek-codecs.json`，原生进度推进，UI 可跳转至约 15 秒 |
| 实际媒体 | PASS；WAV 30000ms、真实 OGG 261264ms、真实 M4A 268933ms；M4A 的原生解码可用不等于 Lofty 元数据完全支持 |
| 无双重播放 | PASS；所有 HTML audio 的 src 为空且 paused=true；最终真实 OGG + Scene 再次验证 |
| 前台服务、系统媒体会话、锁屏控制 | PASS；`service.txt`、`media-sessions.txt`、`lockscreen*-sessions.txt`；系统媒体通知存在，屏幕关闭后仍播放，系统媒体暂停/恢复有效 |
| 真实音频焦点 | PASS；Android instrumentation 实际调用 AudioManager 请求暂时焦点，播放器暂停但保留播放意图；放弃焦点后恢复。最新 APK 再测 `OK (1 test)`，见 M3 `focus-instrumentation-final.log` / `focus-verification-final.json` |
| UI 进程消失时播放存活 | PASS；M2 `process-isolation-verification.json`：UI 9822→17353，播放器 PID 29639 保持，位置 76361→80952ms |
| 恢复与冷启动 | PASS；队列/位置/音量保存在原生私有数据，冷启准备但不擅自播放；最新 `final-acceptance.json` 再次确认 |
| 后台定时停止 | PASS；最新 APK 设置原生短定时器，切到系统桌面后到期暂停，sleepRemainingMs=0；`final-acceptance.json` |
| 真实蓝牙耳机、媒体按键、断连/拔出 | NOT_VERIFIED；用户明确当前没有可用耳机。ADB 媒体键仅证明系统会话控制，不算蓝牙验证 |
| ColorOS 长期后台/Doze/通话/低电量 | NOT_VERIFIED；没有修改手机电池白名单或全局后台策略 |

首次将服务与 Tauri Activity 放在同一进程时，Activity 销毁导致运行时退出，出现 destroyed-mutex FORTIFY 日志并中断音频。已将原生服务独立到 `:playback`，Android Back 改为进入后台，再用 UI 进程终止实验确认播放存活；保留 `exit-process-logcat.txt` 等原始失败证据。最新验收期间 crash buffer 为空。系统仍有缺失 GMS 字体 provider / codec 资源探测等非致命日志，真实播放成功且 player.error=null；不声称日志完全无警告。

## M3：真实分析桥接和资源导入通过，性能全面验收仍为 PARTIAL

原生数据路线：`Media3 decoder → ForwardingAudioSink → 有界 PCM history → FFT → MediaSession 私有命令 → Tauri → AnalysisFrame → 内置效果 / SceneAudioBridge / legacy web channel`。这验证了共享可视化消费接口可以复用；原来的 Web Audio AudioContext/AnalyserNode 不参与 Android 原生解码。

- `AnalysisAudioSink.kt` 只观察已消费 PCM，保持输出字节不变，扣除 renderer stream offset 并加入 period offset；避免把提前解码的缓冲直接当作当前听到的位置。
- `PcmAnalysis.kt`：2048 点 Hann FFT、1024 个频率值和时域值，64 个历史窗口的主体约 512 KiB。FFT 在服务命令线程执行，不在音频输出线程执行。
- 请求按可见性启停，原生分析需求 500ms 到期；暂停、跳转/格式变化、过期或不同步帧会清空/拒绝，不生成替代频谱。共享层拒绝超过 1 秒的 PCM、超过 250ms 的位置差或桥接延迟过大的结果。
- 活跃分析轮询上限约 10Hz；无分析时状态约 4Hz、空闲约 1Hz，隐藏时前端不轮询。队列采用 revision，未变化时不重复发送整份列表。
- 共享渲染调度器在 Android 使用播放 30fps、暂停 15fps、减少动态 5fps、DPR 上限 1.25（减少动态为 1）；隐藏/浏览页停止视觉调度。CSS、第三方网页自身循环和视频解码另有成本，不能将该上限等同于整机耗电上限。
- 空间歌词修正竖屏视锥、随相机移动的雾效和 Canvas CSS 尺寸；横屏相机/雾效保持原来的 30 / 34–80 距离。

| 真机检查 | 实际结果 |
| --- | --- |
| 已知实际音频 | PASS；系统选择器导入的 30 秒 / 48kHz / 440Hz WAV；12/12 次采样峰值 bin=19（频率格点 445.31Hz，最接近 440Hz），RMS 0.02148–0.02164，位置差 -18.67…19ms |
| 暂停、跳转、后台 | PASS；暂停不提供有效分析，跳转更换 generation，后台 PCM 窗口和 FFT 计数不变但音乐进度继续，返回恢复 |
| 真实网页音频桥接 | PASS；仅旁路观察 MessagePort 原有消息，收到非零的 128 值音频数据，原生同时命中 bin 19；暂停后消息归零，没有替换数据或执行模拟播放器 |
| 内置效果 | PASS，基础显示；空间歌词、海浪、波形、粒子、频谱、隧道、地球均创建真实画布，雨窗视频 readyState=4 / 1280×720；8 项检查未记录 console.error，非全面视觉一致性认证 |
| 私有资源导入 | PASS；真实 SAF tree URI / persistedReadGrant=true，1112 个项目文件与 2945 个 assets 文件；计数吻合，真实 scene.pkg / assets JSON 抽样哈希一致，重启后可用 |
| 索引 | 149 个条目：70 Scene、76 Video、3 Web；此数量不是 149 项兼容性 PASS |
| 实际 Scene | `[Chisa]Autumn and temple`，运行时 ready，resource-graph 191/191 个关键通道执行，0 fallback / executionFailure，真实截图可见；未对全部 Scene 逐项验收 |
| 实际 Web | Modern Slide Clock 在不具备 Tauri API 的 allow-scripts 沙箱中显示；源网页竖屏排版有裁切，尚未专门改写第三方布局 |
| 实际 Video | 2AM Cyberpunk，70690973 字节，1920×1080，readyState=4，2.151→3.957 秒，静音特效视频与原生音乐隔离 |

证据：`tests/.android-m3/pcm-verification.json`、`web-audio-verification.json`、`builtin-visuals.json`、`external-visuals.json`、`video-range-verification.json`、`video-range-bytes.json`、`private-resource-verification.json`、`resource-origin-grants.json`、`final-acceptance.json` 与同目录截图。`external-visuals.json` 保留了修复前视频 readyState=0 的事实，后续 video-range 证据记录修复结果。

### Android 视频分段读取修复

锁定的 Wry 0.55.1 在 Android WebView 对已经切片的 206 响应再次执行 Range skip。67MB 真视频最初卡在 readyState=0、反复 net::ERR_FAILED；从 0 开始的小范围 fetch 正常，不能据此宣称视频通过。调查与 [Wry #1864](https://github.com/tauri-apps/wry/issues/1864) / [上游修复 #1865](https://github.com/tauri-apps/wry/pull/1865) 一致。

采用同一虚拟 stream prefix 原理的 Android 局部兼容层 `AndroidPartialContent.kt`；Gradle 在 Rust 生成代码后、Kotlin 编译前应用带结构校验的单行 hook。只改变生成的 Android request 路径，不修改 Cargo 全局缓存、不拉升桌面依赖、不把整个视频读入内存。上游已有 hook 时跳过，未知生成结构则构建失败并要求审查。未来升级到含上游修复的 Wry 后移除该 backport。

最新真机在 1048576 偏移处读取 4096 字节，返回 206 和正确 Content-Range，与电脑原文件对应区间 SHA-256 完全一致；实际视频画面时间推进。3 个 stream 单测通过，包含大于 Int32 的虚拟前缀和不额外 skip 的读取；这不是大于 2GiB 视频文件的真机认证，导入仍限制单文件 2GiB。

### 短时性能证据与边界

`performance-verification.json`：真实 Debug APK / Wave / 实际原生音频，4.025 秒采样 120 次绘制，约 **29.81fps**；暂停约 **15.45fps**；隐藏后 **0 次绘制**且 FFT 计数不再增长。CDP 主线程 TaskDuration 增量约 0.512 秒，JS heap 约 15.6MiB。不是 release 性能或长期电量认证。

经历场景切换后的短时 `top`：主进程约 114%（一个 CPU 核心=100%），播放器约 7%；PSS 分别约 346MiB / 67MiB，记录范围不包含所有系统合成器和 GPU 私有内存。复杂 Chisa Scene 短时平均提交间隔约 46ms、p95 83ms，首轮编译峰值 CPU 668ms；共享 GPU pool 上限仍为 256MiB。它能显示，但**尚不能宣称复杂 Scene 稳定 30fps 或已经完成省电优化**。系统当时 Thermal Status=0 也不能代替长时间热耗测试。

下一步应先在 release/profiling 包逐项分析高成本 Scene，验证移动端专用 render-target/pool 预算与稳定帧策略，再做 30–60 分钟前后台、温升和耗电对照；不能仅降低一个缓存数字而不检查重复分配和画面完整性。

## 当前产物与回归

- 最终 ARM64 Debug APK：`tests/.android-m3/artifacts/NanoMusic-M3-debug.apk`；常规构建路径：`src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`。
- 大小 187786836 字节（约 179.1MiB）；SHA-256 `2d3afbb1f2ee65dacf331e7b896b8c35d26923b861aed72dd681db10d3189f98`。这是保留 Rust 行号信息的 Debug 包，不是发行包体积。
- 包标识 `com.nanomusic.player`，version 0.1.0/code 1，compile/target 36、min 24；v2 签名通过。最新安装保留原数据，COLD 启动 529ms；9 步实际 WebView smoke PASS。
- 实机仍为 OnePlus PLU110 / Android 16 / ColorOS 显示 16.0.10 / WebView 152.0.7977.64。更新版本的手机系统/其他设备不能由此次结果推断。
- 桌面 ARM64 macOS app 构建与 `codesign --verify --deep --strict` PASS；Rust **107 PASS、5 ignored**；Mac **37**、Scene **607**、扩展 **136**、统计 **8**、预览 **6**、新增 native analysis TS **2** 全部 PASS；theme contracts 检查通过。Android JVM **5**，真机焦点 instrumentation **1** PASS。
- 桌面平台改动仍只由 M0 的条件编译/适配入口约束；本轮实际桌面产物为 `src-tauri/target/release/bundle/macos/NanoMusic.app`。未验证本轮 Windows 构建或 Intel Mac 实机。

主要代码：`src-tauri/src/android.rs`、Android `MediaPlugin.kt` / `VisualDocumentImport.kt` / `PlaybackService.kt` / `NativePlaybackBridge.kt` / `AnalysisAudioSink.kt` / `PcmAnalysis.kt` / `AndroidPartialContent.kt`、Manifest/Gradle、Android ACL/scope、`src/lib/platformMedia.ts` / `platformPlayback.ts` / `nativeAnalysis.ts` / `useMobileVisualBudget.ts`、App 的平台分流和 `SpatialLyricsTheme.tsx`。CLI、单测和回归脚本随代码保留，日志/APK/大库证据在被忽略的本地测试目录，不能依赖 Git 自动分发。没有提交、推送或删除用户资产。

## 尚未解决 / NOT_VERIFIED

1. 用户无耳机，真实蓝牙媒体按键、断连路由、插拔暂停仍 NOT_VERIFIED；不得用 ADB 控制代替。
2. ColorOS Doze、长期后台、电话/其他 App 的多种焦点场景、设备重启后的系统恢复入口、电池与温升曲线尚未全面验收。
3. M3 性能为 PARTIAL：复杂 Scene 的帧率、GPU pool 和 CPU 成本需要继续 profiling；149 个资源不能全部标为支持，部分 shader、codec、SceneScript 与源网页布局仍存在风险。
4. PCM 当前折叠为单声道分析，现有左右缓冲镜像填充；不是独立立体声分析。压缩直通/硬件 offload/其他设备 PCM 格式未认证；无可用 PCM 时清空效果输入，不补假数据。
5. 音乐以 SAF 音频多选导入；没有实现全盘 MediaStore 音乐权限扫描。473 条桌面音乐已经复制并由手机系统索引，但应用中只授权导入了 3 首验收歌曲，尚未把整库 473 条全部加入应用。不同 provider 为同一文件返回不同 URI 时可能产生多个副本。
6. 第三方资源使用私有快照；重新导入保留旧快照，自动淘汰/缓存容量和异常中断后的完整恢复 UI 尚未实现。来源与完整快照不被清理；下一次导入只清除本导入器的未完成 staging。曲库/快照占用真实手机空间。
7. 后台音频由原生服务负责，现有收听统计仍主要由前台共享逻辑记录；尚无原生持久 listening journal，不声称后台统计完整。
8. Android 播放器系统集成以外的桌面扩展安装、全功能下载与播放列表编辑等没有在本轮全面适配；保留平台错误提示，不用无效 stub 冒充支持。当前 SDK 构建链仍有非致命 Java target/Gradle deprecation 与前端 chunk 警告。

## 复用命令

工具链、环境缺失检查与初始 Audit 见 `M0.md`；本轮没有全局升级或安装模拟器。此主机 SDK/JDK 由 `scripts/android.sh` 按进程设置。建议显式指定新的证据目录，保留历史 M0/M1/M2 证据。

```bash
bun run android:build
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-m3/device-final bun run android:device
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-m3/device-final bun run android:smoke
bun run test:native-media
bun run android:verify-pcm

# 只采集已安装版本（不证明本次重新安装成功）
NANOMUSIC_ANDROID_EVIDENCE=tests/.android-m3/device-recapture bun run android:device --capture-only

# 此主机的 JVM tests；使用现有生成源/本机库，因此显式跳过 CLI 驱动的 Rust task
JAVA_HOME="$HOME/.local/share/nava-ci/java21/Contents/Home" \
ANDROID_HOME="$HOME/Library/Android/sdk" \
src-tauri/gen/android/gradlew --project-dir src-tauri/gen/android \
  :app:testUniversalDebugUnitTest -x rustBuildUniversalDebug \
  -PabiList=arm64-v8a -ParchList=arm64 -PtargetList=aarch64

# 已安装 androidTest APK 时，真实 AudioManager 焦点验证
"$HOME/Library/Android/sdk/platform-tools/adb" shell am instrument -w -r \
  -e class com.nanomusic.player.AudioFocusTest \
  com.nanomusic.player.test/androidx.test.runner.AndroidJUnitRunner

bun run build:mac
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked --no-default-features
```

`android:verify-pcm` 会真实操作手机、播放/暂停/跳转；需要先通过 SAF 导入 `Nano Validation - M1 Tone.wav`（30 秒、48000Hz、440Hz、16bit mono、振幅 1000）并保留其曲库记录。当前文件在 `tests/.android-m1/fixtures/` 与手机 `Download/NanoMusicValidation/`；缺少前提将失败，绝不自动用模拟返回值替代。脚本假定中文界面，按本轮同一真机完成验收。多设备时设置 `ANDROID_SERIAL`。代理设置仅在本机 Maven TLS 需要时使用 M0 文档的 JAVA_TOOL_OPTIONS，其他主机不要直接套用代理地址。

新 checkout 没有被忽略的测试音频时，可生成真实 PCM 文件并复制到手机，然后在应用“导入音乐”的系统选择器中选择它。此步骤只准备输入文件，不代替 SAF/播放器验证；不覆盖已存在的验收文件：

```bash
python3 - <<'AUDIO'
from pathlib import Path
import math, struct, wave
p = Path('tests/.android-m1/fixtures/Nano Validation - M1 Tone.wav')
p.parent.mkdir(parents=True, exist_ok=True)
if not p.exists():
    with wave.open(str(p), 'wb') as out:
        out.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
        out.writeframes(b''.join(struct.pack('<h', round(1000 * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(48000 * 30)))
AUDIO
"$HOME/Library/Android/sdk/platform-tools/adb" shell mkdir -p /sdcard/Download/NanoMusicValidation
"$HOME/Library/Android/sdk/platform-tools/adb" push -a \
  'tests/.android-m1/fixtures/Nano Validation - M1 Tone.wav' \
  /sdcard/Download/NanoMusicValidation/
```

若需要重新生成测试 APK：先完成 `android:build`，再按上述 Gradle 参数将 task 换为 `:app:assembleUniversalDebugAndroidTest`，用 `adb install -r -t` 安装生成的测试 APK，随后执行 instrumentation。测试过程保留并恢复队列/位置/音量，最终暂停；没有导入真实测试音频则明确失败。

## 失败记录补充

- Android 编译依赖 Kotlin metadata 不兼容、生命周期签名错误、同进程 Activity 销毁退出：见上述 M2 修复和原日志。
- 首次 FFT 单测大振幅使相邻 dB 映射值都饱和，断言把最大值首下标误认为唯一峰；改用本轮实际低振幅验证音频，并在真机确认 bin 19。旧失败 XML 保留。
- 竖屏只移动相机却不移动 fog，使歌词变暗；Canvas 没同步 CSS 尺寸导致 DPR 放大裁切。已同步雾效/视锥/CSS，在最终 APK 截图与实际边界检查通过。一次 TypeScript nullable/union fog 错误改为持有具体 Fog 引用，后续 Android/桌面构建通过。
- 视频 `net::ERR_FAILED`：原 Range 边界失效，已局部 backport 并验证源字节与真实视频时间。
- 真机脚本的即时 pause 断言读到跨进程旧快照，改为等播放器状态确认；测试音频未明确选择时播放到了真实 M4A，修正前置选择。测试 harness 的页面选择器/字符串引号、将雨窗视频误判为 Canvas、尝试观察不可写 Tauri invoke 都已修正；没有放宽播放器/权限去迁就测试。网页音频观察仅挂在可恢复的 MessagePort passthrough 上。
- 一次单独运行 apksigner 找不到全局 Java，按已审查的 JAVA_HOME 重新运行后 v2 验签通过；未安装另一套 JDK。
- ADB 瞬断的清理错误曾掩盖已经保存的断言，辅助脚本现在保留证据并警告；验收仍要求真实设备连接。没有把断连/未授权标为 PASS。

## 状态与后续顺序

**M0：`NANO_ANDROID_M0_READY` 保持成立。M1 核心真机验收通过；M2 为核心通过、硬件/长期场景 PARTIAL；M3 为桥接/导入/基础显示通过、性能全面验收 PARTIAL。整体移动端仍为 PARTIAL，不作为正式发布认证。**

后续先补 M1 大曲库授权导入与格式/元数据边界，再补 M2 真实耳机、焦点/路由与 ColorOS 长期恢复矩阵，最后按实际效果逐个推进 M3 的 release profiling、GPU 内存预算、缓存淘汰、帧耗与电量优化。保留现有原生播放权威状态，不把 AudioContext 能力承诺成原生播放器能力。

参考：[Android SAF](https://developer.android.com/training/data-storage/shared/documents-files)、[Tauri mobile plugin](https://v2.tauri.app/develop/plugins/develop-mobile/)、[Media3 release](https://developer.android.com/jetpack/androidx/releases/media3)、[MediaSessionService](https://developer.android.com/media/media3/session/background-playback)、[Wry Android Range issue](https://github.com/tauri-apps/wry/issues/1864)。







## M3 可见水波与目标驻留更新

最新最终包为`7e4bd5ea7061b966aeb7eeaed86f940279f924632f65ad62f2d77d050b7e70a2`。本轮目标驻留改造已实施并完成同包采样与完整性回归，但固定性能/桥接/热稳定性门槛未全部通过，**本轮优化目标PARTIAL，整体M3仍PARTIAL**。原256 MiB空闲预算、两帧在途、原生PCM/FFT和500ms保护不变，桌面构建/核心回归通过。详见[MODEL3D](MODEL3D.md#可见水波与目标驻留2026-10-27)、[机器证据](gpu-performance-verification.json)及[固定门槛](m3-residency-acceptance.json)。前述旧包通过项不是本包的验收替代。
