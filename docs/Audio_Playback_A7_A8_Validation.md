# A7–A8 音频扩展实现与验收

2027-01-01 · 基于 `b15110c` 工作树 · [实施计划](Audio_Playback_Implementation_Plan.md) · [创作与 ABI 指南](Audio_Extension_Authoring.md)

**后续更新**　下文记录首轮测试。[稳定性强化与发布前验收](Audio_Playback_A7_A8_Hardening.md)补充了进程资源限制、内置解码器暂停恢复、实时与加速长播、Release 故障注入和反复释放。当前限制与恢复行为以该记录为准。

**结论**　完成 Windows x86_64 原生共享立体声输出的实验性实现与首轮验证。普通构建不注册插件管理命令、不接受插件控制请求、不显示入口。默认 Web、A5 官方原生引擎、内置 EQ、A6 预设包和现有插件权限保持原用法。实验构建启动时也只使用内置路径。暂不对公众分发可执行包，未开发 MCP。

## 实际边界

| 项目 | A7 音效节点 | A8 播放后端 |
| --- | --- | --- |
| 平台、签名 | Windows x64，ABI 1，Ed25519，单角色 audio.processor | Windows x64，ABI 1，Ed25519，单角色 audio.backend |
| 输入 | 44.1 / 48 / 96 kHz 立体声 f32，最多 3 个串联节点 | 同一输出率范围，已授权并通过官方预检的本地 WAV，仅限可按帧定长读取的流，示例为 PCM16 |
| 应用 | 暂停时选用、重排、移除，播放中支持单节点干湿比例和全链旁路 | 暂停后提交，宿主控制设备、音量、静音、进度、队列、统计和回退 |
| 失败 | 关闭故障节点，约 10 ms 淡出上次有效的湿干差值，保留其余节点。定位后故障仍锁定，重新应用才重试 | 候选失败保留或重建旧路由。运行中断则冻结时钟、释放扩展、报告错误，允许显式切回 Web |
| 未开放 | 自定义编辑器、独立尾音、任意延迟、多声道、系统级插件 | 通用压缩媒体后端、视频、网络流、音频独占、设备路由、后台播放策略 |

**处理顺序。** 读取当前文件 → 官方或插入式解码 → A5 重采样 → 可选 DSP 链 → 有界 FIFO → 宿主音量、内置 EQ 和限幅 → CPAL。第三方 DSP 放在 A5 音量和 EQ 之前，使静音和音量仍按设备块即时控制。EQ 面板曲线只代表内置 EQ。FIFO 为每帧保留原始信号，前分析不含插件，后分析取最终信号。预读约 100 ms，实时干湿调节需要等已排队帧消费，暂停改混合时会重新预填。定位重建工作进程，清空前瞻和旧样本。全链旁路只作用于 DSP。

**线程、时限与时间轴。** [生产端](../src-tauri/src/native_audio/extensions.rs)从当前曲目取得只读文件的克隆句柄，Wasm 仅接收有界字节块。各节点独占 [工作进程](../src-tauri/audio-runtime/src/process.rs)，无导入解释器限制模块内存与执行燃料。每次请求只有一个在途块，校验流代次、序号、帧位置、操作、帧数、采样率、输入长度和参数的完整回显。等待有硬超时，连续四个至少 256 帧的块超过均分的 80% 时间预算会停用对应 DSP。同步 IPC 仅发生在生产端，输出回调只消费已提交帧，欠载填零且未消费部分不推进时钟。串联前瞻按节点逐步消耗，尾部补零，不增加成曲帧数。一次超时仍可能耗尽缓冲，不能由短测推断所有设备均无掉音。

**授权。** 仅主窗口可管理，独立 SQLite 库存签名包。安装时校验角色、签名和确认摘要，升级只接受同密钥同角色更高修订号。激活按摘要和当前 native session 绑定，活动引用阻止升级、停用和卸载。启动时不会扫描执行任何已装包，损坏包在列表中隔离。切歌、停止、退出或引擎故障释放工作进程及本曲授权。启用列表只在本次应用进程中有效。Web 切换有明确释放提示。原生路由变动更新 backendEpoch，沿用原队列和加载身份。

## 可复现验证

从项目根目录运行，Windows 需要 MSVC、Windows SDK、WebView2、默认立体声输出设备。使用 PowerShell 和本机 Playwright Core。最后一个参数指向已安装的 playwright-core 的 index.mjs，项目可直接解析该依赖时可省略。

