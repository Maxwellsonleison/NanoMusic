# Changelog

All notable changes to NanoMusic are recorded here.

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
