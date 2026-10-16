# 声明式主题最小样例

这三个目录是 P2 的开发输入，不会自动注册到产品，也不提供安装入口。

| 目录 | 展示内容 |
| --- | --- |
| `skin-minimal` | 语义皮肤变量、颜色参数、对比度保护 |
| `video-spectrum` | 静音视频、频谱、独立 bottom-v1 歌词、海报回退 |
| `integrated-lyrics` | 静态图片、waveform、centered-v1 集成歌词、数值绑定 |

先执行 `npm run theme:tool:build`，再执行 `npm run theme:check -- examples/themes/video-spectrum` 或 `npm run theme:preview -- examples/themes/video-spectrum`。可加 `--deny=media.current,audio.analysis,lyrics.current` 查看拒绝可选权限的效果。修改包后重启工具。

JSON、海报和短视频均为本项目自有示例，按各目录 LICENSE.txt 的 CC0-1.0 声明提供，没有外部视觉素材或歌曲。海报可用 `python3 scripts/extensions/generate-example-posters.py` 重建；示例视频可在 macOS 用 `swift scripts/extensions/generate-example-video.swift examples/themes/video-spectrum/assets/loop.mp4` 重建。生成脚本放在包目录之外。

复制单个目录开发新主题，修改 manifest ID、贡献内容与许可证。打 ZIP 时仅包含该目录内文件，manifest 必须位于根部，扩展名为 `.nmtheme`。完整规范与限制见 [P2 开发说明](../../docs/Plugin_P2_Theme_Development.md)。
