# A7–A8 稳定性强化与发布前验收

2027-01-01 · Windows x86_64 · 工作树基线 `38ee8b7` · [阶段计划](Audio_Playback_Implementation_Plan.md) · [首轮结果](Audio_Playback_A7_A8_Validation.md) · [作者指南](Audio_Extension_Authoring.md)

**结论**　保留开发实验开关，暂不开放公开分发。常规桌面构建没有引入 Wasm 运行时，未开启 `audio-extensions` 时不接受插件专用命令。Web、内置 EQ、A6 预设包和 Android 服务保持原路径。本次没有增加 MCP 或更改现有主题插件权限。

## 1. 插件隔离

[Windows 进程约束](../src-tauri/audio-runtime/src/isolation.rs)与[管道握手](../src-tauri/audio-runtime/src/process.rs)分为两步。

1. 宿主启动同一可执行文件内的可信解释器入口。子进程先阻塞等待读入固定前缀。宿主把它分配给匿名、不可继承的 Job，限制一个活动进程、每进程 96 MiB 提交内存、25% 系统 CPU 硬配额，最后一个 Job 句柄关闭时终止作业内的进程。每个工作进程单独限额，不能把 25% 当作整个应用的总预算。参见 Microsoft 的 [Job 限制](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information)和 [CPU 配额](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_cpu_rate_control_information)。
2. 工作进程检查 Job 成员身份，设置不受信任完整性级别和禁止动态代码策略，再读回验证。宿主收到确认才传模块，模块加载成功才允许传媒体。限制失败、握手超时或子进程提前退出都拒绝加载，未设置弱化重试路径。参见 [Windows 完整性控制](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control)和[进程缓解策略](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessmitigationpolicy)。

仅解释执行，无导入、无 WASI。模块仍受 2 MiB 线性内存、单次燃料和 16 ms IPC 等待上限约束。进程不受信任完整性级别主要限制写入，不能据此推断进程级文件读取和联网已完全封锁。插件能接触的数据仍由 Wasm 导入边界、宿主文件许可和限长协议控制。当前未采用 AppContainer，未完成独立隔离评审。

## 2. 播放与恢复语义

- [生产端](../src-tauri/src/native_audio/extensions.rs)在正常播放时攒满 1024 帧可写空间再运行 DSP，减少短设备块造成的频繁进程往返。暂停预填允许最后一段不足 1024 帧。FIFO 仍为 100 ms 容量，回调线程不等待任何插件。预填和尾块均按有效帧计时。
- DSP 失效时只撤掉故障节点，干湿差值渐退。用当前位置跳转不会重启该故障进程。重新应用插件属于显式重试。
- 解码器退出或控制回执失败时，冻结设备消费时钟，移除后端及全部第三方 DSP。继续复用原来的本地只读文件、输出设备、静音、音量和内置 EQ，按已消费位置重新预填。成功后保持暂停，并报告错误码。此时普通 play 命令不出声。[桌面适配器](../src/lib/playback/desktopBackend.ts)在收到暂停恢复状态后，将新的播放意图转为当前会话的 resumeBuiltIn。用户仍可换曲或切回 Web。
- 恢复路径不再调用 prepare，不重新选曲，不重建队列。原设备已失效或官方解码器无法重新预填时保持失败，沿用手动 Web 回退。宿主不为恢复自动切换到其他音频设备。

## 3. 已执行的验收

设备为本机 Windows 默认共享立体声输出，48 kHz，WebView2 159.0.4402.78。设备报告约 10 ms 输出延迟。所有实时测试使用临时 8 kHz 单声道静音 WAV，主音量设置为零。离线测试为合成的非静音 48 kHz 双声道样本。未使用个人曲库。QA 标识为 `com.nanomusic.audioqa.extensions`。

