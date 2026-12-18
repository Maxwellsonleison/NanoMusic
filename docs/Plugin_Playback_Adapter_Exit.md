# 旧播放适配器退出方案

2026-12-18 · 设计决策与删除条件。控件皮肤、附加特效和独立歌词已切换到宿主显示路径，组合预设由原生仓库按 ID 应用。桌面端已移除旧试运行和媒体读桥，原生故障隔离与安全恢复仍生效。独立工具的旧资源会话已删除，格式 1 的完整校验已移到离线工具。正式版与普通调试版将格式 1、2 的存量播放包转为只读归档。[第九步](#第九步实施记录)说明旧包专用验收入口。[第十步](#第十步实施记录)说明宿主验收和中断恢复。升级与离线恢复见[第八步实施记录](#第八步实施记录)。参见 [ADR-0002](../architecture/ADR-0002-bounded-plugin-platform.md)、[首发契约](Plugin_API2_Development_Contract.md) 和 [共存验收范围](Plugin_Coexistence_Revision.md)。

**建议终态**　播放器只消费宿主校验过的显示参数，宿主掌握播放、背景、歌词交接和资源生命周期。正式版沿用 Schema 3 的 `.nmplugin`，不再扩充格式 2。先用内置实现验证产品能力。确有第三方需求时，再单独评审新的声明式贡献类型、版本和资源预算。首发 SDK 不接受这些未来字段。

## 第一步实施记录

- 格式 2 的 [包校验](../scripts/extensions/format2/validate.ts) 继续检查文件、颜色对比度和权限声明。控件文档通过校验后，立即转换为 [宿主样式](../src/lib/playerControls.ts) 并冻结。六个固定控件只接收颜色、焦点、滑轨和有限的动效标记。主播放器与迷你播放器复用同一份样式，减少动态效果在显示时生效。
- [皮肤选择](../src/extensions/manager/playbackSelection.ts) 供播放器、主题页和开发验收共用。API 2 界面主题独立解析，保留图片与摘要。旧包仍需通过当前版本、启用、隔离、设置与权限检查。只读、安全模式、槽位关闭或缺少贡献时恢复内置外观，不启动播放会话，不改写用户选择。
- 已移除旧控件渲染适配器。保留格式 2 校验、包管理和旧包激活试运行。特效和歌词仍由原会话管理，组合预设仍沿用原子选择。此步不迁移存储，回退到上一版无需转换仓库。
- [控件测试](../tests/extensions/coexistence.test.ts) 覆盖六个角色、强调色优先级、减少动态效果、不可用状态及 API 2 贡献消失。[播放共存测试](../scripts/extensions/theme-coexistence-regression.mjs) 在特效和歌词已运行时单独开关皮肤，检查控件样式、播放连续性和相邻会话。

## 第二步实施记录

- [包校验](../scripts/extensions/format2/validate.ts) 保留格式 2 的图层、矩形、颜色、粒子数量和资源限制。校验后将默认值补齐，冻结为[宿主显示参数](../src/lib/playerEffects.ts)。正式播放器、预览和验收工具共用 [PlayerEffectLayer](../src/extensions/host/PlayerEffectLayer.tsx)，原附加特效适配器已删除。渲染层不读取包、会话、播放帧或资源句柄。
- 保留单独的附加层，整组透明度 0.18，指针穿透。光晕使用宿主渐变，粒子共用一张最大 1920 × 1080 的画布。减少动态效果或全部粒子静止时只在初始化和尺寸变化时绘制。卸载、上下文丢失或绘制失败时取消调度、断开观察并将画布尺寸清零。
- [选择层](../src/extensions/manager/playbackSelection.ts) 检查当前选择、包可用性和特效槽版本。[播放宿主](../src/dev/playback/InstalledThemeHost.tsx) 保留原生实例用于撤销、健康检查和故障隔离，处理迟到的打开结果。特效不再创建前端 ThemeSession。歌词仍走原会话，保留独立交接和预设原子选择。未新增契约、权限或导入入口。
- [共存回归](../scripts/extensions/theme-coexistence-regression.mjs) 检查背景与歌词连续性、动效开关、调度订阅、画布上限、故障和停用释放。原生双平台窗口验收和旧会话删除仍待完成。特效切换未改选择存储，同轮下载账本迁移的回退边界见[复审记录](Plugin_Prelaunch_Review.md#批量暂停与附加特效)。

## 第三步实施记录

- 独立歌词由[选择层](../src/extensions/manager/playbackSelection.ts)解析受限样式，交给[宿主歌词层](../src/extensions/host/PlayerLyricsLayer.tsx)显示。保留居中与底部布局、设置绑定、上下文行、淡入和滑动。减少动态效果时不启用过渡。模板只接收[当前行及前后最多各两行](../src/lib/playerLyrics.ts)，没有曲目信息、频谱、包文件或设置写入能力。
- [播放宿主](../src/dev/playback/InstalledThemeHost.tsx)沿用播放器处理跳转与偏移后的索引。取消每秒最多 30 次的整首歌词复制、音频采样和前端会话发布。没有有效当前行、静态歌词、背景集成歌词、授权不足或安全模式时，保留播放器原有呈现逻辑。原生实例与有效当前行均就绪时在一次渲染中完成交接。原生打开等待上限为 5 秒，超时释放管理队列，迟到的实例只做关闭。
- [预设入口](../src/extensions/manager/ThemeManagerPanel.tsx)只提交包 ID、版本摘要、预设 ID 和仓库修订号。由[原生仓库](../src-tauri/src/extensions/repository.rs)读取当前版本，通过[槽位和预设校验](../src-tauri/src/extensions/coexistence.rs)后一次提交选择与设置。保留用户的三个开关，未声明的选项清空，未覆盖的设置保留。预设声明了无权使用的歌词时整组拒绝。切换后某项失效仍按槽回退。
- 本步更改内部预设请求，前端和原生程序需配套发布。未改变已保存的选择格式、背景偏好、歌词检索与保存、下载账本或公开 SDK。当时格式 1 只允许检查，格式 2 的激活试运行及部分诊断仍使用前端会话。详见[本轮验证](Plugin_Prelaunch_Review.md#独立歌词与组合预设)。

## 第四步实施记录

基线 `2723cc3`。本轮更改内部 IPC，前端和原生程序需配套发布。没有新增公开贡献、权限或导入入口，没有迁移或清除已装包。验证范围及平台限制见[复审记录](Plugin_Prelaunch_Review.md#激活与旧运行时退出)。

- [管理器](../src/extensions/manager/themeManager.ts)完成配置迁移或显式重置后只发送一次 `activate`。[原生仓库](../src-tauri/src/extensions/repository.rs)核对修订、安全模式、包类型、隔离状态、已装文件与摘要、格式、授权和设置。仅未准备的候选可以接收迁移值，已准备的版本与回退快照必须匹配各自保存的设置。提交成功才撤销旧实例。激活不打开播放器、不解码旧媒体、不再创建试运行日志。
- [播放宿主](../src/dev/playback/InstalledThemeHost.tsx)只为选中且可用的特效和独立歌词请求 `openPlayback`。每槽至多一个随机标识。重挂载只替换本槽，迟到的关闭无副作用，迟到的健康和故障回执会被拒绝。打开等待上限 5 秒，连续运行 30 秒后报告健康。取消原来为刷新媒体授权而定时重建实例的逻辑。
- 原生实例只保留包 ID、摘要和槽位。单次故障只释放故障实例，同包累计三次未被健康回执清零的故障后隔离整包。返回打开结果前先持久化活动记录，正常关闭清除对应记录。异常退出或读到旧试运行中断日志时仍进入安全模式。切换、停用、卸载或进入安全模式写库失败时，原实例与原恢复记录保持一致。
- 已删除前端旧渲染器、媒体准备、桌面读桥、试运行封装，以及桌面 `begin/finish/asset/read/releaseAsset`。开发诊断观察实际图层、画布、播放连续性和原生实例。旧视频报告继续按原有过期、轮换条件判定，不能用新负载代替旧报告的通过证据。

## 第五步实施记录

基线 `736c7b5`，验证见[工具会话退出与格式收敛](Plugin_Prelaunch_Review.md#工具会话退出与格式收敛)。不转换已有仓库，不删除用户文件，不改变正式版的 Schema 3 导入边界。

- [原生工具](../src-tauri/src/bin/theme_tool.rs)移除 `runtime`、资源授权实例、读写和释放命令。保留一次性检查、仓库测试和插件作者命令。媒体只在本地做边界与完整性检查，输出文件元数据和摘要。移除测试目录中最后一份旧前端会话模型。
- [浏览器预览](../scripts/extensions/theme-tool.mjs)启动时检查一次。随机路径与同源校验仍生效，页面只读取 HTML 和包快照，不再分配实例、开放 RPC 或依赖离开页面时的清理回调。拒绝必需权限时不启动服务，未授权歌词时不显示歌词层。
- [包解析](../scripts/extensions/format2/validate.ts)只读一次文件清单与声明，按真实版本分派。共用路径、能力、配置、迁移、引用及资源预算校验。格式 2 直接生成控件、特效与歌词参数，删除临时格式 1 文档和模拟背景层。格式 1 仍可离线检查，开发仓库也拒绝新导入。
- [管理器](../src/extensions/manager/themeManager.ts)统一编辑器与提交时的配置计算。仅同包的格式 2 未准备候选可迁移。跨格式或迁移链缺失时要求显式选择默认值，已保存配置和回退快照按摘要保留。配置时允许撤销必需授权，激活、应用预设与播放时须满足所需授权。存量格式 1 只读且可卸载，不能启用、配置、激活或回退到该版本。
- 原生实例撤销、同槽替换、按包隔离、异常中断恢复和安全模式沿用第四步。开发工具没有替代原生播放实例的健康检查职责。

## 第六步实施记录

基线 `8172d22`，验证见[格式 1 离线化与存量管理](Plugin_Prelaunch_Review.md#格式-1-离线化与存量管理)。

- [契约生成器](../scripts/extensions/generate-contracts.mjs)分别生成正式播放契约和[离线契约](../scripts/extensions/format1/contracts/theme.generated.ts)。[离线检查器](../scripts/extensions/format1/inspect.ts)独占格式 1 清单、皮肤、背景图层和歌词校验。正式端只导入格式 2 和仍在使用的迁移文档校验器。两端共用[文件与配置规则](../scripts/extensions/playback/documents.ts)，各自只迁移由本端校验过的对象。
- [原生仓库](../src-tauri/src/extensions/repository.rs)按大小上限读取已装播放包清单中的 ID 与格式号。格式 1 在快照中仅返回摘要、归档标记和空文件列表，清空传给前端的授权和设置副本。原始记录留在数据库，读取快照不会改写用户数据。旧清单索引即使损坏也允许卸载。未知或缺失版本不能启用。正式导入仍限 Schema 3 的 `.nmplugin`。
- [管理页](../src/extensions/manager/ThemeManagerPanel.tsx)与主题页共用格式 2 版本查询，已归档版本不能复用缓存、打开编辑器或保留配置重装。仅有归档记录时只提供卸载。没有特效、歌词贡献或已保存选择时隐藏播放槽位，引用暂时失效时仍可清除。API 2 界面主题保持独立。
- 删除八个失效的旧限制字段。保留歌词窗口行数、行长、文件和图像边界，以及 API 2 来源独立的歌词字节和 Worker 控制消息限制。原生播放健康、包隔离、中断恢复以及用户原有背景偏好均保留。

## 第七步实施记录

基线 `c9e14f9`。本步保留已安装的格式 2 包、按版本保存的授权与配置、三个播放选择和内置回退路径。正式版仍只导入 Schema 3 的 `.nmplugin`。未改变数据库格式、公开 SDK、原背景偏好和来源插件授权。

- [存量包管理](../src/dev/playback/playbackPackages.ts)集中校验、候选配置迁移、默认值重置、批准、回退与预设可用性判断。[版本编辑器及槽位面板](../src/dev/playback/PlaybackSettings.tsx)与新插件的设置、升级审批分开。只缓存按摘要校验的包文档，每次解析重新检查当前版本、隔离、授权和安全模式。
- [播放选择](../src/extensions/manager/playbackSelection.ts)只消费宿主控件、特效和歌词样式。接口不再要求读取包文档、配置、授权或仓库快照。API 2 界面主题仍优先走单独的主题查询。实例标识只包含仓库会话、引用、摘要和对应槽位的代次，重开仓库不会沿用旧实例。
- [管理队列](../src/extensions/manager/themeManager.ts)在轮到写入时才合并单槽修改。手动修改清除预设标记，开关不清除原选择。待操作的引用已改变时拒绝切换。整份替换检查待覆盖的选择，编辑配置检查目标版本和迁移来源。播放会话记账不会单独造成这两类冲突。预设仍固定用户确认时的修订号和摘要，原生端按名称一次提交选择和配置。
- [原生存量包管理](../src-tauri/src/extensions/repository/playback_packages.rs)与[会话及恢复](../src-tauri/src/extensions/repository.rs)分开。首次保存候选仍会标为已准备。相同配置、相同授权集合和重复应用结果相同的预设通过校验后无需写库。只变更可选歌词权限时仅撤销该包的歌词实例。必需授权、参数和版本变化仍按整包处理。先提交恢复记录，再撤销相应实例。手动选择不能伪造预设或覆盖未知版本的选择。
- 验证范围及安全模式并发问题见[复审记录](Plugin_Prelaunch_Review.md#格式-2-存量管理与宿主播放分离)。

## 第八步实施记录

基线 `09e9c0e`。从本步起，正式版不再运行已安装的旧播放包。控件、特效和歌词回到宿主显示路径，API 2 的 `ui.theme`、原背景与歌词来源继续独立工作。新导入仍限 Schema 3 的 `.nmplugin`。

### 升级时的处理

- [原生仓库](../src-tauri/src/extensions/repository/playback_archive.rs)打开可写仓库时检查历史播放记录。没有旧包则跳过。按包把当前、历史、候选版本的摘要、参数及准备状态写入同库的 `playback_archive` 表，保存归属该包的原选择、开关和预设。记录带版本号和 BLAKE3 校验值。备份、停用、撤权、清理引用与修订号变更在同一事务内完成。失败会回滚，重复打开不会覆盖备份。旧包本体仍在库中，备份不含授权。
- 仅清理选择版本 2 中归属旧包的引用，保留开关、其他包的界面主题、背景偏好和未知版本的选择。旧包已被移除时，用户仍可从管理页清除残留特效、歌词选择，从界面主题页恢复默认主题。安全模式、原生故障记录和中断恢复路径继续生效。
- [管理页](../src/extensions/manager/ThemeManagerPanel.tsx)提供归档筛选和版本查看，卸载前明确提示并要求勾选确认。**卸载同时删除该包的本机备份。** 如需留存，请先制作恢复副本。归档备份不供同 ID 的新插件继承。已归档的仓库用调试构建打开也保持只读管理。
- [前端构建](../vite.config.ts)只在开发服务加载格式 2 解析和迁移模块。正式构建不包含旧校验器、配置编辑器与组合预设控件。[原生请求](../src-tauri/src/extensions/commands.rs)在非调试构建中移除 `configure`、`activate`、`preset` 和 `openPlayback`。仓库仅按大小受限的清单头识别历史格式，快照隐藏文件、配置和授权。损坏的历史索引仍允许卸载。

### 制作恢复副本

退出应用并使用独立的 [theme_tool](../src-tauri/src/bin/theme_tool.rs)。开发环境可以运行 `npm run theme:tool:build` 构建工具。下例从应用数据目录的 `extensions/state.sqlite` 生成一个全新的文件，路径请替换为本机位置。

```powershell
.\src-tauri\target\debug\theme_tool.exe restore-playback "D:\NanoMusicData\extensions\state.sqlite" "D:\Backup\playback-copy.sqlite"
```

工具以只读模式打开源库，通过 SQLite 复制已提交的数据。输出包含整个扩展仓库及其中的本地任务记录，需在本机妥善保管。工具在副本中核对备份校验值、包 ID、版本指针、文件索引和逐文件摘要。备份缺失、文件损坏、版本不匹配、目标槽已有其他选择或输出路径已存在时均拒绝恢复。副本保留原设置和旧选择，强制开启安全模式，旧包保持停用且无授权。

副本仅供兼容构建离线核对或回退演练。正式版再次打开副本仍会执行归档。不要用它直接覆盖正在使用的仓库，后续的插件和下载状态可能已经变化。桌面 IPC 未开放恢复命令。跨构建测试与限制见[复审记录](Plugin_Prelaunch_Review.md#格式-2-只读归档与恢复演练)。

## 第九步实施记录

基线 `f8f0f99`。格式 2 仅保留离线检查、开发预览和专用共存夹具。默认调试应用、开发服务器和 `theme_tool repository` 与正式版使用相同的旧播放包归档策略。普通调试版仍可导入 Schema 3 目录。

| 用途 | 入口与边界 |
| --- | --- |
| 新插件开发 | `npm run plugin:contracts:check` 只生成并比对 Schema 3 和 API 2 契约。`plugin:check`、`plugin:pack` 与 `plugin:sdk:export` 构建独立 `plugin-sdk`。原 `theme_tool plugin-check` 和 `theme_tool plugin-pack` 已移除，直接使用 `plugin_sdk` 的同名子命令 |
| 离线检查与预览 | 先运行 `npm run theme:tool:build`。使用 `theme:check` 按格式加载校验器，`theme:preview` 只预览格式 2。`theme:contracts:check` 额外核对历史契约及迁移校验器 |
| 共存验收 | `test:theme:manager` 和 `test:theme:coexistence` 自行指定 Vite 的 `playback-fixtures` 模式，调用调试工具的 `playback-fixture` 子命令。仅使用临时测试库。原生验收需同时开启调试断言和 `theme-tools`。独立打包的旧播放验收可使用生产前端优化，但原生端为调试版，其数据不可作为正式版性能证据 |
| 归档恢复 | 仍使用第八步的 `restore-playback` 命令创建安全副本。普通入口再次打开副本会重新归档。核对恢复前的选择请用隔离的调试夹具，切勿用于正在使用的仓库 |

[旧播放界面和会话](../src/dev/playback/)已从默认页面移出。[原生会话](../src-tauri/src/extensions/repository/playback_sessions.rs)的开启、健康回执、失败和关闭只在显式调试验收与测试中编译。普通应用保留未完成活动的识别、故障计数、隔离和安全恢复。验证范围见[复审记录](Plugin_Prelaunch_Review.md#格式-2-开发验收与独立工具隔离)。

## 第十步实施记录

基线 `1d5f9a6`。普通应用独立验收宿主播放能力。格式 2 测试继续覆盖旧包专属的授权撤销、实例替换、组合预设和恢复演练。

### 宿主播放验收

[宿主回归](../scripts/extensions/host-playback-regression.mjs)通过普通 `repository` 入口连接临时 SQLite 仓库，使用 `plugin_sdk` 打包 Harbor 并加载生产前端。浏览器播放本地 WAV，验证内置背景选择器、键盘暂停与继续、同一音频对象和频谱画布的连续性。安装、选择、进入和退出安全模式、损坏清单触发隔离、重新导入修复、重新启用、停用和卸载均经过真实原生命令。整个过程不创建旧播放实例。背景选择器按[宿主注册表](../src/extensions/registry/builtInThemes.ts)核对顺序和项目。共存验收从同一注册表读取歌词归属，新增内置主题无需再改两份列表。

在已配置 Rust、Node 和 Playwright Chromium 的环境中运行以下命令。验收脚本用到 Node 内置的 `node:sqlite`，本轮使用 Node 22.13。

```sh
npm run build
npm run test:plugin:sdk
npm run test:plugin:host -- --platform windows
npm run test:plugin:host -- --platform macos
```

测试独立归档构建时，运行 `node scripts/extensions/plugin-release-ui-regression.mjs --host-repository <theme_tool 路径> --sdk <plugin_sdk 路径> --platform windows`。切换平台参数可验证另一套前端配置。两种方式都通过浏览器模拟桌面通信和媒体库，真实 WebView、系统快捷键和音频设备仍需单独验收。

### 状态边界

- [验收实例](../src-tauri/src/extensions/repository/playback_sessions.rs)仅在测试或显式开启 `theme-tools` 的调试构建中编译。实例 ID、所属包和槽位只保存在进程内。最后一个实例关闭时清除持久化活动标记。写库失败不撤销现有实例，迟到回执不能关闭新实例。
- [通用恢复](../src-tauri/src/extensions/repository.rs)读取到旧活动记录或未完成的试运行日志时，进入安全模式并清除标记。普通应用只返回空的实例诊断字段。来源进程、下载账本和插件升级日志独立恢复。
- [归档](../src-tauri/src/extensions/repository/playback_archive.rs)在打开仓库时读取受大小限制的清单头，按包 ID 和版本摘要缓存格式标签。标签只供显示，恢复副本时仍重新校验备份、文件摘要及版本身份。旧授权或选择再次出现时会重新清理，保留第一份备份。无法识别的记录仍可卸载。
- 管理页只修改界面主题或清除指定的残留特效、歌词选择。清理前核对当前选择，避免覆盖排队期间的新选择。完整替换和开关操作移到[开发夹具](../src/dev/playback/playbackPackages.ts)。界面主题升级、停用和卸载共用已保存选择的校验逻辑，保留旧背景偏好、损坏或未知版本的选择。

详见[复审记录](Plugin_Prelaunch_Review.md#宿主播放验收与中断恢复分离)。

### 剩余依赖与删除条件

| 依赖 | 当前用途 | 删除条件 |
| --- | --- | --- |
| 格式 1 离线检查和冻结夹具 | `theme:check` 仍可检查旧包，正式应用仅识别历史记录 | 停止提供历史包检查后可独立移除离线契约及夹具。存量记录仍需可卸载 |
| 格式 2 校验、编辑与预设 | [历史契约](../scripts/extensions/format2/contracts/)供离线工具和专用共存验收使用 | 旧夹具及演练退出后移除开发入口。正式版保留只读识别、配置备份和卸载 |
| [宿主播放选择](../src/extensions/manager/playbackSelection.ts)与原生实例 | API 2 界面主题读取皮肤槽位。验收实例已独立编译，宿主只需保留异常中断标记 | 独立保留界面主题、默认播放、背景及历史记录清理。双平台原生恢复和长时切换验证完成后再评估移除健康与撤销路径 |
| [迁移契约](../scripts/extensions/playback/contracts/schemas/migration.schema.json)和[偏好设置](../src/lib/preferences.ts) | 迁移文档版本 1 仍用于格式 2。旧选择版本 1 记录用户背景偏好 | 两者版本号独立于包格式，需分别确认最后一个消费者退出 |
| [共享限制](../src/extensions/contracts/limits.json)与[旧播放限制](../scripts/extensions/playback-limits.json) | SDK 只导出 9 项文件、解码和配置限制及独立的 [API 2 来源限制](../src/extensions/contracts/plugin-api2-limits.json)。历史视频、图层及渲染预算归旧检查器 | 旧夹具和离线检查全部退出后可移除旧表与 MP4 检查。保留 SDK 读取配置文件使用的 `settingsBytes` |
| [随机标识](../src-tauri/src/extensions/authority.rs)、[调试授权校验](../src-tauri/src/extensions/playback_authority.rs)、[槽位校验](../src-tauri/src/extensions/coexistence.rs)、故障与恢复记录 | 调试夹具依赖旧授权和实例撤销。正式仓库仍需选择校验、随机标识和中断恢复 | 等最后一个依赖槽位退出并验证异常退出恢复后，再单独评估回收。保留 API 2 界面主题及图片、来源授权、升级恢复、原下载器和下载账本 |

## 逐项替换

| 现有依赖 | 宿主接管方式 | 允许删除旧实现的条件 |
| --- | --- | --- |
| [皮肤和界面主题](../src/App.tsx) 都读 `desired.skin` | 按包类型区分 API 2 的 `ui.theme` 与旧控件皮肤。保留 `availableInterfaceTheme`、背景图片校验和 [界面样式](../src/extensions/adapters/interfaceThemeStyle.ts)。将旧控件颜色、描边和动效归入固定的宿主控件样式，参数限于已有控件和属性 | API 2 主题的选择、更新、失效回退和停用正常。缩放、键盘焦点、点击范围、对比度、减少动态效果均通过。不能按字段名整段删除 `skin` |
| [附加特效](../src/extensions/host/PlayerEffectLayer.tsx) | 宿主保留独立附加层与内置模板，只接收校验后的光晕和粒子参数。保持整组透明度上限 0.18、资源释放及减少动态效果规则 | 开关和切歌不写 `visualMode`，不替换主背景或挡住指针。内置背景、Scene、外部视频、网页壁纸、歌曲视频分别验证 |
| [独立歌词](../src/dev/playback/InstalledThemeHost.tsx) | 播放器保留唯一的歌词呈现者。静态歌词和背景集成歌词优先。独立模板按当前播放会话就绪后才交接，超时、失效、卸载与安全模式立即回退。歌词检索和保存继续走 `source.lyrics` | 快速切换、跳转、调偏移、损坏资源、迟到的 ready 或 dispose 都不造成双层或空白。更换歌词来源不重新创建播放实例 |
| [预设和槽位](../src/extensions/manager/ThemeManagerPanel.tsx) | 将组合选择留在宿主。只允许引用已校验的控件、效果与歌词选项，整组校验后一次提交。保留各槽开关，缺失项可单独回退 | 预设不会改变背景、启用来源、增加授权或跨包写配置。失败无部分生效，重启和安全模式退出后结果一致 |

## 删除顺序和回退

1. **封闭入口，保留基线。** 正式版已经拒绝新导入目录和 `.nmtheme`，格式 1 继续拒绝激活。开发夹具保留到替代验收结束。冻结新增旧格式业务逻辑，用已有组合、坏包、迟到回执和重启夹具记录预期结果。
2. **逐槽切换。** 先静态控件，再附加效果和歌词，最后组合预设。把 [App 播放接线](../src/App.tsx) 里的旧引用解析收口到宿主选择层，按槽比较新旧解析结果。每个槽只挂载一个实现，失败时只回退该槽。先替换一项并通过共存测试，再处理下一项。
3. **处理已有仓库。** 升级前按包格式、已选槽和候选盘点。只迁移有明确对应关系的显示参数。未知项提示并回退内置选项，旧记录保留为停用状态，可移除。禁止把旧包重新解释为同 ID 新包或继承权限。若没有旧包，跳过转换。保留原选择备份，按仓库修订一次提交并测试重复启动。升级日志、下载账本、曲库文件和壁纸偏好不参与转换。
4. **移除会话。** 桌面旧试运行、读桥和独立工具资源会话已退出。保留[播放健康与管理命令](../src-tauri/src/extensions/commands.rs)及原生恢复。按上表分别清理离线验证、已装包管理和旧格式声明，双平台实机验证通过后再关闭退出任务。
5. **最后删除格式解析。** 工具、契约、生成类型和夹具同轮收尾。对旧命令、旧包和未知版本做拒绝测试，确保不会创建实例或发放权限。保留宿主行为级回归，不以删除旧测试作为通过依据。

每次切换都需能独立回退到上一次可用实现。切换阶段保留原选择与旧记录，只允许在重新验证版本及授权后恢复使用。移除运行时代码后，回退使用上一可用构建和对应备份，不能靠重新开放旧格式导入修复。未通过条目继续使用原实现。

## 最终验收

- 用 [浏览器与真实仓库共存回归](../scripts/extensions/theme-coexistence-regression.mjs) 覆盖多槽组合、主背景不变、歌词交接、权限撤销、安全模式、卸载和重复打开。确认卸载后宿主图层与原生实例归零。[工具边界回归](../scripts/extensions/native-asset-lifecycle-regression.mjs)验证媒体只返回元数据且旧运行命令被拒绝。
- 用 [桌面发布流程回归](../scripts/extensions/plugin-release-ui-regression.mjs) 与四种构建的原生测试验证播放期间检索歌词、取消、下载、批量暂停、升级失败与恢复。原下载器、既有文件和任务历史可继续使用。
- 删除前在 Windows 和 macOS 原生窗口复验实际播放、视频、壁纸、低功耗和长时间切换。浏览器模拟 IPC 只覆盖交互与协议。正式版依赖图、IPC 和运行日志中均无旧会话入口后，才关闭退出任务。
