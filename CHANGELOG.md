# Changelog

All notable changes to NanoMusic are recorded here.

## [0.3.1] - 2027-01-01

### Fixed
- 修复检查更新时可能遇到的 GitHub API 限流问题。优先读取发布清单，无法确认版本时给出明确提示。
- 修复中英文界面的上次检查时间和新版本号显示。
- 自动升级前校验安装包完整性。校验信息缺失时保留手动下载选项。
- 改善 Windows 安装程序的原地升级和重启流程。

## [0.3.0] - 2027-01-01

### Added
- 新增年度听歌报告、历史归档和音乐元数据补全。
- 新增浅色界面、内置 Daylight 主题和插件下载管理功能。

### Fixed
- 修复 Windows 上部分 Wallpaper Engine 场景的频谱错位、专辑封面缺失和环形文字方向错误。
- 修正粒子尺寸、透视投影和数量滑块，改善雨雪、云层及调色效果。
- 修复 Windows 上版本更新和校验命令未执行的问题。

## [0.2.0] - 2026-12-23

### Added
- 内置自适应歌词特效「光谱折页 (Prism Fold)」。
- 沙盒 Web 壁纸歌词/封面同步与鼠标交互恢复。
- 固定版本与发行管理体系（`scripts/release.mjs`、`scripts/install-macos-app.mjs`、`.github/workflows/release.yml`、`latest.json` 清单与 SHA-256 校验）。
- 应用内版本嗅探与在线更新引擎（支持启动静默检测、设置页手动检查、SHA-256 校验下载、macOS/Windows 原地升级重启及安装包升级）。

### Fixed
- macOS 2D Scene 启用渲染目标复用与按需裁剪，修复 Puppet alias 借用目标生命周期问题。
- 修复 Scene 媒体卡片遮罩、嵌入式视频播放稳定性、Rumble Clock 音频与 Blackhole SP 开场渲染。
- 修复 Windows 歌单列表与底部 Dock 重叠问题。
