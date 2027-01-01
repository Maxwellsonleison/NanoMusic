# A5 原生引擎与 A6 声明式预设包实施记录

[实施计划](Audio_Playback_Implementation_Plan.md) · [ADR-0004](../architecture/ADR-0004-playback-engine-and-audio-effects.md) · [预设包作者指南](Audio_Preset_Authoring.md)

## 使用入口与约束

Windows、macOS 桌面构建中，选中一首本地音频，进入播放器右上角的均衡器。播放引擎初始为 Web。选择实验性原生引擎后，后续受支持的本地音频也优先使用原生，回到 Web 即取消。试听和准备其他曲目时禁止手动交接。视频、无本地路径的媒体和年度试听仍用原 Web 路径。Android 保持 Media3。没有插件依赖，没有新增 MCP、外部监听服务或可执行 DSP 权限。

### A5 选型

| 路径 | 供帧、时钟和设备 | 取舍 |
| --- | --- | --- |
| 已有 Web 媒体 | 浏览器解码，媒体时钟和 Web Audio 图 | 保留为默认。已有用户手势、视频、平台兼容和分析行为可继续使用 |
| Symphonia + CPAL | 文件按包解码，宿主管理交错双声道浮点帧。按输出回调实际消费帧计时，CPAL 获取系统默认设备与格式 | 本次实验性路径。跨平台复用 Rust 解码、均衡、音量、取样和错误处理。需要自己处理采样率转换、流切换和设备恢复 |
| 各平台系统解码与设备接口 | 可分别接入系统原生格式与设备时钟 | 暂缓。需分别维护两套供帧、定位、设备变化和测试实现 |

锁定依赖见 [Cargo.lock](../src-tauri/Cargo.lock)。本地 crate 元数据声明 Symphonia 0.5.5 为 MPL-2.0，CPAL 0.16.0 为 Apache-2.0，Crossbeam Queue 0.3.14 和 RustFFT 6.4.1 为 MIT 或 Apache-2.0。仅 Windows、macOS 目标引入。未修改依赖源代码。Windows 自定义协议调试 EXE 从 A4 的 60,461,568 字节到本次 76,284,928 字节，两次工作区含其他改动，不能当作安装包净增量。正式分发前仍需检查发行包体积、依赖许可证及随包材料。

### 实现和故障恢复

- [桌面适配器](../src/lib/playback/desktopBackend.ts)负责输出交接，原控制器仍拥有队列和加载代次。复用同一统计会话，交接不调用选曲回调。引擎代次变化使旧播放版本失效。默认 Web 控制不经过原生异步队列。
- [原生宿主](../src-tauri/src/native_audio/mod.rs)只向本地受信任主窗口注册命令。检查媒体授权范围、规范路径、文件类型和会话标识。只打开当前申请的单个文件。首次准备以零音量和暂停状态创建共享流。失败时保留旧路径，自动载入不支持的歌曲时允许一次 Web 回退。
- [读取和转换](../src-tauri/src/native_audio/source.rs)接受单声道或左右立体声，输入 8–192 kHz，要求能报告正时长且不超过 7 天。按需解码，变采样率时用 32 抽头、256 相位的窗函数 sinc。定位后清空旧帧和滤波记忆，按时间基跳过首包内多余样本。拒绝未知声道布局和不支持的格式。
- [输出](../src-tauri/src/native_audio/output.rs)首轮只使用默认共享双声道设备，32–192 kHz，f32、i16 或 i32。100 ms 有界 PCM 队列。阻塞 I/O、解码、滤波系数设计、FFT 和 IPC 在回调之外。主音量和试听增益合成一次，静音位优先。回调按块接收最新 EQ 参数，18 ms 过渡。前后取样均受媒体音量影响，分析返回 1,024 个频点和 1,024 个时域显示值。窗口隐藏时不请求 FFT。
- [原生 EQ](../src-tauri/src/native_audio/dsp.rs)复用 A4 频率、Q、架式斜率、前级和软限幅约定。按设备有效采样率复核。切换视觉取样位置不会重建滤波器。包数据先经宿主验证，原生侧只接收开关、前级、十段参数和取样位置。
- 交接时序列化原生请求，检查选曲版本和暂停意图，降下原输出、冻结位置，切换后恢复电平。回到 Web 时等待可用媒体数据并核对定位差不超过 250 ms。无法确认旧输出释放时禁止启动 Web。设备错误或播放时钟停滞会停播并提示手动切回 Web。长时间没有宿主请求时工作线程会自行退出。中断切换留下的标记使下一次启动回到 Web 并旁路 EQ。
- 位置以已送往系统的帧估计，另报设备回调时间戳推算的延迟。没有声学端到端补偿、设备选择器、独占模式、无缝连续解码或第三方引擎加载能力。

