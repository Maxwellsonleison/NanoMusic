# NanoMusic 音频插件实验室 · ABI 1

2027-01-01 · 仅限开发验证 · [运行边界与验收结果](Audio_Playback_A7_A8_Validation.md)

这是独立的 `.nmaudio` 签名包。现有主题、脚本插件、[EQ 预设包](Audio_Preset_Authoring.md)均不能承载可执行音频模块。仅调 EQ 曲线时请使用 `.nmeq`。本实验不提供公开商店、第三方设备驱动、VST 或跨平台兼容承诺。

## 1. 本地开发

在 Windows x64 的项目根目录、已配置 Rust 和桌面构建工具的 PowerShell 中运行。示例把临时测试密钥放在项目外。正式发布者应单独保管私钥，向用户通过可信渠道公布完整公钥指纹。请勿把私钥放进仓库、扩展包或测试报告。

```powershell
$lab = Join-Path $env:TEMP ("nm-audio-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $lab
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'src-tauri/target'
cargo build --locked --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk --bin audio-sdk
$sdk = Join-Path $env:CARGO_TARGET_DIR 'debug/audio-sdk.exe'
& $sdk keygen "$lab/dsp.key"
& $sdk keygen "$lab/backend.key"
foreach ($name in 'unity','smooth','wave') {
    $key = if ($name -eq 'wave') { 'backend' } else { 'dsp' }
    & $sdk pack "examples/audio-extensions/$name.json" "examples/audio-extensions/$name.wat" "$lab/$key.key" "$lab/$name.nmaudio"
}
& $sdk inspect "$lab/wave.nmaudio"
bun run tauri dev --features audio-extensions
```

`keygen` 和 `pack` 拒绝覆盖已有文件。打包接受 WAT 或 Wasm，校验签名后会在 SDK 子进程做角色与 ABI 试运行。仅对自己控制的源码打包。`inspect` 仅解析、验签、展示描述，不执行模块。实验构建仍使用应用的本地数据目录，隔离验收请使用[独立 QA 构建](Audio_Playback_A7_A8_Validation.md)。

## 2. 试用、升级和退出

1. 在均衡器的「音频插件」中选择包。检查名称、ID、作者、角色、采样率和前瞻帧数。从独立可信来源取得完整 64 位十六进制指纹，填入发布者指纹。自签名仅证明持有对应私钥，作者名称为自述。
2. 确认安装会在工作进程加载模块并探测角色，此时不传媒体。安装完成后再点「本次启用」。每次启动均须重新启用和选用。
3. 选择支持的本地曲目，使用原生引擎并暂停。选候选解码器或添加 DSP，按需要上移排序，点「应用到本曲」。只有「正在使用」和实际节点行反映已提交状态。当前解码器示例需要标准 PCM16 WAV，fmt 块在前，data 块头在前 16 KiB 内，单声道或立体声。
4. 播放时可以调混合比例或旁路全部 DSP。旁路保留选择与进程。要撤回访问权，暂停后移出相应节点并应用，或选择「移除全部插件并使用内置解码」。切回 Web 时可取消，确认后释放。停止、替换曲目和退出也会释放。
5. 使用中禁止停用、卸载和升级。升级须同 ID、同角色、同签名密钥且 revision 增大，提交后需重新启用。只保留已安装包，不持久化激活图、进程、混合比例和媒体许可。首次安装及卸载后重新安装均需独立核对指纹。

## 3. 包与资源上限

参考 [Unity](../examples/audio-extensions/unity.json)、[前瞻平滑](../examples/audio-extensions/smooth.json)、[WAV 引擎](../examples/audio-extensions/wave.json)。一个包一个角色。清单字段严格匹配，未知字段拒绝。平台固定 `windows-x86_64`，`abi` 和 `configVersion` 均为 1。稳定 ID 为至少两段点分标识，每段以小写字母开头，仅允许小写字母、数字和连字符，总长不超过 64。revision 为正 u32。rates 是设备输出采样率的非空无重复子集，限 44100、48000、96000。引擎 lookahead 必须为零。

