# 音频 A0–A2 行为基线与验证记录

[实施计划](Audio_Playback_Implementation_Plan.md) · [播放架构](../architecture/ADR-0004-playback-engine-and-audio-effects.md)

## A0 改造前

基线 b15110c，Windows，Node 22.13.0，Bun 1.3.11。工作区另有 Scene、脚本、package.json 和文档改动，不覆盖。改造前前端生产构建通过，有既有大分块警告。Node 运行 annualPlayback、platformListening、listeningReview、nativeAnalysis、nativePlaybackCadence、mac*.test.ts 共 74 项通过。

Edge 159.0.4402.78 无头生产预览，1280×820，浏览器静音，用两个各 8 秒的 8 kHz 单声道静音 WAV 经文件输入依次导入。点击播放、M 两次、点进度条 60%、上一首、暂停、下一首，最后跳至 7.85 秒等待自然结束。原版位置推进、静音切换、回到本曲开头、切歌和自然推进均正确，累计创建 1 个媒体源，页面异常 0。单次从点击前至观察到进度超过 50 ms 为 518 ms，包含浏览器自动化等待，不能作为可听首帧延迟。

| 操作 | 原行为与风险 | 迁移后负责方与验收 |
| --- | --- | --- |
| 桌面点歌、准备 Ogg、视频切换 | 异步准备，旧源在准备完成前可能仍播放，实际 play 可被拒绝 | 控制器验证加载代次，Web 适配器交接输出。选中与播放分别确认，过时结果对当前项写入 0 次 |
| 上下首与自然结束 | 手动上一首严格超过 3 秒先归零，单曲只在自然结束重复，顺序边界暂停 | 桌面队列只决定一次，单个结束事件最多推进 1 项，三秒边界以媒体时钟为准 |
| 搜索、外部打开与曲库刷新 | 来源队列保序，删除失效项，仍有缓冲的当前项保留 | 桌面会话保持来源，失效项每次恢复至多尝试 1 次，队列版本不随进度变化 |
| 播放、暂停、跳转、静音 | 界面与媒体键操作同一媒体。桌面以秒计，原生以毫秒计 | 域内毫秒，数值换算误差不超过 1 ms。静音下实际输出增益 0，暂停中跳转不自行播放 |
| 试听、睡眠、统计 | 年度报告临时衰减，普通选择可取代恢复。桌面监听媒体，Android 服务记账 | 每个平台 1 个计时所有者、1 个统计写入方，试听新增正常播放记录 0，恢复原意图 |
| Android 服务 | 原生控制器推进队列、通知栏和后台播放，快照可能省略队列 | 重连先读状态，不重新加载。缺字段保留原顺序，显式空列表清空。不能启动桌面音频或新增重叠采样 |
| 视觉分析 | 桌面 2048 FFT、平滑 0.82，原生按需分析 | 媒体源只建 1 次，分析关闭时播放继续，旧帧不进入下一曲 |

### 发布前设备对照

使用同设备、同格式、同输出和系统设置交替跑基线与候选。三轮冷启动与热切换，每轮每项至少 20 次，记录命令发出至实际输出的中位与 P95、跳转目标与首个有效位置差、歌词时间与呈现时间差。候选起播 P95 增量不超过 10% 或 50 ms 中较大值，跳转和歌词偏差的 P95 增量各不超过 50 ms。固定队列运行 30 分钟核对掉音新增 0、有效统计区间无重复、总时长差不超过 1 秒。设备后台能耗和稳定段内存分别对照同机基线，增幅超过 10% 或呈持续增长须调查。以上为本轮候选门槛，未测设备不得视作通过。

## A1 业务接口与 A2 现有平台接入

