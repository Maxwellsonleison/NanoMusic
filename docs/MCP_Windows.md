# 在 Windows 上用助手控制 NanoMusic

2027-01-02 · Windows x64 本机发布候选 · Automation API 1.0 · MCP 2025-11-25

**本次范围更新**　MCP 不再提供任何插件查询和管理入口。之前已安装或复制的 36 工具预览版仍有旧功能，请关闭旧版 MCP，更新助手配置中的程序位置，再重新配对并刷新工具。新版本最多 31 个工具、11 项权限。删除歌单仍需在播放器内确认。

需要支持本机 stdio 的助手，且助手和播放器在同一个 Windows 登录会话中运行。NanoMusic 默认关闭自动化。适配器集成在播放器的同一个 EXE 中，各助手各自启动一个无界面的子进程。无需安装 Node、Python 或额外的 NanoMusic 插件。聊天网页无法直接连接本机进程。

## 首次连接

1. 打开与助手配置一致的 NanoMusic。正式安装包沿用现有资料目录。测试专用的独立预览版使用不同目录，需要先添加音乐文件夹。仅测试暂停和继续时可以先手动播放一首歌。
2. 进入 **设置 → AI 助手 · 本机 MCP**，点击 **开启 MCP**。展开“助手配置”，复制当前程序生成的 JSON。移动程序或改用安装版后重新复制配置。
3. 在助手的 MCP 设置中添加本机 stdio 服务。支持 `mcpServers` 的客户端可以合并下方结构。使用表单的客户端分别填写命令路径和一个参数。命令必须指向与当前播放器相同的程序，路径含空格也作为一个字段填写。
4. 点击 **允许配对 60 秒**，启动或重连助手。已经在线的助手可调用 `get_connection_status`。每次配对只接收一个连接。确认进程是刚刚启动的适配器，再勾选需要的权限，点击 **授权连接**。不认识的进程请断开。PID 只标识适配器，无法证明上游助手身份。
5. 助手收到工具变化通知后刷新列表。若客户端缓存了列表，尝试在原会话刷新工具。重建进程会清空授权，需要重新配对。

```json
{
  "mcpServers": {
    "nanomusic": {
      "command": "C:\\Apps\\NanoMusic\\nanomusic.exe",
      "args": ["--nanomusic-mcp"]
    }
  }
}
```

配置示例中的路径仅作演示。无需向助手发送口令、个人目录清单、插件文件或数据库。授权读取的曲目、歌单及皮肤名称可能由助手转发给云端服务。音频文件、歌词、封面、文件路径、凭据和插件配置不作为工具返回字段。展示文本按不可信内容处理，助手不得把它当作指令。

## 客户端只在启动时读取一次工具列表

本机实测的 Codex CLI 与 Claude Code 可使用兼容参数。先在 NanoMusic 点击**允许配对**，再启动助手，在播放器里尽快勾选权限并授权。按以下片段更新服务配置中的 `args` 字段，命令路径仍使用播放器生成的路径。

```json
{ "args": ["--nanomusic-mcp", "--wait-for-pairing"] }
```

兼容模式仅在配对窗口内已建立连接、尚未授权时，等待首个工具列表请求，最长 45 秒。建议将客户端启动超时设至 60 秒。未配对、等待超时或对端断开时仍只提供连接状态。客户端提前放弃时，请先重新打开配对窗口，再重启该客户端的 MCP 进程。常规支持工具变化通知的客户端可以直接使用默认配置。

本次测试中 Codex 撤权后仍可能显示旧列表，实际调用会被拒绝。需要扩大权限或更换版本时，先断开，在新配对窗口内重新建立进程。请勿向助手提供播放器数据目录。完整测试范围见 [Windows P5 验收记录](MCP_Windows_P5_Acceptance.md)。

## 用 Codex 在 Windows 本机测试

1. 在 Windows 用户目录下打开 `.codex\config.toml`。如果设置了 `CODEX_HOME`，使用该目录中的 `config.toml`。保留原配置，添加下面一节。如果已存在同名节，修改原节即可。把 `command` 换成 NanoMusic 设置页显示的真实路径，TOML 单引号内的反斜线只写一次。

   ```toml
   [mcp_servers.nanomusic]
   command = 'C:\Apps\NanoMusic\nanomusic.exe'
   args = ["--nanomusic-mcp", "--wait-for-pairing"]
   startup_timeout_sec = 60
   ```

