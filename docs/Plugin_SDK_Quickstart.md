# NanoMusic 插件 SDK 上手指南

使用与你的操作系统和 CPU 架构对应的 SDK 压缩包。解压后进入 `NanoMusic-Plugin-SDK`，工具可直接运行。文档、示例和生成类型可在解压目录内查看。

如果下载同时提供 `.zip.sha256`，先将它与压缩包放在同一目录并核对摘要。在 macOS 上运行 `shasum -a 256 -c NanoMusic-Plugin-SDK.zip.sha256`。在 Windows PowerShell 中运行 `Get-FileHash .\NanoMusic-Plugin-SDK.zip -Algorithm SHA256`，核对输出与摘要文件的首列。命令中的文件名使用实际下载名称。

## 先安装一个样例

在 NanoMusic 中打开「插件管理」，导入 `packages/harbor.nmplugin`，确认安装并启用。随后在「界面主题」选择「港湾」。停用主题时，界面会回退到默认外观。

歌词样例使用 `packages/lrclib.nmplugin`。在「插件管理」确认本地导入后，审核 `lrclib.net` 的联网范围并勾选授权，再点击「启用」。播放音乐库中一首尚无歌词的本地测试曲目，点击迷你播放器打开完整播放器，再打开「匹配歌词」。先选择 LRCLIB，然后编辑艺术家和歌曲名。依次搜索、预览并应用，应用操作会把插件歌词保存到当前音乐库曲目。音频样例需要开启插件下载的桌面构建。

## 修改并打包一个来源

将 `examples/plugins/lrclib` 复制为解压目录下的 `my-lyrics`。编辑 `my-lyrics/manifest.json`，把包 ID 改为自己使用的反向域名，把 `name` 和 `description` 改为自己的本地化文本。版本号遵循 SemVer。更新已经发布的同 ID 包时提高版本号。公开接口、域名权限和配置字段在契约中列出。 [API 2.x 开发契约](Plugin_API2_Development_Contract.md)

在 `my-lyrics/source.js` 的 `lyrics.search` 中，把 `const maxResults = 20` 改为 `const maxResults = 5`。用改过的来源搜索时，候选列表至多显示五项。预览其中一项时，宿主仍通过原有 `lyrics.fetch` 处理器读取歌词。

从解压后的 SDK 根目录运行。

```sh
./plugin_sdk plugin-check ./my-lyrics --ready
./plugin_sdk plugin-pack ./my-lyrics ./MyLyrics.nmplugin
./plugin_sdk plugin-check ./MyLyrics.nmplugin --ready
```

Windows PowerShell 使用 `plugin_sdk.exe`。

```powershell
.\plugin_sdk.exe plugin-check .\my-lyrics --ready
.\plugin_sdk.exe plugin-pack .\my-lyrics .\MyLyrics.nmplugin
.\plugin_sdk.exe plugin-check .\MyLyrics.nmplugin --ready
```

打包输出须位于源码包目录之外，并使用新文件名。校验成功时，工具输出 JSON 和内容摘要。`--ready` 用隔离进程检查脚本、必需处理器和启用握手。默认使用清单中的配置默认值，可通过 `--settings settings.json` 提供完整配置对象。业务查询和返回值在 NanoMusic 中验证。

导入 `MyLyrics.nmplugin`，确认界面显示新名称，审核权限后启用。按上面的歌词流程验证搜索、预览和应用。在「插件管理」停用该包，展开「扩展包详情」，点击「卸载扩展」。重新打开播放器，可检查已应用的歌词是否仍保留。

## 发布升级前

保持包 ID 不变，提高版本号，分别运行新版握手检查和新旧包对比。以支持 macOS 或 Windows 的 SDK 为例，Windows 可将命令中的 `./plugin_sdk` 换为 `.\plugin_sdk.exe`。

```sh
./plugin_sdk plugin-check ./MyLyrics-v3.nmplugin --ready
./plugin_sdk plugin-check ./MyLyrics-v3.nmplugin --from ./MyLyrics-v1.nmplugin --settings ./v1-settings.json
```

`v1-settings.json` 应包含旧版的完整设置。去掉 `--settings` 参数及文件名可测试旧版默认值。对每个支持直升的旧版各运行一次。若报告 `settings.migrations` 错误，请补齐该旧版到新版的字段迁移。若 `upgrade.conflicts` 非空，请在播放器的升级预览中验证用户可以逐项选取新值。离线检查不会启动来源或修改本地插件仓库。

## 独立作者试用

只需解压后的 SDK、一份支持 API 2.x 的 NanoMusic 候选构建和一首允许写入歌词的本地测试曲目。若测试曲目没有对应的公开歌词，可在匹配窗口填入艺术家 `Jonathan Coulton`、歌名 `Still Alive`，专辑留空。搜索服务的结果可能变化。

如果批准 `lrclib.net` 后仍提示来源暂不可用，请检查当前网络的 DNS 是否只返回基准测试保留地址。宿主会拒绝连接并保留授权。恢复公网解析后可直接重试。若插件此前已经被隔离，需先在插件管理中检查原因并手动处理。也可以用离线来源验证安装流程。离线改包使用另一个 ID，清空 `networkDomains` 并移除 `permissions.required` 中的 `network.request`。按照公开契约，让 `lyrics.search` 返回测试曲目的候选，`lyrics.fetch` 返回候选对应的自制 LRC，再依次预检、打包和导入。[处理器契约](Plugin_API2_Development_Contract.md#3-调用约定)

请记录 NanoMusic 的构建版本和平台、修改后的包 ID、两次预检及打包的内容摘要，以及是否通过插件管理完成导入、授权、搜索、预览、应用和卸载。可附不含个人曲库路径的界面截图。若某一步需要仓库源码、未公开的指令或额外说明，请保留对应步骤与提示。也请记录卸载后本次应用的歌词是否仍可在播放器中查看。

## 接口资料

需要解析 HTTP 跳转的来源须在清单中声明 `hostApi.minMinor: 1`，并列出获准请求的起始和目标域名。API 2.0 的联网对象提供 `get`。

- [四个样例](../examples/plugins/README.md)
- [清单 JSON Schema](../src/extensions/contracts/schemas/plugin3.schema.json)
- [来源 DTO JSON Schema](../src/extensions/contracts/schemas/pluginApi2.schema.json)
- [TypeScript 类型和处理器签名](../src/extensions/contracts/plugin.ts)
- [运行限制](../src/extensions/contracts/plugin-api2-limits.json)
