# NanoMusic 开发指南

[返回产品首页](../README.md) · [版本管理与发布](RELEASE.md)

以下命令均在仓库根目录执行。

## 技术栈

- 前端：React、TypeScript、Vite
- 桌面壳：Tauri 2
- 视觉渲染：Canvas、Web Audio API、Three.js
- 原生能力：Rust / Tauri Commands

## 开发环境

准备以下工具。

- Bun 和 Node.js（含 npm）
- Rust stable（包含 Cargo）
- 当前平台的 Tauri 2 构建依赖

### 安装依赖并启动桌面应用

```bash
bun install --frozen-lockfile
bun run tauri dev
```

### 仅启动前端开发服务器

```bash
bun run dev
```

### 构建前端

```bash
bun run build
```

### Windows 安装依赖

Windows 发行包内嵌 WebView2 Evergreen 引导程序。首次打包时 Tauri 需要取得该文件，目标电脑缺少运行库时可能仍需联网。检测、修复和离线行为见 [WebView2 安装与首启检查](Windows_WebView2_Installer.md)。可在 PowerShell 7 中运行 `./scripts/test-webview2-installer.ps1` 验证 NSIS 处理探测结果和修复返回值的逻辑。

### 本地协议（可选）

默认构建不读取本地协议。如需在本机打包时同时启用安装协议和设置页阅读入口，将 UTF-8 文本放在 `legal/NanoMusic.zh-CN.txt`，并在平台配置后追加 `--config src-tauri/tauri.local-terms.conf.json`。该文件已由 Git 忽略，但启用后生成的安装包和应用会包含原文。

```bash
bun run tauri build --config src-tauri/tauri.windows.release.conf.json --config src-tauri/tauri.local-terms.conf.json -- --locked --no-default-features
```

## macOS 开发与构建

安装 Xcode Command Line Tools（`xcode-select --install`）、Rust stable、Node.js 24 和 Bun。安装完整 Xcode 时，确认开发者工具路径指向已安装的 Xcode。

```bash
bun install --frozen-lockfile
npm run tauri -- dev
npm run build:mac
open src-tauri/target/release/bundle/macos/NanoMusic.app
```

Tauri 自动合并 `src-tauri/tauri.macos.conf.json`，提供原生窗口按钮、系统菜单、Command 快捷键和 `.app` 打包。关闭窗口会保留播放，点击 Dock 图标可以恢复窗口；使用 `Cmd+Q` 退出应用。`Cmd+O` 选择音频，`Cmd+Shift+O` 添加音乐目录，`Cmd+,` 打开设置，`Cmd+F` 搜索音乐，`Cmd+Shift+P` 播放或暂停。

macOS 调试构建的「Scene 高清渲染」提供默认、2×、3×、4×。默认沿用显示器与节能策略，其余档位将 **Scene 实际显示区域的逻辑宽、高** 分别乘以所选倍数，不额外乘 Retina 像素比。例如 1600×900 区域的 3× 目标为 4800×2700，共 9 倍逻辑像素。实际输出受 GPU 尺寸及当前档位的像素、缓冲预算限制，过载时沿用降帧机制；其他平台和非 Scene 效果不使用该档位。调试构建读取旧版高清开关时，开启状态迁移到 2×。

Mac 使用专属的紧凑主页、分组侧栏和固定搜索工具栏，保留沉浸式播放页；原生菜单跟随应用语言，设置版本读取实际打包版本。

