# A7–A8 Windows x64 发布验收

2027-01-01 · NanoMusic 0.3.2 · Windows 11 x64 26200 · 基于 `38ee8b7` 的工作树 · [实施计划](Audio_Playback_Implementation_Plan.md) · [上轮稳定性记录](Audio_Playback_A7_A8_Hardening.md)

**结论　继续内部验证，暂不公开分发可执行音频扩展。** 正式渠道沿用现有发行配置，保持内置播放、EQ 和 A6 预设。Windows 安装包和应用均为 **未签名（NotSigned）**。本轮没有修改正式播放行为、启用实验开关、更新用户安装或开发 MCP。

| 验收项 | 结果 | 边界 |
| --- | --- | --- |
| 真实设备长播 | 重建实验包复验通过，连续 61 分 0.8 秒 | 已与实装文件哈希比对。48 kHz 共享输出，合成静音 WAV，单个连续会话 |
| 安装、升级、卸载 | 通过 | 离线 Windows Sandbox，Session 0 和 Session 1 分别执行，当前用户模式，显式安装目录 |
| 首次启动和升级后 UI | 两组均通过 | 正式版、升级后正式版、实验包的主窗口和设置页均可操作，旧版另作对照 |
| WebView2 登记损坏 | 本机恢复通过 | 保留沙盒失效登记。0.3.1 复现问题，新包使用已验证的本机运行库。在线修复待验 |
| 已安装实验包的插件隔离 | 通过 | 7 项契约、3 个实际进程的策略回读、测试宿主异常退出 |
| 设备中断后的保护和重开 | 隔离验证通过 | 真实 WASAPI 客户端停流、错误标志注入，两种初始状态各两轮 |
| 整机睡眠、休眠和设备热插拔 | 按约定留待现场 | 本轮未改变电源状态、音频端点、默认设备或系统音量 |

## 1. 本轮 WebView2 安装与首启回归

[检测和恢复说明](Windows_WebView2_Installer.md) · [正常登记输入](audio-a7-a8-evidence/webview-healthy-plan.json) · [正常登记结果](audio-a7-a8-evidence/webview-healthy.json) · [失效登记输入](audio-a7-a8-evidence/webview-stale-plan.json) · [失效登记结果](audio-a7-a8-evidence/webview-stale.json)

两包均由完整 Tauri 构建生成。安装器使用相同的微软签名 Evergreen 引导程序，两个 NanoMusic 安装包与主程序均未签名。下表为本轮新产物。第 2 节的长播结论只对应修复前的哈希，本轮没有再次做跨小时播放。

| 包 | 安装包 SHA-256 | 安装后主程序 SHA-256 |
| --- | --- | --- |
| 正式 0.3.2 | `75B426D5C0BDB92E4124D1286B0E2EAD17F97E94DCE69DCD4271C8DF41EE338A` | `72179ECACC112086CB7D27EA986361A8A05A3E5B1940A87BBF4F9F405783B7D8` |
| 实验 0.3.2 | `4F749352EB6A4C9B80A50DDCD8433554CCD404895197F8CAFDA5208A37185F38` | `D7A315957936F265F23D340327A630E25228F0FC97CCBA93FA88AB085C9016D8` |

使用两个独立、断网且不可见的桌面沙盒，均执行当前用户静默安装、0.3.1 原地升级、首次启动、卸载与实验包工作进程检查。`usesDefaultDiscovery` 仅表示测试没有给真实首启注入浏览器目录或调试参数。`probe-*` 记录应用自己的决定。

