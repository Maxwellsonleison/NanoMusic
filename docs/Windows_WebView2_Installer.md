# Windows 安装与首次启动的 WebView2 检查

适用范围为 NanoMusic 的 Windows x64 NSIS 当前用户安装包，包括使用本地协议的打包方式。正常版和音频实验版共用同一套检查。音频和扩展工作进程先分派，均不要求 WebView2。

## 故障与判据

[原始失败记录](audio-a7-a8-evidence/unmodified.json)中，沙盒的运行库文件是 `159.0.4402.78`，EdgeUpdate 仍指向已经不存在的 `159.0.4402.72.deleting`。安装成功后，主窗口报找不到运行库。只修改一个版本值无法恢复启动。

安装前用随包程序的 `--nanomusic-webview2-check` 入口执行检查。它在创建窗口、加载用户资料之前退出。正常启动也会重新判断，避免把某个临时版本固定在用户配置里。默认路径调用 Tauri 的 `webview_version()`，底层查询 WebView2 加载器的可用版本。参考 [Microsoft 运行库分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) 与 [WebView2 加载器接口](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl)。

| 探测退出码 | 含义 | 安装器处理 |
| --- | --- | --- |
| 0 | 加载器按现有配置报告可用版本 | 继续安装 |
| 10 | 已找到受信任的本机运行库，加载器复查版本相符 | 继续安装，启动时再次检查 |
| 20 | 加载器未发现可用版本，本机恢复也未成功 | 按下述规则调用微软引导程序并复查 |
| 21 | 已显式指定浏览器目录，加载器无法使用 | 保留原配置并阻止安装 |
| 其他异常或进程未启动 | 探测未成功完成 | 阻止安装 |

## 恢复与失败处理

1. [启动检查](../src-tauri/src/webview_runtime.rs)仅在默认查询失败且没有显式指定 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` 时查找本机文件。通过 Windows 系统目录 API 定位 Program Files (x86) 下的 `Microsoft\EdgeWebView\Application`，只认规范四段数字目录，按数值选最新版本。跳过 `.deleting`。最新目录损坏时不自动降级。
2. 检查目录和文件类型，拒绝重解析点。对 `msedgewebview2.exe` 和对应架构的 `EmbeddedBrowserWebView.dll` 使用 WinVerifyTrust 无界面、仅缓存的 Authenticode 校验。该检查使用 Windows 信任链，未固定发布者证书。仅在当前进程设置浏览器目录并复查版本。每次启动优先使用系统加载器，不改写 EdgeUpdate 登记或用户、机器环境变量。
3. [发行配置](../src-tauri/tauri.windows.release.conf.json)内嵌 Evergreen Bootstrapper。它仍需联网下载完整运行库。全新安装且登记为空时，Tauri 的 WebView2 阶段先尝试安装，失败可直接中止。非空失效登记以及 `/UPDATE` 升级由 [NSIS 预安装钩子](../src-tauri/installer/webview2.nsh)补查。在复制主程序前，若没有可用版本则调用微软引导程序，随后重新运行探测。引导程序退出码只用于诊断。参考 [Tauri 安装钩子](https://v2.tauri.app/reference/config/#installerhooks)。
4. 预安装钩子复查仍失败时返回 `4`。交互模式显示修复提示，静默模式无需用户点击。安装目录可能已创建。`/UPDATE` 就地升级在此阶段没有覆盖旧版程序。选择先卸载旧版的交互安装、其他安装技术的迁移不在该保证范围内。
5. 应用正常启动不会自动下载或安装依赖。遇到失败时检查是否存在无效的显式目录设置，或从 [微软 WebView2 下载页](https://developer.microsoft.com/microsoft-edge/webview2/) 获取 Evergreen 运行库。离线环境可预装与系统架构匹配的独立安装程序，随后再运行 NanoMusic 安装包。

## 验收范围

版本探测无法验证用户资料目录权限、图形驱动或页面是否可交互。回归必须单独启动已安装的程序，确认浏览器、渲染进程、主窗口导航与设置页，并检查升级前后的数据。命令与原始结果见 [发布验收](Audio_Playback_A7_A8_Release_Acceptance.md)。
