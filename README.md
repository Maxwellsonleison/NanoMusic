<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="88" alt="NanoMusic 图标">

# NanoMusic

**让歌词和画面跟着音乐走**

Windows 与 macOS 本地音乐播放器

[下载安装](#下载安装) · [快速上手](#快速上手) · [播放特效](#播放特效) · [常见问题](#常见问题)

</div>

![NanoMusic 播放页，光谱折页特效将同步歌词排在山水之间](docs/images/readme/prism.jpg)

## 下载安装

在 [GitHub Releases](https://github.com/Maxwellsonleison/NanoMusic/releases/latest) 获取最新版，或直接下载下表中的 [v0.3.1](https://github.com/Maxwellsonleison/NanoMusic/releases/tag/v0.3.1) 安装包。

| 设备 | 安装包 |
| --- | --- |
| Windows x64 | [下载 EXE](https://github.com/Maxwellsonleison/NanoMusic/releases/download/v0.3.1/NanoMusic_0.3.1_x64-setup.exe) |
| Mac · Apple 芯片 | [下载 ARM64 DMG](https://github.com/Maxwellsonleison/NanoMusic/releases/download/v0.3.1/NanoMusic_0.3.1_aarch64.dmg) |
| Mac · Intel | [下载 x64 DMG](https://github.com/Maxwellsonleison/NanoMusic/releases/download/v0.3.1/NanoMusic_0.3.1_x64.dmg) |

Windows 用户运行安装程序即可。Mac 用户可在「关于本机」确认芯片类型，打开对应的 DMG 后将 NanoMusic 拖入「应用程序」。

- **更新桌面版** · 在「设置 → 关于 NanoMusic」中点击「检查更新」，或查看[更新日志](CHANGELOG.md)。
- **Android** · 移动版仍在开发中，见[移动端进展](docs/android/MOBILE.md)。

## 快速上手

1. **导入音乐。** 在主页点击「导入音乐」，选择存放歌曲的文件夹。多个文件夹可以一起管理，之后在「设置 → 歌曲库文件夹」点击「扫描更新」即可同步变化。
2. **配上歌词。** 把同名 LRC 放在歌曲旁边，例如 `夜航.flac` 和 `夜航.lrc`。播放时歌词会跟随进度显示。
3. **选一种画面。** 在播放页按 <kbd>T</kbd> 打开特效选择器。想让每首歌都有变化，可以在「设置 → 播放特效」中选择「自动」。

## 你的音乐库

![NanoMusic 主页，展示继续播放、每日十首、艺术家推荐和自建歌单](docs/images/readme/home.jpg)

- **接着听。** 主页会记住上次播放的歌曲，「历史播放」可以找回最近七天听过的歌。
- **挑选今天的歌。** 从「每日十首」开始听，按艺术家浏览曲库，或创建一张带有自选封面的歌单。
- **整理缺失的资料。** 在「歌曲列表」点击「补全信息」，从本地文件读取标签与封面。需要联网匹配时，可以先搜索歌曲，只对搜索结果进行补全。
- **回顾这一年。** 在「统计」查看每周、每月的收听情况。每年 12 月 15 日起，打开年度听歌报告，边听边回顾年度歌曲、歌手与专辑。往年报告全年可查看。

## 播放特效

同一句歌词，可以落在起伏的光点之间，也可以浮现在雨水滑过的窗上。

| 海浪网格 | 下雨窗户 |
| :---: | :---: |
| ![海浪网格中的同步歌词](docs/images/readme/ocean.jpg) | ![雨滴玻璃背景上的同步歌词](docs/images/readme/rain.jpg) |

还有光谱折页、空间歌词、粒子、波形、环形频谱、霓虹隧道和矩阵地球。截图使用示例曲目、歌词与封面。

**已有 Wallpaper Engine 壁纸？** 在「设置 → 播放视觉 → 添加资源目录」选择本地项目目录或其上级目录，扫描后即可在特效选择器中切换。支持 Video、Web 和部分 Scene 项目。复杂材质、粒子与音频响应可能与原版不同，部分场景会显示预览图。

## 常见问题

### 没有网络也能听吗？

本地音乐、同名歌词和内置播放特效都可以离线使用。在线匹配歌词与封面、获取歌手头像、下载插件和检查更新需要联网。

### 如何换界面或添加歌词来源？

从侧栏的「界面主题」切换外观，在「插件管理」中导入兼容的 `.nmplugin` 插件。只安装来源可信的插件和网页壁纸，启用前请检查它们的权限和联网行为。

### 移除音乐文件夹会清空听歌记录吗？

不会。曲库索引、播放历史和年度报告保存在本机。移除文件夹后，历史记录和年度归档仍可能保留曲名及原文件路径。共享电脑或提交截图前，请留意这些信息。

## 反馈与参与

遇到问题或有新想法，欢迎到 [GitHub Issues](https://github.com/Maxwellsonleison/NanoMusic/issues) 反馈。请附上系统、NanoMusic 版本和复现步骤。提交前请隐去用户名、本地路径、密钥等私人信息。

[从源码运行](docs/DEVELOPMENT.md) · [插件开发指南](docs/Plugin_SDK_Quickstart.md) · [插件示例](examples/plugins/README.md) · [版本发布指南](docs/RELEASE.md)

<div align="center">

**NanoMusic** · 由 **Fourth Studio** 设计与开发

</div>