- 正常登记组沿用下文的来宾校正步骤。三次新版探测均为 `0`，包括旧版在内的四次首启均能操作导航、打开设置页。
- 失效登记组保留 `159.0.4402.72.deleting`。旧版按预期报找不到运行库，单列为对照。新版三次探测均为 `10`，三个实际窗口均使用 `159.0.4402.78`，验证结束后登记仍旧失效。应用恢复仅作用于本次进程。
- 两组都额外指定不存在的浏览器目录，安装和升级均返回 `4`。全新安装未写入程序或卸载项，升级失败后仍能核对旧版主程序哈希、版本及两个数据目录标记。移除测试参数后安装和升级成功，首次启动后再次检查两个标记。实验包 7 项契约通过，三个工作进程在宿主退出后全部回收。
- 调试中遇到固定等 3 秒时渲染进程尚未出现，以及一次实验包设置点击未生效。最终脚本最多等 30 秒观察渲染进程，要求导航控件连续可用至少 1 秒，再单次点击并核实页面文字。记录的等待时间是轮询观测值。
- 独立断网沙盒中，仅将来宾失效的 `Clients.pv` 暂置空，Tauri 的引导阶段退出 `2`，未写入主程序。系统目录不允许移动或创建版本目录，没有修改权限。未验证完全没有运行库的机器或真实在线下载成功。用 [NSIS 测试](../scripts/test-webview2-installer.ps1)替身单独覆盖 8 条分支，包含引导程序报告成功但复查仍不可用。未实测先卸载旧版的交互流程。

### 修复前的产物和安装结果

[发行工作流](../.github/workflows/release.yml)的 Windows 命令使用 `--locked --no-default-features`，正式构建不含音频 Wasm 工作入口。实验包使用独立名称、标识 `com.nanomusic.audioqa.extensions` 和 `audio-extensions`。两包均为 NSIS x64、`currentUser`。同一版本重新构建的产物需重新记录哈希并复验。

| 文件 | SHA-256 |
| --- | --- |
| 正式配置 `NanoMusic_0.3.2_x64-setup.exe` | `FCAC4EA43D96658DE860D5F08B503025B15F03E287472C07E2B9D5E7D7DC6CB7` |
| 正式安装后的 `nanomusic.exe` | `863CE472A9BE97AC1C7D4243E35340AB4C050FD6B5A9F7B9752F13572E48E62B` |
| 内部 `NanoMusic Audio QA_0.3.2_x64-setup.exe` | `7A366CDF42A7AE0A32D448448578362E5F7F1E5C095331B3405F4E822073BD8A` |
| 实验安装后的 `nanomusic.exe` | `205AD13601549A9B2CAC00C435CDCF59C711E8AAFA65FB15131FCDA720878092` |
| 本地升级基线 `NanoMusic_0.3.1_x64-setup.exe` | `94D8CDD1241EBBEABD0FFC4AB96B2AF77CBB0425DEE2D88CAA6CB059AA634B65` |

- [宿主脚本](../scripts/windows-audio-installer-acceptance.ps1)检查版本、产品、架构、安装范围、能力标记和 Authenticode 状态。按本项目 tauri-utils 的 NSIS 标记规则在内存中把唯一的 `__TAURI_BUNDLE_TYPE_VAR_UNK` 换为 `__TAURI_BUNDLE_TYPE_VAR_NSS`，预测安装后文件的完整哈希。哈希一致只说明字节符合本次构建，无法证明发布者身份。音频包自己的 Ed25519 签名与 Windows 应用签名分别验证。
- 用新建的离线沙盒运行[来宾脚本](../scripts/windows-audio-installer-guest.ps1)。只读映射本次输入，另映射空的结果目录供写入。关闭网络、剪贴板、音频输入及虚拟 GPU。退出时只关闭本轮创建的沙盒。参考 Microsoft 的 [Sandbox CLI](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-cli) 和 [WSB 配置](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file)。
- 来宾为 10.0.26100。分别在非交互式 SYSTEM 会话和带登录用户的独立桌面复测。正式包全新安装、卸载、安装 0.3.1、原地更新 0.3.2、卸载，再安装与卸载实验包，安装器和卸载器退出码均为 0。核对 HKCU 卸载项、版本、路径、卸载程序、应用哈希和卸载后清理。没有复制个人曲库，也没有验证真实数据库迁移、快捷方式或双击安装向导。
- 首次尝试直接对 Cargo 构建做 `tauri bundle`，实验程序依赖 `VCRUNTIME140.dll` 和 `VCRUNTIME140_1.dll`，在干净沙盒里提前退出。本轮改用完整 `tauri build`，重新检查导入表与实装运行时。表中仅列复测后的实验安装包。旧实验包不应交付。