| 验收 | 结果 |
| --- | --- |
| 实时连续播放，Debug | 300.903 秒，双 DSP 和 WAV 解码器，14171 块，最慢 7.210 ms，迟到、欠载、故障旁路均为 0。最大时钟偏差 18 ms，采样最少剩余 3360 帧 |
| 进程和资源，Debug | 主进程和 3 个工作进程 ID 不变。合计私有内存 41.12 → 40.53 MiB，句柄 1269 → 1216，CPU 增量 34.23 核秒。未计入 WebView 子进程 |
| 实时连续播放，Release | 120.191 秒，5700 块，最慢 1.761 ms，迟到、欠载、故障旁路均为 0，最大时钟偏差 15 ms，采样最少剩余 3328 帧。合计私有内存 38.46 → 37.98 MiB，句柄 1252 → 1227，CPU 增量 4.11 核秒 |
| 一小时等量离线处理，Release | 60 次独立的一分钟渲染，172800000 帧、168780 块，实际耗时 41.841 秒，最慢 DSP 块 1.129 ms，迟到 0。每轮重新创建解码器和两节点，校验每轮前 480 帧渐入后的左右输出和末帧前瞻补零，逐轮检查 EOF |
| Release 故障注入 | 终止唯一 DSP 后继续播放、旁路一次，定位不重启。终止播放中解码器，暂停在 8880 ms，恢复后到 9340 ms。暂停在 8200 ms 时终止解码器，第一次播放只触发故障处理，明确恢复后到 8660 ms。两次均拒绝未确认的旧 play |
| Release 反复释放 | 50 轮打开、双节点、播放、混合更新、定位、暂停、交替停止或直接释放。逐轮验证无活动包及旧命令被拒绝。第 1、10、20、30、40、50 轮检查均无残留音频进程。首末宿主私有内存 32321536 → 32034816 字节，句柄 770 → 745 |
| WebView 界面恢复 | 通过均衡器安装并选用 WAV 插件。播放中终止该工作进程，提示出现且进度保持 2718 ms。点击播放，内置路径继续到 3038 ms，提示消失，插件引用释放 |
| 构建和回归 | 前端、普通开发构建、独立 Release QA 构建均通过。运行时单元与契约测试 11 项通过，另单独执行加速测试。原生模块开关打开 3 项、关闭 2 项通过，播放相关 Node 测试 116 项通过，Edge Web Audio 频响回归通过 |
| 全量 Node | 1045 项中 1044 项通过。现有 [Scene 样本检查](../tests/sceneShaderProcess.test.ts)期望 178 个 shader，本机有 1308 个，未改动该断言 |

时钟偏差按呈现进度与单调墙钟的差异采样，包含测试通信和设备调度误差。Debug 轮以预计的 1300 ms 为起点，Release 复测改为读取实际起始进度。最少剩余帧是抽样值。最慢块只统计串行 DSP 与进程往返。离线等量验证不代表一小时声卡连续播放。真实长播期间未观测到的稀有故障仍需持续监测。

## 4. 复现

按[首轮验证说明](Audio_Playback_A7_A8_Validation.md)准备工具链、独立应用标识、隐藏主窗、SDK 与 Playwright Core。Release 构建在同样的 TAURI_CONFIG 环境中给 cargo build 增加 `--release --target-dir src-tauri/target/audio-qa`，将 `src-tauri/target/audio-qa/release/nanomusic.exe` 复制到独立临时路径作为下方的 $qa。仅使用 QA 程序。不要和其他使用相同 QA 身份的进程并行运行。

```powershell
cargo test --locked --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk -- --test-threads=1
cargo test --locked --release --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk --test endurance -- --ignored --nocapture
$env:NM_AUDIO_SOAK_SECONDS = "300"
$env:NM_AUDIO_CYCLES = "50"
$env:NM_AUDIO_FAULTS = "1"
try {
    node scripts/audio-extensions-regression.mjs $qa "$env:CARGO_TARGET_DIR/debug/audio-sdk.exe" "本机路径/playwright-core/index.mjs"
} finally {
    Remove-Item Env:NM_AUDIO_SOAK_SECONDS, Env:NM_AUDIO_CYCLES, Env:NM_AUDIO_FAULTS -ErrorAction SilentlyContinue
}
```

[实机脚本](../scripts/audio-extensions-regression.mjs)三个选项独立可用。故障注入限于匹配 QA 父进程、程序路径、启动时间和解释器参数的唯一工作进程。每 30 秒左右采样资源并输出 JSON。脚本以出现欠载、故障、时钟停滞、偏差达到 500 ms、首末私有内存增长达到 32 MiB 或句柄增长达到 24 为失败。后面三项是本次自动化筛查阈值，不能代替泄漏分析和声学验收。

## 5. 发布决策

后续的[Windows x64 发布验收记录](Audio_Playback_A7_A8_Release_Acceptance.md)单独列出了跨小时实机数据、安装包验证、设备中断测试和待现场复核项。以下保留本轮结束时的判断。

本轮支持继续内部验证。正式渠道仍不开放可执行音频包。公开发布前需独立隔离评审、签名身份治理和撤销演练、外部作者验收、正式签名安装包测试、跨小时连续实机和睡眠唤醒、设备热插拔、更多输出率和声卡的听感与物理回环测量。普通用户继续使用内置播放与声明式预设。
