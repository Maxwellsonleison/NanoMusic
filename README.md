# NanoMusic

NanoMusic 是一个基于 **Tauri 2 + React + TypeScript + Three.js** 的跨平台本地音乐播放器原型，支持 Windows 桌面端与 macOS 桌面端，并为后续 Android 端适配保留架构空间。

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

首页侧边栏的「主题与插件」统一管理播放背景、Scene 项目属性和本地插件；选择与参数自动保存，返回播放器后继续生效。主题与插件配置入口放在首页；播放页底部保留原有特效选择器，`T` 可打开或关闭特效选择器。

mac 设置中的「Scene 高清渲染」提供默认、2×、3×、4×。默认沿用显示器与节能策略，其余档位将 **Scene 实际显示区域的逻辑宽、高** 分别乘以所选倍数，不额外乘 Retina 像素比。例如 1600×900 区域的 3× 目标为 4800×2700，共 9 倍逻辑像素。实际输出受 GPU 尺寸及当前档位的像素、缓冲预算限制，过载时沿用降帧机制；其他平台和非 Scene 效果不使用该档位。旧版高清开关开启时自动迁移到 2×。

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

分支、构建、插件 P4 与 Scene 验收的当前范围见[集成与验收索引](docs/Current_Status.md)。历史实验保留各自的源码及平台边界。


这是持续开发中的原型项目。播放器视觉效果与本地媒体扫描功能会继续迭代，发布版本前仍需要完成跨平台测试、媒体兼容性验证和打包配置。