```powershell
bun run build
node --experimental-strip-types --test tests/desktopBackend.test.ts tests/playbackController.test.ts tests/equalizer.test.ts tests/presetPackages.test.ts tests/extensions/themeAcl.test.ts
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'src-tauri/target'
cargo test --locked --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk -- --test-threads=1
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --no-default-features native_audio::
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features audio-extensions native_audio::
cargo build --locked --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk --bin audio-sdk
$env:TAURI_CONFIG = '{"identifier":"com.nanomusic.audioqa.extensions","productName":"NanoMusic Audio QA","app":{"windows":[{"label":"main","title":"NanoMusic Audio QA","width":1280,"height":820,"visible":false,"decorations":false}]}}'
try {
    cargo build --locked --manifest-path src-tauri/Cargo.toml --bin nanomusic --no-default-features --features tauri/custom-protocol,audio-extensions
    if ($LASTEXITCODE -ne 0) { throw 'QA build failed' }
    $qa = Join-Path $env:TEMP ("extensions-qa-" + [guid]::NewGuid() + ".exe")
    Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR/debug/nanomusic.exe" -Destination $qa
} finally {
    Remove-Item Env:TAURI_CONFIG -ErrorAction SilentlyContinue
}
node scripts/audio-extensions-regression.mjs $qa "$env:CARGO_TARGET_DIR/debug/audio-sdk.exe" "本机路径/playwright-core/index.mjs"
cargo build --locked --manifest-path src-tauri/Cargo.toml --bin nanomusic
```

[实机脚本](../scripts/audio-extensions-regression.mjs)仅适用于上述专用 QA 身份。它生成临时密钥并在打包后删除私钥，以不同签名安装三个项目示例，使用独立 WebView 配置、临时静音 WAV 和按进程匹配的目录选择器。脚本保留临时测试目录与独立 QA 曲库，不接触正式曲库。请勿用正式应用运行。最后一条构建命令恢复普通开发二进制。

### 结果

- Windows x64，WebView2 159.0.4402.78，debug 自定义协议构建，默认共享设备 48 kHz，设备回调报告约 10 ms。输入为自生成的 20 秒 8 kHz 单声道静音 WAV。三次独立启动，每轮依次测试官方、示例后端、示例后端加前瞻平滑与等增益两个 DSP。各路由预读、播放、暂停冻结、定位到 19700 ms、自然结束、停止归零、释放和旧会话拒绝均通过。1300 ms 采样点，各路由进度在 1300–1320 ms，静音 RMS 为零。
- 组合路由的下表包含预填和前 1.3 秒播放。分桶上界为 250、500、1000、2000、5000 微秒，末桶更大。耗时只包含串行 DSP 和进程往返。设备延迟加满队列约 110 ms，是缓冲估算，尚无物理回环测量。

| 轮次 | 块数 | 耗时分桶 | 最慢块 | 迟到 / 故障旁路 / 采样点欠载 |
| --- | ---: | --- | ---: | --- |
| 1 | 89 | 0 / 1 / 23 / 41 / 24 / 0 | 3536 μs | 0 / 0 / 0 |
| 2 | 90 | 0 / 8 / 73 / 9 / 0 / 0 | 1289 μs | 0 / 0 / 0 |
| 3 | 90 | 0 / 3 / 22 / 31 / 34 / 0 | 4684 μs | 0 / 0 / 0 |

- [运行时契约测试](../src-tauri/audio-runtime/tests/contract.rs)与协议单测共 9 项通过。覆盖不同块长和输出率、左右声道、非交换效果重排、旁路渐变、越界、错误帧数、NaN、无穷、燃料耗尽、文件截短、签名和升级。超时与旧块使用协议层注入。原生模块关闭扩展 2 项、开启 3 项通过。
- 另用专用 QA 进程实施故障注入。终止单 DSP 后收到 worker-exit，旁路一次，时钟继续，跳转不重启故障节点。终止引擎后 failed 为真、extensions 为空，释放后官方路径正常启动。错误采样率及首块错误帧数均未覆盖原曲 8000 ms 暂停位置或原双节点。活动卸载、热升级、异签升级、降级均被拒绝，同签升级成功且默认停用。
- 均衡器界面实际完成审阅、核对指纹、安装、启用、组合、暂停与播放中旁路、取消和确认切回 Web。原有 Web 与原生双向切换、暂停定位、WAV → MP4 → WAV、快速切歌和计数回归通过。Edge Web Audio 合成信号回归通过。前端构建通过，仍有大包提示。全部 Node 测试 1044 项中 1043 项通过，已有 [Scene 样本检查](../tests/sceneShaderProcess.test.ts)期望 178 个 shader，当前本地发现 1308 个。

## 首轮结束时仍阻断公开发布的项目

- 独立隔离评审、签名身份治理与撤销、Windows 进程级资源硬限制、发布安装包验收。当前边界为无导入 Wasm 解释器加子进程，线性内存上限不等于进程总内存上限。只试用来源已核实的开发模块。
- 长时 CPU、内存和句柄压力、设备变更和休眠恢复、真实声学回环、听感与更多设备实测。仅在默认 48 kHz 设备跑了端到端测试，其他采样率属于运行时测试。
- 独立外部作者闭环、签名轮换与可持久化故障诊断。当前各示例由项目提供，使用不同密钥模拟不同发布者。浏览器、macOS、Android、ARM、独占和多声道均未开放。
