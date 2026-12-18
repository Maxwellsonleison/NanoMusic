# NanoMusic

NanoMusic 是一个基于 **Tauri 2 + React + TypeScript + Three.js** 的跨平台本地音乐播放器原型，支持 Windows、macOS，并提供正在真机验证的 Android 移植版本。

项目重点是沉浸式音乐播放：本地歌曲库、同目录歌词自动匹配、专辑封面提取、播放队列与歌单，以及可随音频节拍变化的歌词视觉效果。

## 主要功能

- 本地音乐库：可添加多个歌曲目录并扫描更新。
- 歌曲元数据：读取歌曲标题、艺术家、专辑、时长及内嵌专辑封面；无封面时保留首字母占位。
- 歌词：优先匹配同目录同名 LRC，并处理常见文本编码。
- 播放体验：播放、暂停、上一首、下一首、进度拖动、音量、循环与播放队列。
- 主页与列表：收藏、每日十首、最近常听、自定义歌单和歌曲搜索。
- 视觉主题：空间歌词、海浪网格、波形、粒子、环形频谱、矩阵地球、下雨窗户及外部视觉资源入口。
- 第三方资源：支持手动选择兼容的第三方视觉资源目录；首次使用会显示免责声明。

## 技术栈

- 前端：React、TypeScript、Vite
- 桌面壳：Tauri 2
- 视觉渲染：Canvas、Web Audio API、Three.js
- 原生能力：Rust / Tauri Commands

## 开发环境

建议安装：

- Bun
- Rust stable（包含 Cargo）
- Tauri 2 对应的 Windows 构建依赖

安装依赖并启动开发模式：

```bash
bun install --frozen-lockfile
bun run tauri dev
```

仅启动前端开发服务器：

```bash
bun run dev
```

构建前端：

```bash
bun run build
```

### macOS 开发与构建

安装 Xcode Command Line Tools（`xcode-select --install`）、Rust stable、Node.js 24 和 Bun。安装完整 Xcode 时，确认开发者工具路径指向已安装的 Xcode。

```bash
bun install --frozen-lockfile
npm run tauri -- dev
npm run build:mac
open src-tauri/target/release/bundle/macos/NanoMusic.app
```

Tauri 自动合并 `src-tauri/tauri.macos.conf.json`，提供原生窗口按钮、系统菜单、Command 快捷键和 `.app` 打包。关闭窗口会保留播放，点击 Dock 图标可以恢复窗口；使用 `Cmd+Q` 退出应用。`Cmd+O` 选择音频，`Cmd+Shift+O` 添加音乐目录，`Cmd+,` 打开设置，`Cmd+F` 搜索音乐，`Cmd+Shift+P` 播放或暂停。

首页侧边栏提供「界面主题」和「插件管理」独立入口。播放特效在设置与播放器特效选择器中选择，`T` 可打开或关闭播放器特效选择器。Scene 项目属性及渲染参数调节仅在调试构建中开放。后续插件的能力范围、固定入口、权限及启停卸载闭环以 [有界插件平台架构决策](architecture/ADR-0002-bounded-plugin-platform.md) 为准。

正式版仅接受 `.nmplugin` 新导入。Schema 3、Host API 2.0/2.1 支持界面主题、歌词来源和音频下载来源。格式 1、2 旧播放包仅供归档查看和卸载。升级时会备份配置和原选择，播放回到宿主默认组件。卸载会删除该包的本机备份，详见[归档与恢复](docs/Plugin_Playback_Adapter_Exit.md#第八步实施记录)。macOS 和 Windows 普通 release 构建可新装纯主题和纯歌词来源，默认保留原下载器。Cargo 特性 `plugin-updates` 单独开启 API 2 插件升级，`plugin-audio` 开启音频来源并切换下载入口。调试构建与 `plugin-release-candidate` 同时开启两项。含音频的混合包需要音频支持才能导入或升级。

普通开发服务器和调试应用也按只读归档处理旧播放包。播放器和界面主题使用[宿主播放验收](docs/Plugin_Playback_Adapter_Exit.md#第十步实施记录)，外部背景与歌词交接见[第十一步](docs/Plugin_Playback_Adapter_Exit.md#第十一步实施记录)。格式 2 预览和共存测试使用[专用验收入口](docs/Plugin_Playback_Adapter_Exit.md#第九步实施记录)。新插件的检查与打包使用 `npm run plugin:check`、`npm run plugin:pack` 或独立 `plugin_sdk`。

[作者契约](docs/Plugin_API2_Development_Contract.md) · [示例与打包命令](examples/plugins/README.md) · [验收与实施计划](docs/Plugin_Implementation_Plan.md) · [插件系统收敛评审](docs/Plugin_Convergence_Review.md) · [上线前复审与实施记录](docs/Plugin_Prelaunch_Review.md) · [旧播放适配器退出方案](docs/Plugin_Playback_Adapter_Exit.md)

mac 调试构建的「Scene 高清渲染」提供默认、2×、3×、4×。默认沿用显示器与节能策略，其余档位将 **Scene 实际显示区域的逻辑宽、高** 分别乘以所选倍数，不额外乘 Retina 像素比。例如 1600×900 区域的 3× 目标为 4800×2700，共 9 倍逻辑像素。实际输出受 GPU 尺寸及当前档位的像素、缓冲预算限制，过载时沿用降帧机制；其他平台和非 Scene 效果不使用该档位。调试构建读取旧版高清开关时，开启状态迁移到 2×。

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

macOS 适配验证记录和后续设计方案见 [Mac 适配与设计优化方案](docs/macOS_Adaptation_and_Design.md)。Windows 继续使用原来的公共配置和平台专属实现。

## 本地媒体约定

- 将音频文件放入已添加的音乐库目录。
- 歌词文件建议与音频位于同一目录，并使用同名文件，例如 `song.flac` 对应 `song.lrc`。
- 封面优先来自音频内嵌元数据；播放器不会将不属于歌曲的封面强行关联到该歌曲。

## 仓库说明

`doc/` 用于本地工作文档，默认不纳入版本控制。构建产物、缓存、数据库以及本地配置同样已在 `.gitignore` 中排除。

## 当前状态

这是持续开发中的原型项目。播放器视觉效果与本地媒体扫描功能会继续迭代，发布版本前仍需要完成跨平台测试、媒体兼容性验证和打包配置。

## Android M0

Android bootstrap、工具链审查、真机证据与复用命令见 [Android M0](docs/android/M0.md)。
`bun run android:build` 构建 ARM64 Debug APK；`bun run android:device` 安装并采集真机日志与截图。

M1 媒体访问、M2 Media3 原生播放、M3 PCM 可视化桥接与资源导入的实现、真机证据和未验证项目见 [Android 移动端进展](docs/android/MOBILE.md)。`bun run android:verify-pcm` 对已通过系统选择器导入的验证音频进行真实手机检查；环境与音频前提见该报告。真实蓝牙耳机、长期 ColorOS 后台和耗电验收仍待完成。

Android 自动全屏、精简播放页控件与歌词链接，以及全部 Scene/视频的横竖屏真机检查见 [沉浸布局与场景回归](docs/android/IMMERSIVE_SCENES.md)。`bun run android:regress-visuals --kinds=scene,video --orientations=0,1 --output=tests/.android-layout-scenes/new-run` 可复用同一逐资源流程。

Earth、Three Body、UnclePanda 独立 3D 模型的共享管线审查、最小改造、真机像素证据与兼容边界见 [Android 独立模型](docs/android/MODEL3D.md)。模型验收使用 `--models`；项目属性与长测命令见报告。