## Windows 实测

WebView2 159.0.4402.78，隔离标识 `com.nanomusic.audioqa.b15110c` 与独立 WebView2 数据目录。用项目原生文件夹选择器授权临时目录。测试信号为数字静音和离线正弦、脉冲，不读取个人曲库。

| 场景 | 观察 |
| --- | --- |
| Web → 原生 → Web | 三轮独立启动。人声 EQ 开启，用户音量 0.33。播放和暂停两种状态均双向成功，Web 元素在原生期间暂停。同一曲目经历五次交接，每轮曲库播放次数只增加 1 |
| 暂停定位 | 三次从 9,956.56 ms 切到原生均读到 9,957 ms。原生定位至 5,980 ms 再切回 Web 均读到 5,980 ms，全程未起播 |
| 交接耗时 | 两轮单独记录选择引擎到 UI 确认的耗时。首个播放中切入为 117 / 125 ms，切回为 90 / 82 ms。暂停切入为 42 / 42 ms，切回为 42 / 41 ms。包括自动化调度，无法推算可听空隙 |
| 设备与时钟 | 8 kHz 单声道 WAV 输出 48 kHz。静音运行约 1 秒后读数 1,010 ms，回调估计 10 ms，欠载 0。前端收到两组各 1,024 个分析值。暂停、跳至 19,700 ms、继续、自然结束于 20,000 ms、停止归零和释放均通过 |
| 队列与视频 | 播放末段自然推进 A → B，Web 音频仍暂停。原生 WAV → MP4 → 原生 WAV 时非当前元素暂停，快速连续选曲最终项正确 |
| 格式烟测 | 生成 4 秒、44.1 kHz 立体声静音，分别封装 WAV、FLAC、MP3、M4A、Ogg。均能准备、跳转到 1 秒、继续并读到频谱。时长依次 4,000、4,000、4,049、4,023、4,007 ms。短测欠载均为 0，仅覆盖所用编码组合 |
| DSP 和采样转换 | 三种速率 44.1、48、96 kHz，峰值正负增益、低架高架实测误差均小于 0.05 dB。反相声道残差小于 0.000001，十段过载绝对峰值不超过 0.981，旁路逐样本直通。8 kHz 解码与转换至 44.1 / 48 kHz，半程定位后的输出帧数符合预期 |

## A6 包管理和兼容性

独立文件格式 `nanomusic.audio-preset`、结构版本 1、预设参数版本 1。只接受单文件纯数据，使用现有偏好库按完整快照写入。安装和升级均默认停用，停用和移除在用来源时回到平直。限制和迁移规则见[作者指南](Audio_Preset_Authoring.md)。原 Schema 3、QuickJS、可执行组件安装和权限模型均未扩展。

- [生命周期测试](../tests/presetPackages.test.ts)覆盖严格字段、重复 ID、同名预设、过期修订、活跃升级拒绝、停用、卸载、独立副本、存储失败与恢复。
- [生产界面回归](../scripts/visual-host-playback-regression.mjs)使用 `--eq`。已验证取消导入、安装、启用、选用、另存、停用、卸载和再次选用副本。原有预设拖动、撤销、旁路、重载恢复、视觉切换和队列检查通过。
- 由同一开发环境根据文档和样例完成作者流程。尚未由独立作者盲测。无下载、脚本、第三方 PCM 或自动接管播放能力。

## 复测和未放行项

```sh
bun run build
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --no-default-features native_audio::
node --experimental-strip-types --test tests/desktopBackend.test.ts tests/playbackController.test.ts tests/equalizer.test.ts tests/presetPackages.test.ts tests/extensions/themeAcl.test.ts
node --experimental-strip-types scripts/check-audio-preset.mjs examples/audio-presets/studio.nmeq 48000
node scripts/visual-host-playback-regression.mjs --before <baseline-url> --after <current-url> --eq --output <file>
```

前端生产构建通过，有大分块警告。A0–A4 相关检查加桌面后端、预设包和命令 ACL 共 114 项通过。[桌面交接测试](../tests/desktopBackend.test.ts)覆盖准备与定位失败、起播失败、过期选择、暂停抢占、释放未确认以及模拟设备失效后的手动恢复。全量 Node 测试本轮 1,043 项中 1,042 项通过。已有 Scene 素材清单要求 178 项，本机 1,308 项，保留原断言和素材。

**仍需验证**　macOS 构建和真机、拔插与休眠恢复、实际听感、设备端延迟与声学波形、长时压力和安装包。该阶段保留为可选实验引擎。无设备时原生准备可能失败，继续使用 Web。