| 范围 | 已实施 | 仍需验证或后续处理 |
| --- | --- | --- |
| 会话 | [业务契约](../src/lib/playback/backend.ts)、[控制器](../src/lib/playback/controller.ts)统一命令、加载代次、快照订阅、播放与队列版本、队列策略、试听调度、睡眠和用户音量。内部时间采用毫秒，UI 适配秒。 | 候选接口尚未冻结。跨进程命令持久化、外部操作 ID 与跨连接重试不在本轮范围。 |
| 桌面 | [Web 媒体适配器](../src/lib/playback/webBackend.ts)处理源准备、播放、定位、音视频互斥、分析图和释放。[App.tsx](../src/App.tsx)订阅会话，保留曲库解析、原生准备调用、文案、视觉和统计监听。 | macOS Ogg 预处理、原生媒体键、外部打开与年度报告完整交互需在真机复测。 |
| Android | [Media3 适配器](../src/lib/playback/media3Backend.ts)向原生服务委托控制。[前端桥接](../src/lib/platformPlayback.ts)合并并发状态轮询，丢弃过时快照。服务增加实例与序号，断连后释放失效控制器。缺队列时只补读完整状态。 | 仅完成前端契约测试。当前 Windows 环境未找到项目需要的 Android SDK、NDK 和 adb，没有编译 Kotlin、安装 APK 或核验后台音频、焦点、通知栏、耳机及服务重建。 |
| 默认行为 | 未增加设置项、插件权限、存储迁移、EQ、MCP 或额外输出路径。现有平台各使用原播放技术。 | 此次采用单路径接入，没有保留两份播放器或运行时回退开关。回退按构建版本执行，需一起恢复控制器调用方与适配器，不能在同一会话同时启动新旧播放器。 |

### 本轮验证结果

| 检查 | 结果与复现条件 |
| --- | --- |
| 前端生产构建 | `bun run build` 通过。仍有 Vite 大分块提示。 |
| 独立控制器 | [15 项新增测试](../tests/playbackController.test.ts)通过。覆盖重复结束、迟到准备、播放被拒、暂停抑制起播、来源保留、过时版本、试听恢复、增益、定时器、Android 委托和重连补读。 |
| 相关测试集 | 下方 99 项通过，包含新增用例和原有统计、媒体、macOS 与预览检查。 |
| Edge 生产预览 | 重复 A0 静音 WAV 用例，最终一次观察到进度的耗时 520 ms。单次样本仅作功能对照。播放、暂停、静音、跳转、上下首与自然结束均通过，媒体源 1 个，页面错误 0。 |
| 视觉与播放联动 | [新旧版对照脚本](../scripts/visual-host-playback-regression.mjs)在 Edge 下通过。基线用 b15110c 的 App 与平台播放模块，其余构建输入相同。原脚本将内置项写成 8 个，基线含 Prism 共 9 个，已同步该断言。切换四个特效、暂停切换、音量、媒体加载次数、队列和偏好结果一致。 |
| Windows Tauri | 使用独立标识 `com.nanomusic.audioqa.b15110c`、隔离 WebView2 用户目录和打包前端的调试构建，未使用个人曲库。通过原生目录选择授权并扫描临时中文目录，加载两首 WAV 和一段 MP4。20 秒音频、音量 0.33，暂停后点击 50% 取得 9.95656 秒且保持暂停。WAV → MP4 → WAV 交接时非当前元素已暂停。快速 B、A、B、A 连选后仅最后的 A 继续播放，页面错误 0。 |
| 项目全量 Node 检查 | `node --experimental-strip-types --test tests/*.test.ts tests/extensions/*.test.ts` 本次 1,025 项中通过 1,024 项。唯一失败为 [Scene 着色器清单](../tests/sceneShaderProcess.test.ts#L236)，本机 1,308 个，断言要求 178 个。用 b15110c 的原测试与处理器在相同本机素材目录单独复现。保留该检查和素材原状。 |

播放相关检查在项目根目录运行。

```sh
node --experimental-strip-types --test tests/annualPlayback.test.ts tests/platformListening.test.ts tests/listeningReview.test.ts tests/nativeAnalysis.test.ts tests/nativePlaybackCadence.test.ts tests/mac*.test.ts tests/playbackController.test.ts tests/nativeRequestAccounting.test.ts tests/effectPreviewPolicy.test.ts tests/imageDecodePolicy.test.ts tests/nativeRequestMetrics.test.ts
```

**尚未放行的项目**包括设备实听、端到端音频延迟、歌词同步误差分布、长时资源曲线、macOS 和 Android 的平台验收。上述 Windows 验证使用静音测试环境，能够验证媒体状态、时间推进和输出互斥，无法证明物理设备无掉音。A3 和后续能力仍按原计划独立安排。