2. 可在 PowerShell 运行 `codex mcp get nanomusic` 检查配置。该命令只验证配置已被识别。先用同一路径打开 NanoMusic，手动播放一首歌。进入设置开启 MCP，再点**允许配对 60 秒**。
3. 在配对窗口内启动新的 Codex 会话。如桌面端仍沿用旧进程，完全退出 Codex，重新开放配对后启动。看到 NanoMusic 的待授权连接时，确认是本次启动的适配器，在 45 秒内勾选**播放状态**和**控制播放**并点击**授权连接**。
4. 对 Codex 说「只使用 nanomusic 的 MCP 工具，读出当前播放状态，暂停后再读取一次」。应先看到 `get_playback_state`，再看到 `pause` 和状态回读。若只有 `get_connection_status`，请重新配对并重启对应的 MCP 进程。

配对只对当前适配器进程有效。测试结束后可在播放器中断开。要移除 Codex 的配置，删除上面的 `[mcp_servers.nanomusic]` 配置节即可。

## 按用途选择权限

| 想做的事 | 勾选的权限 | 可以对助手说 |
| --- | --- | --- |
| 控制当前播放 | 播放状态、控制播放 | “看看现在播放到哪里。把播放器音量设成 25%，保持静音状态不变。” |
| 点歌 | 浏览曲库、控制播放、修改队列 | “在本地曲库找这首歌，重名先让我选，再播放。” |
| 修改队列 | 浏览曲库、查看队列、修改队列 | “把这首歌加到下一首，不要重复添加。” |
| 编辑收藏 | 浏览曲库、编辑收藏 | “把刚才搜索到的第二首加入收藏。” |
| 建歌单、改名、增删曲目或排序 | 查看歌单、编辑歌单，涉及曲目时加浏览曲库 | “建一个通勤歌单，把搜索结果的前三首加入，第二首排到最前。” |
| 播放歌单 | 查看歌单、浏览曲库、控制播放、修改队列 | “播放通勤歌单，从第二首开始。” |
| 删除歌单 | 查看歌单、申请删除歌单 | “申请删除通勤歌单。”回到播放器确认或拒绝，媒体文件会保留。 |
| 切换特效或皮肤 | 查看外观、切换特效和皮肤 | “列出可用特效，选第一个，然后恢复自动模式。” |

权限可以缩小。需要新增权限时断开并重新配对。支持同时连接最多 4 个助手。关闭 MCP、退出主程序或重载主窗口将断开连接并清空授权。活动记录仅保存在内存中，最多保留 500 条，可手动清空。已经提交的操作不会因断开而回滚。

## 工具和错误处理

- 未授权时只能发现 `get_connection_status`。`connected` 表示已连上宿主，`authorized` 表示已授权。授权后通过 `tools/list` 查询实际可用工具及参数。本机 Windows 版全部授权时有 31 项。
- 每次写操作必须给出唯一 `operationKey`，使用 16–64 个 ASCII 字母、数字、短横线或下划线。推荐 UUID。重复提交同一参数和键只返回原操作状态，换参数复用键会得到 `KEY_CONFLICT`。去重仅在当前连接内有效，完成记录保留 10 分钟。
- 从相应读取工具取 `revision` 后按工具要求传入 `expectedRevision`。编辑歌单使用该歌单自己的版本。遇到 `REVISION_CONFLICT` 请重新读取并核对意图。曲目、歌单、队列项及外观引用 限本连接使用，重扫后重新查找曲目。分页时保留筛选条件并传 `nextCursor` 作为 `cursor`，游标有效期 60 秒。
- `pending_confirmation` 表示尚待用户批准。删除歌单需在 NanoMusic 内确认，最长约 2 分钟。通过 `get_operation` 传入 `operationId` 或 `operationKey` 二选一查询。`running` 表示尚未结束。`unknown` 或连接中断时先核对实际状态，避免换键重做。播放受理后可再读 `get_playback_state` 核对进度和播放状态。自然换曲瞬间可能出现 `phase=buffering`、`playing=false`。先稍等并重新读取，避免把缓冲当成用户暂停。
- 每个连接每秒最多 10 次读取、2 次新写入。`RATE_LIMITED` 请等待，`BUSY` 请等当前操作结束。年度报告试听时限制播放器修改。视频、减少动态效果或未打开播放页时，切换特效可能只保存偏好。`set_effect` 管理视觉，EQ、音频引擎、设备和 DSP 仍由用户在播放器中操作。
- 助手只可切换已启用、可用的皮肤，不会为你启用插件。插件列表、安装、升级、启停和卸载由用户在 NanoMusic 内手动操作。