默认构建当前主机架构。通用包已构建，包含 arm64 和 x86_64，已在 Apple Silicon 上启动验证；Intel 实机和旧版 macOS 仍需验收。当前包使用本地 ad hoc 签名，面向公开分发时仍需 Developer ID 签名和 Apple 公证。

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build:mac:universal
node scripts/verify-macos-bundle.mjs src-tauri/target/universal-apple-darwin/release/bundle/macos/NanoMusic.app --universal
npm run test:mac
```

Mac 设置中的“性能与系统”提供自动、高画质和节能模式。隐藏、最小化或完全遮挡主窗口时停止视觉刷新，音频继续播放；系统开启“减少动态效果”时使用静态歌词。Mac 产品构建关闭 `dev-tools` 默认特性，包内只包含主程序；原有 `cargo run --bin test_bilibili` 和 `cargo run --bin download_test` 开发入口仍可直接使用。

公开分发配置位于 `src-tauri/tauri.macos.distribution.conf.json`。准备好 Developer ID 和 Apple 公证凭据后，使用 `npx tauri build --target universal-apple-darwin --config src-tauri/tauri.macos.distribution.conf.json -- --locked --no-default-features` 构建签名包。凭据通过环境或受保护的钥匙串提供，仓库不保存证书及密码。

macOS 适配验证记录和后续设计方案见 [Mac 适配与设计优化方案](macOS_Adaptation_and_Design.md)。Windows 继续使用原来的公共配置和平台专属实现。

## 播放特效与插件

首页侧边栏提供「界面主题」和「插件管理」独立入口。播放特效在设置与播放器特效选择器中选择，`T` 可打开或关闭播放器特效选择器。Scene 项目属性及渲染参数调节仅在调试构建中开放。后续插件的能力范围、固定入口、权限及启停卸载闭环以 [有界插件平台架构决策](../architecture/ADR-0002-bounded-plugin-platform.md) 为准。

正式版仅接受 `.nmplugin` 新导入。Schema 3、Host API 2.0/2.1 支持界面主题、歌词来源和音频下载来源。格式 1、2 旧播放包仅供归档查看和卸载。升级时会备份配置和原选择，播放回到宿主默认组件。卸载会删除该包的本机备份，详见[归档与恢复](Plugin_Playback_Adapter_Exit.md#第八步实施记录)。macOS 和 Windows 普通 release 构建可新装纯主题和纯歌词来源，默认保留原下载器。Cargo 特性 `plugin-updates` 单独开启 API 2 插件升级，`plugin-audio` 开启音频来源并切换下载入口。调试构建与 `plugin-release-candidate` 同时开启两项。含音频的混合包需要音频支持才能导入或升级。

普通开发服务器和调试应用也按只读归档处理旧播放包。播放器和界面主题使用[宿主播放验收](Plugin_Playback_Adapter_Exit.md#第十步实施记录)，外部背景与歌词交接见[第十一步](Plugin_Playback_Adapter_Exit.md#第十一步实施记录)。格式 2 预览和共存测试使用[专用验收入口](Plugin_Playback_Adapter_Exit.md#第九步实施记录)。新插件的检查与打包使用 `npm run plugin:check`、`npm run plugin:pack` 或独立 `plugin_sdk`。

[作者契约](Plugin_API2_Development_Contract.md) · [示例与打包命令](../examples/plugins/README.md) · [API 2.0 验收表](Plugin_API2_Review_and_Acceptance.md) · [插件系统收敛评审](Plugin_Convergence_Review.md) · [上线前复审与实施记录](Plugin_Prelaunch_Review.md) · [旧播放适配器退出方案](Plugin_Playback_Adapter_Exit.md)

### 插件发布待办

- 正式版若要默认开启插件升级或音频来源，先按[验收表](Plugin_API2_Review_and_Acceptance.md)复核对应构建。重点检查原生窗口中播放与背景的连续性、来源撤权、任务恢复、升级失败回滚及分发包差异。
- 旧格式的性能、资源回收、键盘与 VoiceOver 缺口保留在 [P4 历史验收](Plugin_P4_Acceptance.md)中。只在复查旧基线时使用，现行格式 1、2 存量包继续按[只读归档规则](Plugin_Playback_Adapter_Exit.md)处理。

## 音频播放

[播放控制器](../architecture/ADR-0004-playback-engine-and-audio-effects.md)已用于桌面播放与本机自动化。桌面默认使用 Web 播放，Android 沿用原生服务。分项结果见 [A0–A2 平台适配](Audio_Playback_A0_A2_Validation.md)、[A3–A4 播放契约与 EQ](Audio_Playback_A3_A4_Validation.md)、[A5–A6 原生引擎与预设](Audio_Playback_A5_A6_Validation.md)。

Windows x64 的可执行音频扩展由独立实验开关 `audio-extensions` 控制。参见[音频扩展打包和 ABI](Audio_Extension_Authoring.md)及[原生播放对照测试](Audio_Playback_A7_A8_Validation.md)。常规开发和发行构建无需开启。

安装、升级、进程隔离、长播和设备中断复测见 [A7–A8 Windows 发布验收](Audio_Playback_A7_A8_Release_Acceptance.md)。实机脚本仅用于独立的 Audio QA 身份。

### 音频验收待办

- 补齐 macOS 与 Android 真机回归，核对媒体键、后台恢复、打断、进度和统计。对比桌面 Web 与原生引擎的切换、定位误差、EQ 旁路、歌词与频谱同步、输出峰值和延迟。
- 在播放与暂停状态下分别验证整机睡眠、休眠唤醒和 USB、蓝牙设备断连重连。记录设备事件、恢复位置、静音及工作进程回收，现场步骤见 [Windows 验收记录](Audio_Playback_A7_A8_Release_Acceptance.md)。另在缺少运行时的联网环境复测 [WebView2 首装与修复](Windows_WebView2_Installer.md)，检查存量歌单及设置迁移。
- 开放第三方执行前完成隔离、身份与撤权评审。由独立作者验证预设、DSP 与播放引擎从制作到卸载的流程，交叉测试不同采样率、块长、效果链延迟补偿、故障旁路和内置引擎回退。A9 专业插件格式尚未立项。

## 自动化控制与 MCP

Windows x64 本机版本通过同一可执行文件的 `--nanomusic-mcp` 模式提供 stdio 服务，默认关闭。本机版本最多 31 个工具。MCP 不提供插件查询或管理，外观选择仅限当前可用项。连接方法、权限和回归命令见 [Windows MCP 使用指南](MCP_Windows.md) 和 [P5 验收记录](MCP_Windows_P5_Acceptance.md)。macOS 尚未接入。权限和工具定义见[自动化控制 API 与 MCP 架构设计](../architecture/ADR-0003-automation-api-and-mcp.md)。

### 本机接入待办

- Windows 补测全局媒体键、年度报告试听、上一首的 3 秒边界以及大曲库重扫与歌单并发编辑。验证后端切换后旧请求失效，用户手动操作、播放进度和统计保持一致。
- 对视频、外部特效资源失效和皮肤停用做实景回归，核对回执与画面。按设备建立 CPU、内存和延迟预算，补充可听输出检查。若签名或重新打包，须复验最终安装包。
- 本期仅支持 Windows 本机。macOS、远程接入和其他播放后端的 MCP 验收另行评估。插件管理已取消，不列为待办。

## Android 开发与设备验证

Android bootstrap、工具链审查、真机证据与复用命令见 [Android M0](android/M0.md)。
`bun run android:build` 构建 ARM64 Debug APK；`bun run android:device` 安装并采集真机日志与截图。

M1 媒体访问、M2 Media3 原生播放、M3 PCM 可视化桥接与资源导入的实现、真机证据和未验证项目见 [Android 移动端进展](android/MOBILE.md)。`bun run android:verify-pcm` 对已通过系统选择器导入的验证音频进行真实手机检查；环境与音频前提见该报告。真实蓝牙耳机、长期 ColorOS 后台和耗电验收仍待完成。

Android 自动全屏、精简播放页控件与歌词链接，以及全部 Scene/视频的横竖屏真机检查见 [沉浸布局与场景回归](android/IMMERSIVE_SCENES.md)。`bun run android:regress-visuals --kinds=scene,video --orientations=0,1 --output=tests/.android-layout-scenes/new-run` 可复用同一逐资源流程。

Earth、Three Body、UnclePanda 独立 3D 模型的共享管线审查、最小改造、真机像素证据与兼容边界见 [Android 独立模型](android/MODEL3D.md)。模型验收使用 `--models`；项目属性与长测命令见报告。

## 仓库说明

`doc/` 用于本地工作文档，默认不纳入版本控制。构建产物、缓存、数据库以及本地配置同样已在 `.gitignore` 中排除。
