# NanoMusic 插件 SDK 示例

从仓库根目录运行以下命令。先用宿主规则检查源码，再输出可在插件管理导入的包。修改示例时请使用自己的包 ID。发布同一包的修改时提高版本号。[作者契约、类型和权限说明](../../docs/Plugin_API2_Development_Contract.md)

使用独立 SDK 时，可从解压目录运行 `plugin_sdk plugin-check` 和 `plugin_sdk plugin-pack`。预打包示例位于 `packages`。 [作者上手指南](../../docs/Plugin_SDK_Quickstart.md)

```sh
npm run plugin:check -- examples/plugins/harbor
npm run plugin:pack -- examples/plugins/harbor Harbor.nmplugin
```

## 港湾主题

在 NanoMusic 的「插件管理」导入 `Harbor.nmplugin`，确认安装并启用，然后到「界面主题」选择「港湾」。在插件管理停用主题会回到默认外观。停用后可卸载。

此阶段的静态主题仅接受 `ui.theme` 贡献。清单示例展示颜色、圆角和本地化名称，主题还可声明包内 `background` 图片与宿主枚举 `font`、`textSize`、`spacing`。主题底色为深色，以保留宿主文字的可读性。

## LRCLIB 歌词来源

`lrclib` 是使用公开 HTTPS GET 的歌词来源示例。打包后在插件管理安装，核对并批准 `lrclib.net`，再启用。播放一首音乐库曲目，打开「匹配歌词」，选择 LRCLIB，搜索、预览并点击「应用到当前歌曲」。应用结果保存在音乐库，停用或卸载来源后仍可播放。

```sh
npm run plugin:pack -- examples/plugins/lrclib LRCLIB.nmplugin
npm run plugin:check -- LRCLIB.nmplugin --ready
```

`source.js` 返回处理器对象。启用时宿主调用 `activate`，它返回 `true` 表示就绪。搜索接收歌曲名、艺术家和专辑，返回候选摘要和可序列化的 `sourceData`。取回时宿主只传所选候选的定位信息与数据版本，脚本返回 `{ format: "lrc", content }`。宿主会按需重建工作进程，两个处理器不能依赖共享内存。获得域名授权后，业务处理器可调用 `context.network.get(url)` 获取文本正文。

示例使用 [LRCLIB 公开 API](https://lrclib.net/docs)。

## 音频下载示例

`audio-demo` 使用 [MDN 音频示例](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/audio#try_it) 的公开 MP3。此包适用于当前开发版。安装并批准域名后，打开「下载 → 插件音频下载」，选择 MDN 音频示例，输入 `t-rex-roar`。选中候选，审核目标目录和音质，再确认开始。下载完成后可选择加入音乐库。

```sh
npm run plugin:pack -- examples/plugins/audio-demo AudioDemo.nmplugin
```

包内只有来源脚本和元数据。宿主负责传输、保存与入库。

## 哔哩哔哩音频来源

在支持 Host API 2.1 的桌面验收构建安装扩展包并启用，审核 API 域名 `api.bilibili.com`、短链入口 `b23.tv`、跳转目标 `www.bilibili.com` 和媒体域 `bilivideo.com`。在「下载 → 插件音频下载」选择「哔哩哔哩音频」，输入 BV 号、AV 号、Bilibili 视频链接或有效的 b23.tv 视频分享链接。带 `p` 参数的链接解析指定分 P，其他链接可分页浏览。音质来自接口返回的公开 AAC 音轨，以 M4A 保存。

```sh
npm run plugin:pack -- examples/plugins/bilibili-audio BilibiliAudio.nmplugin
```

当前示例覆盖无需登录的公开音频。它只保存 BV 号和分 P 的 CID，准备传输时重新取临时地址。固定来源站点 `https://www.bilibili.com/` 由宿主按 CDN 授权附加。