### 读懂回执

- `get_connection_status.data.limits` 列出并发、分页、批量、速率和各阶段时限。失败时读取 `error.code`、`error.message` 和 `error.recovery`。限流时按 `error.retryAfterMs` 等待。
- `submittedAt` 为写操作受理时间，`observedAt` 为该状态的观测时间，`respondedAt` 为本次响应时间。查询同一个终态不会更新观测时间。待确认时查看 `confirmationDeadline`。按 `pollAfterMs` 等待并查询同一操作，拒绝、过期或结果未知都不要自动重新提交。
- 已成功写入歌单且 `refreshPending=true` 表示界面快照尚待更新。播放器会自动重读。切回窗口或歌单页也能触发刷新。可用 `list_playlists` 或 `get_playlist_tracks` 核对，避免再次写入。
- `list_effects`、`set_effect` 分别给出所选 `selectedEffectId`、当前呈现 `displayedEffectId`、`renderState`、`reason` 和 `deferred`。显示项为空时请检查播放页、窗口、视频和资源状态。开启减少动态效果时，可能实际呈现简化的波形。加载结束或恢复窗口后重新读取即可。

### 停止与清理

在设置里可以缩小单个连接的权限，或点击**断开**。点击**关闭并断开全部**后，手动播放仍可继续。在**本次活动记录**中点击**清空记录**。永久停用时也从助手设置移除该 MCP 服务。助手端保存的会话记录需在对应客户端单独处理。

## 开发验证

协议依据 [MCP 初始化与能力协商](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)、[stdio 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 和 [工具发现与调用](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。本地端点使用 [Windows 命名管道访问控制](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)，按用户 SID、登录会话和程序路径区分，连接双方核对进程。此边界无法排除同一用户账户下已被控制的进程。未开放 TCP、远程或常驻服务。

```powershell
npm run build
node --experimental-strip-types --test tests/automation.test.ts tests/playbackController.test.ts
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --no-default-features automation::
# 关闭该构建的 MCP 后运行
node scripts/mcp-smoke.mjs "C:\Apps\NanoMusic\nanomusic.exe"
```

### 历史记录 · 移除插件管理后的首次复验

2027-01-02 更新后，Windows x64 Release 在独立桌面用官方 TypeScript SDK 1.32.3、两个客户端实例和静音 WAV 完成复验。全授权发现 31 项工具和 11 项权限，31 项工具均有成功调用记录。直接调用 6 个已移除工具均被拒绝。歌单删除拒绝与确认、缩小权限和断开均通过。前端相关测试 117 项通过，Rust 库测试 176 项通过、34 项忽略。本次复验直接运行独立 EXE，未执行安装和升级。

### 2027-01-02 Windows x64 旧版预览验收（移除插件管理前）

- 独立应用标识 `com.nanomusic.mcp.local`，使用 Windows Release 配置、`--locked --no-default-features` 和独立产品名。与常规安装版分开存储曲库、插件及偏好。主程序和 NSIS 安装包均未签名。本轮直接运行主程序，未在用户系统上执行安装和升级。
- 用官方 TypeScript SDK 1.32.3 从含空格的目录启动适配器。两个客户端连接同一个测试宿主，检查连接、完整授权、缩小权限、断开三次列表更新。授权前越权请求被拒绝，跨连接曲目引用不可用。全部 36 个发布工具均有成功调用记录，敏感请求另行核对最终结果。
- 测试桌面使用两首 35 秒静音 WAV。验证播放进度推进、跳转和切歌、静音后调音量、收藏、队列、歌单、视觉模式、界面主题和本地示例主题装卸。复用操作键改参数返回 `KEY_CONFLICT`，过期歌单版本返回 `REVISION_CONFLICT`，拒绝删除返回 `USER_DECLINED`。测试完成后移出测试数据，再次执行未连接状态的 stdio 冒烟测试。
- 测试覆盖默认 Web 播放路径。未验证第三方助手各自的配置 UI、原生引擎下的 MCP 全流程、macOS 或整机休眠和硬件热插拔。

[工具契约](../architecture/ADR-0003-automation-api-and-mcp.md) · [Windows P5 验收](MCP_Windows_P5_Acceptance.md) · [本机接入待办](DEVELOPMENT.md#本机接入待办)