- JSON 包最大 192 KiB，内含 manifest、key、signature、wasm。后三者为标准 Base64。Ed25519 覆盖 SDK 按固定结构序列化的数组 `["nanomusic-audio-v1", manifest, key, wasm]`。用 SDK 生成签名，避免依赖手工重排 JSON。signer 是公钥字节的 BLAKE3，digest 是已签消息的 BLAKE3。
- 每个模块最大 128 KiB。无导入、无 WASI。每进程一个模块实例，最多一块 2 MiB 线性内存，一张最多 1024 元素的表。初始化燃料 300000，每次调用重设为 100000 加 600 × count。初始化限时 3 秒，单次 IPC 等待限时 16 毫秒。宿主不是硬实时调度器。
- Windows 每个工作进程单独加入一个 Job，限制一个进程、96 MiB 提交内存和 25% 系统 CPU 配额。加载模块前切换到不受信任完整性级别，禁止动态代码。任一环节失败即拒绝启动。插件仍只能用解释器提供的内存与入口，不能要求操作系统导入或自建进程。见[隔离边界和压测方法](Audio_Playback_A7_A8_Hardening.md)。
- 每个实验配置最多安装 16 个包。一个会话最多一个后端、三个不重复 DSP，总前瞻不超过 256 帧。上述资源、声道、布局、混合参数和零尾音由 ABI 固定，包不能扩权。首版不支持自行增加延迟、自由长度输出、旁路宿主音量或要求其他媒体。

## 4. Wasm 接口

导出至少一页的 `memory` 及 `nano(op: i32, count: i32, rate: i32, pos: i64, value: f32) -> i32`。输入起点为 0，输出起点为 32768，全部小端。输出 PCM 是交错的左右声道 f32，标称范围 ±1。所有输出帧都必须写入，非有限值和绝对值超过 8 的样本导致整块拒收。除角色探测外，返回值必须等于 count。

| op | 角色 | 输入、时钟和输出 |
| --- | --- | --- |
| 0 | 两者 | 无媒体，返回 1 表示 DSP，2 表示播放后端 |
| 1 | 后端 | count 为媒体头字节数，最多 16384。rate 为设备率。输出四个 u32，依次为源采样率、数据起始字节、每帧字节跨度、总帧数。宿主校验文件范围、源率和时长 |
| 2 | DSP | count 为本节点应输出帧数。输入多含自身 lookahead 帧。rate 为设备率，pos 为首个输出帧的绝对序号，value 为目标湿声比例。返回全湿信号，宿主另行平滑混合 |
| 3 | 后端 | 输入为 count 个定长媒体记录，最多 1024 帧。rate 和 pos 使用源帧时间轴。返回等帧立体声 PCM，单声道需复制到两侧 |
| 4 / 5 | 后端 | 播放或暂停。count 为 1，pos 为宿主消费位置折算的源帧号，返回 1 确认 |
| 6 | 后端 | 定位到源帧 pos。返回 1 确认。宿主可在播放前请求预解码 |
| 7 | 后端 | 停止并释放。返回 1，宿主即使收不到回执也会撤销实例 |

后端必须支持按位置读取。首版只开放经过宿主预检的本地 WAV 定长记录，源率 8–192 kHz，记录跨度 1–16 字节，实际长度不能超出文件。工作进程无法通过 ABI 请求任意偏移、媒体路径或设备。预读可能包含 WAV 元数据。暂停不等于撤销，进程可持有当前流已传入的数据直到释放。

DSP 的主块最多 1024 帧，上游节点还需为下游提供前瞻，输入与输出各自最多 1280 帧。前瞻区可能与下一块重叠，按 pos 计算效果，不要把提前返回的样本重复推进内部状态。尾端前瞻补零，只有真实帧计入消费。参考 [unity.wat](../examples/audio-extensions/unity.wat)、[smooth.wat](../examples/audio-extensions/smooth.wat)、[wave.wat](../examples/audio-extensions/wave.wat)。

## 5. 诊断

- `invalid-signature`、`review-changed`、`incompatible-update` 分别检查签名、确认时的指纹和摘要、升级连续性。
- `invalid-module` 检查导入、角色、内存、入口签名和初始化预算。`incompatible-dsp`、`incompatible-backend` 检查角色和设备率。`chain-limit` 检查节点数量、重复和前瞻总量。
- `wrong-count`、`invalid-pcm`、`guest-trap`、`worker-timeout`、`over-budget`、`worker-exit` 会触发 DSP 故障旁路。故障节点不会因定位自行恢复，暂停后明确重新应用才重试。
- `worker-isolation` 表示系统未能设置工作进程限制。请保留内置路径，记录系统版本、启动方式和错误码供排查。
- `wav-only`、`invalid-stream`、`stream-mismatch` 检查容器、记录范围、采样率和时长。后端中断时，宿主会暂停、释放本曲插件并尝试在原位置准备内置解码器。出现继续播放提示后按播放键即可恢复。若设备或原文件不可用，可在均衡器中手动切回 Web。