### 交互式首次启动

用[独立桌面启动器](../scripts/windows-audio-desktop.cs)把 Windows Sandbox 客户端放在新建且未激活的 Win32 桌面内，来宾通过 `LogonCommand` 以 WDAGUtilityAccount 运行。宿主应用、系统音量、默认声卡和电源状态保持原样。会话 0 只验安装与工作进程，不能作为桌面验收依据。相关机制见 [Windows 启动桌面选择](https://learn.microsoft.com/en-us/windows/desktop/api/processthreadsapi/ns-processthreadsapi-startupinfoa)和 [Sandbox 配置示例](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-sample-configuration)。

**对照组。** [原始沙盒输入](audio-a7-a8-evidence/unmodified-plan.json)与[失败记录](audio-a7-a8-evidence/unmodified.json)显示磁盘存在 WebView2 `159.0.4402.78`，版本和 `EBWebView` 登记指向 `159.0.4402.72.deleting`。四次启动均收到找不到 WebView2 的错误。生成的 NSIS 脚本只在 `pv` 为空时进入运行库安装分支，在这个场景安装成功不代表首启成功。微软签名的 x64 离线安装器在两个独立沙盒中均返回 `0x80040902`。只校正版本仍失败，指定已有目录进行诊断后界面可用。参见 [WebView2 发行与检测](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。

**正常登记组。** [输入哈希](audio-a7-a8-evidence/healthy-plan.json)和[实装记录](audio-a7-a8-evidence/healthy.json)对应同一批安装程序。对照宿主的微软签名和版本登记，核对沙盒内 `msedgewebview2.exe` 和 x64 `EmbeddedBrowserWebView.dll` 两个文件的 SHA-256。只在新沙盒中将失效的两个 `pv` 及 `EBWebView` 路径与现有文件对齐。随后按默认方式启动，不指定运行库路径、用户数据目录或调试端口。没有向主机注册表写入，也没有改动安装包。

| 启动顺序 | 界面检查 | 已启动的音频工作进程 |
| --- | --- | --- |
| 全新正式版 0.3.2 | 主页、歌曲列表可见，进入设置后显示通用与播放 | 0 |
| 独立数据目录下的 0.3.1 | 同上 | 0 |
| 原地升级至正式版 0.3.2 | 同上，升级前的两处数据标记在首启后仍存在 | 0 |
| 全新实验包 0.3.2 | 同上，窗口标题为 NanoMusic Audio QA | 0 |

修复前，正常登记的两个独立沙盒均通过四次启动。脚本检查实际窗口、WebView2 浏览器及渲染进程，通过 Windows UI Automation 调用设置按钮并验证页面内容。每次读取到 19 个按钮，数量只作观察值。测试结束后在来宾内终止测试进程，未验证用户正常退出。失效登记的修复结果见第 1 节。

## 2. 实时播放与资源

### 重建实验包复验

北京时间 22:05:21.743 至 23:06:22.753。长播在本机独立桌面上使用从重建实验 NSIS 提取的程序，首启测试在离线沙盒内执行。运行中核对了主进程、3 个工作进程的路径、父子关系和文件哈希。四者 SHA-256 都等于第 1 节的实装文件 `205AD136…878092`。本次未在用户系统上执行安装器。

原生输出为 48 kHz 共享立体声，设备回调报告 10 ms 延迟。使用临时 8 kHz 单声道静音 WAV、零音量和同一组 WAV 解码器、smooth 与 unity。独立桌面内完成主界面加载、QA 标识与能力核对、临时文件夹授权和三个示例包的安装与启用，先验证内置与示例后端，再进入双 DSP 连续播放。

| 观测项 | 重建实验包 |
| --- | --- |
| 连续性 | 设备进度增加 3660.800 秒，单调计时增加 3660.796 秒，UTC 墙钟增加 3661.010 秒 |
| 资源采样 | 122 次，最大间隔 31.028 秒，4 个进程 ID 保持不变 |
| DSP | 171666 块，平均 314.53 µs，最慢 14.194 ms，1 帧前瞻 |
| 耗时分布 | 以 250、500、1000、2000、5000 µs 为上界的 5 档和其余超出部分分别为 72172、79621、19053、791、23、6 块 |
| 异常 | 欠载、迟到、拒绝、故障旁路和记录到的插件故障均为 0 |
| 时钟和队列 | 最大偏差 44 ms，采样最低 3328 帧，约 69.3 ms |
| 资源合计 | 私有内存 28.98 → 27.79 MiB，峰值 28.98 MiB。句柄 1186 → 1105，峰值 1186。CPU 增量 83.43 核秒，不含 WebView 子进程 |
| 结束与清理 | 暂停重排、混合、旁路、定位、EOF、停止、释放、旧命令拒绝及卸载通过，4 个测试进程均退出 |

[原始长播日志](audio-a7-a8-evidence/installed-61min.txt)与[沙盒实装记录](audio-a7-a8-evidence/healthy.json)联合生成[验收摘要](audio-a7-a8-evidence/installed-soak.json)。可在项目根目录离线复核，不启动播放器。

```powershell
node scripts/check-audio-soak.mjs docs/audio-a7-a8-evidence/installed-61min.txt docs/audio-a7-a8-evidence/healthy.json
```

随后在相同镜像上[追加故障与资源释放复测](audio-a7-a8-evidence/recovery.txt)。终止单个 DSP 后继续播放，旁路 1 次，定位不重启故障节点。解码器在播放中退出时冻结于 8870 ms，脚本模拟明确的恢复操作后推进至 9330 ms。暂停期间退出时为 8200 → 8660 ms。两者均拒绝未确认的旧播放命令。随后重复 5 轮会话，首末均为 741 个句柄和 23228416 字节主进程私有内存。

### 上轮打包前基线

北京时间 21:01:26.267 至 22:02:27.129。Windows 默认共享立体声输出，设备测试期间读到 Realtek USB2.0 Audio，48 kHz，回调报告延迟 10 ms。临时 8 kHz 单声道静音 WAV、零音量，启用示例 WAV 后端、smooth 和 unity 两个 DSP。仅使用独立 QA 身份，没有访问个人音源。

基线程序为打包前的 Cargo Release QA，SHA-256 为 `74B321950D77406F367AF134911CD10E519602919701539B684E0B96A0FF121B`。与重建后的实验包分开统计。

| 观测项 | 结果 |
| --- | --- |
| 连续性 | 设备消费位置增加 3660.800 秒，单调计时增加 3660.806 秒，UTC 墙钟增加 3660.862 秒 |
| 资源采样 | 122 次，最大间隔 31.010 秒，4 个进程 ID 保持不变 |
| DSP | 累计 171667 块，平均 364.2 µs，最慢 17.478 ms，1 帧前瞻 |
| 耗时分布 | ≤250、≤500、≤1000、≤2000、≤5000、>5000 µs 六个互斥区间分别为 66165、63907、40484、1098、12、1 块 |
| 异常 | 欠载、迟到、拒绝、故障旁路和记录到的插件故障均为 0 |
| 时钟和队列 | 最大进度偏差 24 ms，采样最少剩余 3328 帧，约 69.3 ms |
| 资源合计 | 私有内存 37.84 → 36.92 MiB，峰值 37.84 MiB。句柄 1252 → 1171，峰值 1252。CPU 增量 127.20 核秒，不含 WebView 子进程 |
| 结束与清理 | 播放时重配置被拒绝、混合与旁路、暂停重排、尾部定位和 EOF、停止、释放、拒绝旧命令、卸载三个包均通过。脚本退出码 0，4 个测试进程均已退出 |

块计数包含采样前的预填和约 1.3 秒预播。单块耗时只统计 DSP 与进程往返。长播每秒左右检查播放状态和进度，每 30 秒左右采样资源。静音可验证消费时钟和异常计数，无法证明可听质量。未见首末资源增长，仍需更长压力测试才能评估稀有泄漏。

[日志验收器](../scripts/check-audio-soak.mjs)要求播放、单调计时、墙钟均至少一小时，工作进程稳定，采样间隔不超过 45 秒，偏差小于 500 ms，私有内存和句柄首末增量分别小于 32 MiB 和 24。它还会拒绝故障、计数器重置、数据缺口和缺失成功收尾的记录。本机原始记录和沙盒报告保存在构建目录 `src-tauri/target/audio-lab-accept/acceptance/`，其中 `qa-61min.log` 的 SHA-256 为 `881F75A7C9B42FB636ED77F56C3E7C695A34E128062A64D87FCD797A89C48033`。该目录不加入版本控制。

## 3. 实验安装包的进程隔离和离线渲染

1. 在沙盒中把[契约测试](../src-tauri/audio-runtime/tests/contract.rs)的工作程序指向已安装的实验版。通过 7 项用例，覆盖包身份、版本和封闭字段、禁止导入、内存、角色、采样率、PCM 通道与帧数、前瞻与混合、节点顺序、陷阱与耗尽预算、非法浮点、解码定位、EOF 和源截断。默认 SDK 测试另有 4 项运行时单测通过。
2. [沙盒测试宿主](../src-tauri/audio-runtime/tests/contract/installed.rs)同时启动一个后端和两个 DSP 进程。核对父进程、安装路径和启动参数，持有原始进程句柄。第二个测试进程从 Windows 独立回读三者的 Job 归属、Untrusted 完整性级别、禁止动态代码策略。强制结束测试宿主后，每个原始句柄均在 3 秒等待限额内确认退出，残留 0。
3. [Job 单测](../src-tauri/audio-runtime/src/isolation.rs)另验不可继承句柄、宿主未加入工作 Job、进程限制标志、每 Job 一个进程、96 MiB 进程提交内存、25% CPU 硬配额及最后句柄关闭回收。预算按进程分别实施。以上检查未覆盖独立安全审计、AppContainer 或外部作者签名撤销。
4. 从实验 NSIS 提取并核对与安装后相同的二进制，用作[离线渲染](../src-tauri/audio-runtime/tests/endurance.rs)的工作进程。60 次独立渲染各一分钟，48 kHz 非静音立体声，172800000 帧、168780 块，耗时 30.470 秒，最慢 868 µs，迟到 0。校验渐入后的左右声道、前瞻尾帧和 EOF。该项不计入实时播放时长。

## 4. 设备中断与恢复

[设备测试](../src-tauri/src/native_audio/extensions/device_validation.rs)只编入 Rust 测试，默认忽略。测试控制器通过原生 Player 与真实共享输出工作，三个插件进程来自第 1 节实验安装包。使用独立临时文件、临时签名密钥和零音量。两轮共 8 次，位置单位为毫秒。

| 边界 | 原状态 | 首轮冻结 → 恢复采样 | 复测冻结 → 恢复采样 |
| --- | --- | --- | --- |
| 暂停并恢复本客户端 WASAPI 回调 | 播放 | 410 → 810 | 400 → 810 |
| 同上 | 暂停 | 400 → 800 | 400 → 800 |
| 注入 CPAL 错误回调设置的故障位 | 播放 | 400 → 800 | 400 → 800 |
| 同上 | 暂停 | 400 → 800 | 400 → 800 |

第一组停流超过 2 秒，恢复回调后由实际间隔检测触发保护。第二组从设备错误信号进入播放器的位置开始。两组都检查失败且非自然结束、消费位置冻结、拒绝旧播放和插件恢复命令、释放 Player 后插件引用回收。测试主动重开内置路径并定位，等待时进度不动，明确发送播放命令后才推进。两列的差值包含约 400 ms 的主动播放，不能用作故障恢复耗时。

没有调用系统电源管理或禁用设备。这些测试在 Player 层执行，尚未覆盖真实驱动通知、设备重枚举、整机唤醒后的 IPC、UI 提示以及物理回环听感。

## 5. 回归和发布条件

- `node scripts/release.mjs check` 通过。上轮原生模块常规构建 2 项、打开实验开关 3 项通过，真实设备用例另行显式执行。本轮通过 124 项 Node 用例、1 项 Rust 版本解析测试及 8 项 NSIS 替身测试。
- 上轮全量 Node 1045 项中 1044 项通过。已有 [Scene 素材断言](../tests/sceneShaderProcess.test.ts)期望 178 个 shader，当前目录发现 1308 个。该断言保持原样，本轮只重跑聚焦测试。
- 公开开放 A7、A8 前，还需按[实施计划](Audio_Playback_Implementation_Plan.md)完成独立隔离评审、外部作者闭环、身份与撤销演练、多设备和采样率的物理听感与延迟、下列桌面及整机验收。当前未签名产物没有经过受信发布者或 SmartScreen 信誉验收。签名或重打包后应对最终字节重新执行安装和启动验证。

## 6. 复现

从项目根目录运行。使用装有 MSVC、Windows SDK、Rust、Bun、Node、WebView2 的 Windows x64 构建环境和 PowerShell 7.2 以上版本。沙盒测试还需要本机可用的 `wsb.exe`。以下构建命令在独立终端执行，发行包和实验包分别使用自己的输出目录。使用前先确认工作树和前端依赖。

```powershell
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target/audio-accept'
bun run tauri build --config src-tauri/tauri.windows.release.conf.json -- --locked --no-default-features
if ($LASTEXITCODE) { throw 'Stable build failed' }
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target/audio-lab-accept'
$qaConfig = '{"identifier":"com.nanomusic.audioqa.extensions","productName":"NanoMusic Audio QA","app":{"windows":[{"label":"main","title":"NanoMusic Audio QA","width":1280,"height":820,"visible":false,"decorations":false}]}}'
bun run tauri build --config src-tauri/tauri.windows.release.conf.json --config $qaConfig --features audio-extensions -- --locked --no-default-features
if ($LASTEXITCODE) { throw 'QA build failed' }

$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target/audio-contract'
$env:RUSTFLAGS = '-C target-feature=+crt-static'
$artifacts = cargo test --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk --locked --test contract --no-run --message-format=json-render-diagnostics
if ($LASTEXITCODE) { throw 'Contract build failed' }
$contract = $artifacts | ForEach-Object { $_ | ConvertFrom-Json } |
    Where-Object { $_.target.name -eq 'contract' -and $_.executable } | Select-Object -ExpandProperty executable
Remove-Item Env:RUSTFLAGS, Env:CARGO_TARGET_DIR
$previous = 'src-tauri/target/release/bundle/nsis/NanoMusic_0.3.1_x64-setup.exe'
./scripts/windows-audio-installer-acceptance.ps1 -PreviousInstaller $previous -ContractTest $contract
```

`$previous` 可指向另行保留的旧版 NanoMusic 安装程序。无额外参数时只验会话 0 的安装和隔离。输出目录中 `input/plan.json` 记录输入哈希，`reports/result.json` 记录分项结论，`contract.log` 和 `policies.log` 记录测试结果。首启验收应在上述终端追加运行以下命令。

```powershell
./scripts/test-webview2-installer.ps1
# 适用于来宾中存在 .deleting 失效登记且旧版能复现报错的环境。
./scripts/windows-audio-installer-acceptance.ps1 -PreviousInstaller $previous -ContractTest $contract -PrivateDesktop -ExpectStaleWebView
# 仅对已确认指向缺失 .deleting 目录且软件文件与主机完全匹配的沙盒使用。
./scripts/windows-audio-installer-acceptance.ps1 -PreviousInstaller $previous -ContractTest $contract -PrivateDesktop -MatchSandboxWebView
```

两轮各自创建独立虚拟机。若来宾原本就有可用运行库，直接使用 `-PrivateDesktop`，不指定登记选项。检查 `desktopPassed`、`passed`、各场景的 `probe-*`、`navigation` 和 `settings`。仅失效组的旧版要求精确复现运行库缺失报错。保留两份结果。没有独立桌面客户端时脚本报错退出，不能自动改用会显示界面的 `-Interactive`。

实机长播使用独立 QA 身份。`$qa` 指向从第 1 节实验 NSIS 中提取的 `nanomusic.exe`，可用 7-Zip 提取。`$playwright` 指向本机 `playwright-core/index.mjs`，`$runDir` 指向正常登记组打印的临时验收根目录。在同一 QA 身份下串行执行测试。[独立桌面脚本](../scripts/windows-audio-private-desktop.ps1)先核对哈希，随后由后台桌面内的目录选择器授权临时媒体目录。只清理该身份的示例插件。

```powershell
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target'
cargo build --manifest-path src-tauri/audio-runtime/Cargo.toml --features sdk --bin audio-sdk --locked
$sdk = Join-Path $env:CARGO_TARGET_DIR 'debug/audio-sdk.exe'
$env:NM_AUDIO_ACCEPT_SDK = $sdk
$env:NM_AUDIO_TEST_WORKER = $qa
try {
    cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --features audio-extensions --no-default-features native_audio::extensions::device_validation:: -- --ignored --nocapture --test-threads=1
    if ($LASTEXITCODE) { throw 'Device test failed' }
    cargo test --manifest-path src-tauri/audio-runtime/Cargo.toml --locked --features sdk --release --test endurance -- --ignored --nocapture
    if ($LASTEXITCODE) { throw 'Offline render failed' }
} finally {
    Remove-Item Env:NM_AUDIO_ACCEPT_SDK, Env:NM_AUDIO_TEST_WORKER
}
$log = Join-Path $env:TEMP "nm-soak-$([guid]::NewGuid()).log"
./scripts/windows-audio-private-desktop.ps1 -App $qa -Sdk $sdk -Playwright $playwright -Plan "$runDir/input/plan.json" -Log $log -Seconds 3660
node scripts/check-audio-soak.mjs $log "$runDir/reports/result.json"
if ($LASTEXITCODE) { throw "Telemetry rejected. See $log" }
```

## 7. 保留的现场验收

使用不影响日常工作的测试机，先记下应用哈希、声卡型号、系统版本、采样率和默认输出。所有现场项独立记结论，记录时间、预期、实际、系统事件或设备证据与恢复位置。

| 场景 | 动作 | 必查结果 |
| --- | --- | --- |
| 普通用户与历史数据 | 在普通用户测试机用授权音源建歌单、修改 EQ、退出，再升级 | 保留旧数据与设置，验证播停、切歌、进度、音量、静音、EQ 与正常退出 |
| 睡眠与休眠 | 播放和暂停各执行一次系统睡眠、一次休眠，保留睡眠和恢复时间。若系统不支持某种状态，另选设备 | 无意外出声、跳曲或伪 EOF。记录是否真正发生回调中断，在设备失效时插件释放、旧会话不能触发播放 |
| USB 和蓝牙 | 远离日常设备，断开实际使用的 USB 输出或蓝牙连接，再接回。分别测试有无备用输出以及采样率变化 | 不意外转到扬声器。设备丢失后保持静音，清理工作进程，恢复后由用户选择重新打开。只有显式播放后进度才推进 |
| 用户界面与听感 | 在测试会话中使用已授权非静音信号复核故障提示、手动 Web 回退及设备重开 | 检查队列、原位置、静音、EQ、恢复提示、爆音和回环延迟，单独记录听感与测量结果 |

[实机脚本](../scripts/audio-extensions-regression.mjs)提供可选记录模式。使用上述 QA 变量和交互终端。`NM_AUDIO_MANUAL_DEVICE` 可取 `sleep-playing`、`sleep-paused`、`hibernate-playing`、`hibernate-paused`、`unplug-playing` 或 `unplug-paused`。与长播、进程故障注入和循环测试分开执行。

```powershell
$env:NM_AUDIO_MANUAL_DEVICE = 'unplug-playing'
try {
    node scripts/audio-extensions-regression.mjs $qa $sdk $playwright
} finally {
    Remove-Item Env:NM_AUDIO_MANUAL_DEVICE
}
```

看到 `Ready for operator action` 后由现场人员执行操作。脚本轮询故障与资源释放，看到 `Parked` 后恢复测试端点，输入 `resume` 才请求静音内置重开。脚本不会执行电源、拔插或端点切换操作。它专门检查故障路径，若系统保留原流、看门狗回收会话或没有观察到预期错误，要单列诊断，不能直接判定通过。测试记录不能代替现场动作凭证。
