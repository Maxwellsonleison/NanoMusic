# 旧播放适配器退出方案

2026-12-19 · 设计决策与删除条件。控件皮肤、附加特效和独立歌词已切换到宿主显示路径，旧组合预设仅作归档备份。桌面端已移除旧试运行和媒体读桥，原生故障隔离与安全恢复仍生效。独立工具的旧资源会话已删除，格式 1、2 的完整校验入口已移除。正式版与普通调试版将格式 1、2 的存量播放包转为只读归档。[第九步](#第九步实施记录)说明旧包专用验收入口。[第十步](#第十步实施记录)说明宿主验收和中断恢复。[第十一步](#第十一步实施记录)说明外部背景、歌词交接及故障回退。[第十二步](#第十二步实施记录)说明剩余槽位回执和安全恢复。[第十三步](#第十三步实施记录)说明宿主长测和释放检查。[第十四步](#第十四步实施记录)说明双平台原生验收与健康计时退出。[第十五步](#第十五步实施记录)说明调试回执和 WKWebView 验收。[第十六步](#第十六步实施记录)说明宿主共存矩阵与旧包管理的分离。[第十七步](#第十七步实施记录)记录旧播放运行时删除和 Windows 共存验收。[第十八步](#第十八步实施记录)记录旧格式工具与管理入口退出。[最终验收](#最终验收)列出 Windows 复跑命令和结果。前十七步中的历史命令对应各步基线。升级与离线恢复见[第八步实施记录](#第八步实施记录)。参见 [ADR-0002](../architecture/ADR-0002-bounded-plugin-platform.md)、[首发契约](Plugin_API2_Development_Contract.md) 和 [共存验收范围](Plugin_Coexistence_Revision.md)。

**建议终态**　播放器只消费宿主校验过的显示参数，宿主掌握播放、背景、歌词交接和资源生命周期。正式版沿用 Schema 3 的 `.nmplugin`，不再扩充格式 2。先用内置实现验证产品能力。确有第三方需求时，再单独评审新的声明式贡献类型、版本和资源预算。首发 SDK 不接受这些未来字段。

## 第一步实施记录

- 格式 2 的 包校验（历史版本） 继续检查文件、颜色对比度和权限声明。控件文档通过校验后，立即转换为 [宿主样式](../src/lib/playerControls.ts) 并冻结。六个固定控件只接收颜色、焦点、滑轨和有限的动效标记。主播放器与迷你播放器复用同一份样式，减少动态效果在显示时生效。
- [皮肤选择](../src/extensions/manager/playbackSelection.ts) 供播放器、主题页和开发验收共用。API 2 界面主题独立解析，保留图片与摘要。旧包仍需通过当前版本、启用、隔离、设置与权限检查。只读、安全模式、槽位关闭或缺少贡献时恢复内置外观，不启动播放会话，不改写用户选择。
- 已移除旧控件渲染适配器。保留格式 2 校验、包管理和旧包激活试运行。特效和歌词仍由原会话管理，组合预设仍沿用原子选择。此步不迁移存储，回退到上一版无需转换仓库。
- [控件测试](../tests/extensions/coexistence.test.ts) 覆盖六个角色、强调色优先级、减少动态效果、不可用状态及 API 2 贡献消失。播放共存测试（历史版本） 在特效和歌词已运行时单独开关皮肤，检查控件样式、播放连续性和相邻会话。

## 第二步实施记录

- 包校验（历史版本） 保留格式 2 的图层、矩形、颜色、粒子数量和资源限制。校验后将默认值补齐，冻结为[宿主显示参数](../src/lib/playerEffects.ts)。正式播放器、预览和验收工具共用 [PlayerEffectLayer](../src/extensions/host/PlayerEffectLayer.tsx)，原附加特效适配器已删除。渲染层不读取包、会话、播放帧或资源句柄。
- 保留单独的附加层，整组透明度 0.18，指针穿透。光晕使用宿主渐变，粒子共用一张最大 1920 × 1080 的画布。减少动态效果或全部粒子静止时只在初始化和尺寸变化时绘制。卸载、上下文丢失或绘制失败时取消调度、断开观察并将画布尺寸清零。
- [选择层](../src/extensions/manager/playbackSelection.ts) 检查当前选择、包可用性和特效槽版本。播放宿主（历史版本） 保留原生实例用于撤销、健康检查和故障隔离，处理迟到的打开结果。特效不再创建前端 ThemeSession。歌词仍走原会话，保留独立交接和预设原子选择。未新增契约、权限或导入入口。
- 共存回归（历史版本） 检查背景与歌词连续性、动效开关、调度订阅、画布上限、故障和停用释放。原生双平台窗口验收和旧会话删除仍待完成。特效切换未改选择存储，同轮下载账本迁移的回退边界见[复审记录](Plugin_Prelaunch_Review.md#批量暂停与附加特效)。

## 第三步实施记录

- 独立歌词由[选择层](../src/extensions/manager/playbackSelection.ts)解析受限样式，交给[宿主歌词层](../src/extensions/host/PlayerLyricsLayer.tsx)显示。保留居中与底部布局、设置绑定、上下文行、淡入和滑动。减少动态效果时不启用过渡。模板只接收[当前行及前后最多各两行](../src/lib/playerLyrics.ts)，没有曲目信息、频谱、包文件或设置写入能力。
- 播放宿主（历史版本）沿用播放器处理跳转与偏移后的索引。取消每秒最多 30 次的整首歌词复制、音频采样和前端会话发布。没有有效当前行、静态歌词、背景集成歌词、授权不足或安全模式时，保留播放器原有呈现逻辑。原生实例与有效当前行均就绪时在一次渲染中完成交接。原生打开等待上限为 5 秒，超时释放管理队列，迟到的实例只做关闭。
- [预设入口](../src/extensions/manager/ThemeManagerPanel.tsx)只提交包 ID、版本摘要、预设 ID 和仓库修订号。由[原生仓库](../src-tauri/src/extensions/repository.rs)读取当前版本，通过[槽位和预设校验](../src-tauri/src/extensions/coexistence.rs)后一次提交选择与设置。保留用户的三个开关，未声明的选项清空，未覆盖的设置保留。预设声明了无权使用的歌词时整组拒绝。切换后某项失效仍按槽回退。
- 本步更改内部预设请求，前端和原生程序需配套发布。未改变已保存的选择格式、背景偏好、歌词检索与保存、下载账本或公开 SDK。当时格式 1 只允许检查，格式 2 的激活试运行及部分诊断仍使用前端会话。详见[本轮验证](Plugin_Prelaunch_Review.md#独立歌词与组合预设)。

## 第四步实施记录

基线 `2723cc3`。本轮更改内部 IPC，前端和原生程序需配套发布。没有新增公开贡献、权限或导入入口，没有迁移或清除已装包。验证范围及平台限制见[复审记录](Plugin_Prelaunch_Review.md#激活与旧运行时退出)。

- [管理器](../src/extensions/manager/themeManager.ts)完成配置迁移或显式重置后只发送一次 `activate`。[原生仓库](../src-tauri/src/extensions/repository.rs)核对修订、安全模式、包类型、隔离状态、已装文件与摘要、格式、授权和设置。仅未准备的候选可以接收迁移值，已准备的版本与回退快照必须匹配各自保存的设置。提交成功才撤销旧实例。激活不打开播放器、不解码旧媒体、不再创建试运行日志。
- 播放宿主（历史版本）只为选中且可用的特效和独立歌词请求 `openPlayback`。每槽至多一个随机标识。重挂载只替换本槽，迟到的关闭无副作用，迟到的健康和故障回执会被拒绝。打开等待上限 5 秒，连续运行 30 秒后报告健康。取消原来为刷新媒体授权而定时重建实例的逻辑。
- 原生实例只保留包 ID、摘要和槽位。单次故障只释放故障实例，同包累计三次未被健康回执清零的故障后隔离整包。返回打开结果前先持久化活动记录，正常关闭清除对应记录。异常退出或读到旧试运行中断日志时仍进入安全模式。切换、停用、卸载或进入安全模式写库失败时，原实例与原恢复记录保持一致。
- 已删除前端旧渲染器、媒体准备、桌面读桥、试运行封装，以及桌面 `begin/finish/asset/read/releaseAsset`。开发诊断观察实际图层、画布、播放连续性和原生实例。旧视频报告继续按原有过期、轮换条件判定，不能用新负载代替旧报告的通过证据。

## 第五步实施记录

基线 `736c7b5`，验证见[工具会话退出与格式收敛](Plugin_Prelaunch_Review.md#工具会话退出与格式收敛)。不转换已有仓库，不删除用户文件，不改变正式版的 Schema 3 导入边界。

- [原生工具](../src-tauri/src/bin/theme_tool.rs)移除 `runtime`、资源授权实例、读写和释放命令。保留一次性检查、仓库测试和插件作者命令。媒体只在本地做边界与完整性检查，输出文件元数据和摘要。移除测试目录中最后一份旧前端会话模型。
- 浏览器预览（历史版本）启动时检查一次。随机路径与同源校验仍生效，页面只读取 HTML 和包快照，不再分配实例、开放 RPC 或依赖离开页面时的清理回调。拒绝必需权限时不启动服务，未授权歌词时不显示歌词层。
- 包解析（历史版本）只读一次文件清单与声明，按真实版本分派。共用路径、能力、配置、迁移、引用及资源预算校验。格式 2 直接生成控件、特效与歌词参数，删除临时格式 1 文档和模拟背景层。格式 1 仍可离线检查，开发仓库也拒绝新导入。
- [管理器](../src/extensions/manager/themeManager.ts)统一编辑器与提交时的配置计算。仅同包的格式 2 未准备候选可迁移。跨格式或迁移链缺失时要求显式选择默认值，已保存配置和回退快照按摘要保留。配置时允许撤销必需授权，激活、应用预设与播放时须满足所需授权。存量格式 1 只读且可卸载，不能启用、配置、激活或回退到该版本。
- 原生实例撤销、同槽替换、按包隔离、异常中断恢复和安全模式沿用第四步。开发工具没有替代原生播放实例的健康检查职责。

## 第六步实施记录

基线 `8172d22`，验证见[格式 1 离线化与存量管理](Plugin_Prelaunch_Review.md#格式-1-离线化与存量管理)。

- [契约生成器](../scripts/extensions/generate-contracts.mjs)分别生成正式播放契约和离线契约（历史版本）。离线检查器（历史版本）独占格式 1 清单、皮肤、背景图层和歌词校验。正式端只导入格式 2 和仍在使用的迁移文档校验器。两端共用文件与配置规则（历史版本），各自只迁移由本端校验过的对象。
- [原生仓库](../src-tauri/src/extensions/repository.rs)按大小上限读取已装播放包清单中的 ID 与格式号。格式 1 在快照中仅返回摘要、归档标记和空文件列表，清空传给前端的授权和设置副本。原始记录留在数据库，读取快照不会改写用户数据。旧清单索引即使损坏也允许卸载。未知或缺失版本不能启用。正式导入仍限 Schema 3 的 `.nmplugin`。
- [管理页](../src/extensions/manager/ThemeManagerPanel.tsx)与主题页共用格式 2 版本查询，已归档版本不能复用缓存、打开编辑器或保留配置重装。仅有归档记录时只提供卸载。没有特效、歌词贡献或已保存选择时隐藏播放槽位，引用暂时失效时仍可清除。API 2 界面主题保持独立。
- 删除八个失效的旧限制字段。保留歌词窗口行数、行长、文件和图像边界，以及 API 2 来源独立的歌词字节和 Worker 控制消息限制。原生播放健康、包隔离、中断恢复以及用户原有背景偏好均保留。

## 第七步实施记录

基线 `c9e14f9`。本步保留已安装的格式 2 包、按版本保存的授权与配置、三个播放选择和内置回退路径。正式版仍只导入 Schema 3 的 `.nmplugin`。未改变数据库格式、公开 SDK、原背景偏好和来源插件授权。

- 存量包管理（历史版本）集中校验、候选配置迁移、默认值重置、批准、回退与预设可用性判断。版本编辑器及槽位面板（历史版本）与新插件的设置、升级审批分开。只缓存按摘要校验的包文档，每次解析重新检查当前版本、隔离、授权和安全模式。
- [播放选择](../src/extensions/manager/playbackSelection.ts)只消费宿主控件、特效和歌词样式。接口不再要求读取包文档、配置、授权或仓库快照。API 2 界面主题仍优先走单独的主题查询。实例标识只包含仓库会话、引用、摘要和对应槽位的代次，重开仓库不会沿用旧实例。
- [管理队列](../src/extensions/manager/themeManager.ts)在轮到写入时才合并单槽修改。手动修改清除预设标记，开关不清除原选择。待操作的引用已改变时拒绝切换。整份替换检查待覆盖的选择，编辑配置检查目标版本和迁移来源。播放会话记账不会单独造成这两类冲突。预设仍固定用户确认时的修订号和摘要，原生端按名称一次提交选择和配置。
- 原生存量包管理（历史版本）与[会话及恢复](../src-tauri/src/extensions/repository.rs)分开。首次保存候选仍会标为已准备。相同配置、相同授权集合和重复应用结果相同的预设通过校验后无需写库。只变更可选歌词权限时仅撤销该包的歌词实例。必需授权、参数和版本变化仍按整包处理。先提交恢复记录，再撤销相应实例。手动选择不能伪造预设或覆盖未知版本的选择。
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

旧播放界面和会话（历史版本）已从默认页面移出。原生会话（第十七步已移除）的开启、健康回执、失败和关闭只在显式调试验收与测试中编译。普通应用保留未完成活动的识别、故障计数、隔离和安全恢复。验证范围见[复审记录](Plugin_Prelaunch_Review.md#格式-2-开发验收与独立工具隔离)。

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

- 验收实例（第十七步已移除）仅在测试或显式开启 `theme-tools` 的调试构建中编译。实例 ID、所属包和槽位只保存在进程内。最后一个实例关闭时清除持久化活动标记。写库失败不撤销现有实例，迟到回执不能关闭新实例。
- [通用恢复](../src-tauri/src/extensions/repository.rs)读取到旧活动记录或未完成的试运行日志时，进入安全模式并清除标记。普通应用只返回空的实例诊断字段。来源进程、下载账本和插件升级日志独立恢复。
- [归档](../src-tauri/src/extensions/repository/playback_archive.rs)在打开仓库时读取受大小限制的清单头，按包 ID 和版本摘要缓存格式标签。标签只供显示，恢复副本时仍重新校验备份、文件摘要及版本身份。旧授权或选择再次出现时会重新清理，保留第一份备份。无法识别的记录仍可卸载。
- 管理页只修改界面主题或清除指定的残留特效、歌词选择。清理前核对当前选择，避免覆盖排队期间的新选择。完整替换和开关操作移到开发夹具（历史版本）。界面主题升级、停用和卸载共用已保存选择的校验逻辑，保留旧背景偏好、损坏或未知版本的选择。

详见[复审记录](Plugin_Prelaunch_Review.md#宿主播放验收与中断恢复分离)。

## 第十一步实施记录

基线 `6ef7b11`。按[宿主播放验收](#宿主播放验收)运行两套平台配置。外部背景、歌词归属和主题故障回退现在由[生产前端测试](../scripts/extensions/host-visual-regression.mjs)覆盖，普通仓库不需要启用旧播放入口。

- 按注册表切换全部内置背景，检查宿主独立歌词层是否符合各背景的声明。频谱与 Wave 另核对实际显示的歌词。播放测试 WAV 并前后跳转，检查视频、Scene 预览与网页背景之间的歌词交接。[测试网页](../tests/extensions/fixtures/host-lyrics.html)延迟握手，通过真实 iframe 和消息通道接收歌词与进度。握手前保留宿主歌词，网页接管后撤下宿主歌词，离开后核对会话关闭。
- 在每种外部背景下进出安全模式，核对播放进度、音频加载次数、背景节点、资源请求及会话不变。模拟网页会话创建失败和 Scene 准备失败，检查预览图和歌词。网页接管歌词期间，破坏临时仓库中的界面主题清单，验证原生隔离、重新导入修复、显式启用与重新选择不打断网页和音频。
- 格式 2 共存只保留 Wave、频谱和槽位夹具（历史版本）。覆盖授权撤销、试验包切换、预设开关、特效失败、迟到回执、动效订阅及画布释放。不要再向旧夹具添加外部资源目录、网页会话或 Scene 模拟。
- 调试实例（第十七步已移除）按特效、歌词各保留一个令牌和变更序号，从已提交的选择读取所属包。写入成功才更新令牌，失败回报成功即结束该实例，有既往故障的包才安排健康回执。无故障时健康回执不会写库。普通应用保留归档、配置和选择备份、卸载、隔离与启动恢复，旧活动标记仍触发安全模式。

浏览器只模拟桌面通信、资源目录、网页会话签发及 Scene 准备。后续先验证两端原生窗口、完整 Scene 和长时间切换，再逐项移除依赖旧令牌的授权撤销、超时、健康及中断演练。原生隔离和通用恢复需独立保留。

## 第十二步实施记录

基线 `a71578f`。旧播放专用验收只保留 `openPlayback` 和 `playbackResult` 两个实例命令。正式应用不编译这两个命令，启用验收工具后打开普通仓库仍然拒绝执行。旧的 `close`、`healthy`、`playbackFailed` 请求已从解码器删除。

- **授权撤销**在共存测试（历史版本）中走一次真实的撤销与重新授权。测试通信层暂缓返回新的歌词令牌，检查旧令牌已释放、宿主持续显示歌词、回执到达后只交接一次。原生用例另验可选歌词撤权不影响特效，必需权限撤销使旧令牌失效。
- **等待与释放**由开发验收观察器（第十七步已移除）管理。取消立即放行管理队列，未响应时最多等待 5 秒。迟到的成功回执只关闭自己的令牌。可控时钟测试（第十七步已移除）覆盖超时前后、取消、单次健康回执和故障提交失败后的清理。
- **故障与健康**由原生槽位（第十七步已移除）校验。打开仍需当前修订、完整版本与授权。后续回执只作用于当前随机令牌，其他包的管理修订不会吞掉故障。仅在已有故障后新开的槽位具备清零资格，原生单调时钟要求至少 30 秒。同包新故障使旧的健康检查失效。第三次故障隔离整包，其他包仍可运行。显式重试同时清理故障计数和错误提示。
- **异常恢复**沿用普通仓库的活动标记。[恢复测试](../src-tauri/src/extensions/tests/playback_archive.rs)模拟关闭写库失败和首次归档写库失败，验证重试前原选择和活动记录仍在，重新打开进入安全模式，保留 API 2 主题、只读归档和配置备份。

复测运行 `npm run test:extensions`、第十步的宿主命令及第九步的共存命令。更换命令后需重新构建验收工具。详见[复审记录](Plugin_Prelaunch_Review.md#格式-2-授权撤销与原生健康检查)。

下一步先将原生长时间切换演练中的实例计数换成宿主层和资源释放指标。待双平台原生中断恢复、故障隔离和长时间切换通过后，再删除剩余调试令牌与健康计时。只读归档、配置备份及启动恢复独立保留。

## 第十三步实施记录

基线 `aeb7f82`。独立长测改用[宿主图层](../src/dev/ThemeAcceptanceHarness.tsx)。固定的光晕、粒子和歌词参数直接传给播放器组件。此入口不加载插件管理器，不复制、导入或清理旧包，也不发送播放实例命令。[生产验收构建](../scripts/extensions/theme-production-build.mjs)检查模块依赖，原生启动采用普通调试配置。

- [图层观察](../src/dev/hostLayerProbe.ts)记录特效、歌词、当前歌词行和画布的实际数量。持续显示期间跟踪同一个画布。切换前短暂保留节点引用，卸载后核实节点脱离文档、画布宽高归零、调度订阅释放。检查完成即放开引用。
- 独立验收预热后执行 4 轮，每轮交替显示 12 次特效和 13 次歌词。每次在图层就绪、回到宿主并验证清理后才计数。轮末检查视频、对象 URL、定时器及动画帧，保留测试音频的唯一对象 URL，结束时释放。
- [完整应用共存](../src/dev/NativeCoexistenceBootstrap.ts)沿用四轮各 25 次的组合选择顺序，逐次核对实际图层。自然长测按计划检查 Wave、地球和网页的歌词归属及画布连续性。预热恢复和纯背景对照也使用[同一套判定](../scripts/extensions/host-layer-evidence.mjs)。历史视频报告仍走原到期、轮换和清理规则，原性能阈值未变。
- 原生故障计数、授权撤销和中断恢复由独立专项回归验证。完整应用共存和调试安全演练仍使用显式开启的格式 2 夹具。保留这些入口所需的两个槽位令牌和健康计时，待双平台原生长测及故障恢复完成后再删除。普通应用的只读归档、配置备份及启动恢复保持独立。

运行 `npm run test:theme:host-switches` 可在 Chromium 执行独立宿主验收。需安装 Playwright Chromium，也可以传入 `--playwright` 指定模块路径。测试运行真实浏览器音频和画布，模拟窗口命令，仅判定功能和资源释放。macOS 上的 `npm run test:theme:acceptance:mac -- --output <绝对路径> --production --soak` 用于 WKWebView 的 30 分钟验收。平台范围与结果见[复审记录](Plugin_Prelaunch_Review.md#宿主长测与资源释放)。

## 第十四步实施记录

基线 `c062f45`。本轮把长时间播放、切换清理、异常中断恢复分开验收。实测范围见[复审记录](Plugin_Prelaunch_Review.md#原生长测与故障恢复)。

- 调试观察器（第十七步已移除）只在打开阶段保留 5 秒排队上限。组件按目标选择键挂载，不接收或保存令牌。取消 30 秒健康定时器和 `healthy` 回执，未关闭的槽位不再仅因时间经过写库。
- 原生调试仓库（第十七步已移除）只处理关闭与故障。关闭前已稳定运行 30 秒可清除之前的连续故障，稳定后再故障从 1 次开始。前端入队前记录实际挂载时长，原生用单调时钟独立核实。迟到的打开、失败后的兜底关闭和缺失时长均按 0 处理。授权撤销、重新选择和同包后续故障使旧的恢复资格失效。未观察到稳定运行的连续三次故障仍隔离整包，其他包继续运行。
- 两个调试槽的随机令牌暂留在观察器与原生仓库之间，用于拒绝已撤销或被替换挂载的迟到故障。等 WKWebView 和 WebView2 的运行及恢复验收齐备、旧夹具退出后，再移除 `openPlayback`、`playbackResult` 和槽位时间记录。正式仓库按中断标记启动安全模式，不需要复建令牌。
- [双平台判定](../scripts/extensions/production-host-evidence.mjs)复核预先固定的 30 分钟计划、每分钟播放进度、回到核心后第 60 和 120 秒的资源快照、最终 WAV URL 与计时器释放。沿用原有长测、切换、耗时和宿主 RSS 阈值。缺失任一必要回执都不能通过。WebView2 按独立用户目录、进程树和进程创建时间采样。宿主工作集单独判定，渲染器和 GPU 进程工作集仅供诊断。
- [原生恢复](../scripts/extensions/theme-native-recovery.mjs)用独立应用标识和数据库，在专用工具写入活动标记后终止工具，并损坏一份测试用 API 2 包。普通桌面应用两次启动验证安全模式、损坏包隔离、另一包保留启用状态、旧命令拒绝与只读管理。离线恢复只写新副本，核对非默认配置及预设、撤销的授权、停用状态和首次备份不变。测试页核对应用标识后才发管理请求。

| 验收入口 | 运行命令 |
| --- | --- |
| Windows WebView2 | `node scripts/extensions/theme-native-windows.mjs --output <新建绝对目录> --soak` |
| macOS WKWebView | `node scripts/extensions/theme-native-acceptance.mjs --output <新建绝对目录> --production --soak` |
| 两个平台各自运行恢复 | `node scripts/extensions/theme-native-recovery.mjs --output <新建绝对目录>` |
| 完整应用循环装卸 | `node scripts/extensions/plugin-native-renderer.mjs --cycles 60 --output <新建绝对目录>` |

从仓库根目录执行，输出目录每次独立，完整应用测试的输出目录与源码放在同一盘。恢复脚本分别构建 SDK 和专用夹具工具，长测与恢复均使用普通调试宿主及生产前端。长测期间保持桌面解锁及窗口可见。Windows 省略 `--soak` 时只做窗口、故障回退、100 次切换和性能对照。完整应用循环装卸使用单独构建的候选应用，核验内置画布和音频连续性、主题图片释放及暂存清理。

## 第十五步实施记录

基线 `0c52b61`。将两个调试槽位的权限限制在调试传输层（历史版本）和原生仓库（第十七步已移除）。观察器（第十七步已移除）仅持有一次性结束函数，负责等待、取消和通知就绪。结束时先取走回执再排队，同一挂载只能结算一次。迟到的打开只能关闭自己的挂载。旧媒体命令的拒绝检查要求 IPC 解码器明确拒绝命令。

- 普通挂载不读取稳定时钟。存在历史故障的包在活动标记写入成功后才开始原生计时，并向调试前端返回 30 秒的观察要求。前端在收到打开确认后开始观察，在进入管理队列前决定是否达标。旧的 `observedMs` 数值参数已移除。只有前端达标、同一挂载资格仍有效且原生单调时钟也达标时才重置连续故障。
- 挂载和恢复资格一起撤销。写库失败保留原挂载、故障次数和活动标记。故障上报失败后允许兜底关闭，兜底关闭无权清零。原生调试仓库仍为两个活动槽分别生成随机回执，普通应用不编译此路径。待双平台实机复验完成且旧共存夹具退出后，再删除这条路径。
- [原生恢复](../scripts/extensions/theme-native-recovery.mjs)现在验证三次启动。第一次在安全模式中再次强制退出，第二次确认安全模式仍生效并明确退出，第三次确认没有重复恢复。每次核验独立仓库会话、修订号及同一份归档备份，同时校验完好包、隔离包与历史播放选择。离线恢复只写新副本。

在已解锁的 macOS 桌面运行 `npm run test:theme:acceptance:mac:full -- --output "$TMPDIR/nanomusic-wk-$(date +%s)"`。该命令依次执行三次启动恢复、WKWebView 生产前端长测、回到核心后的两次观察、100 次图层切换和 P95 对照。输出目录须为新的绝对路径。完整应用的 60 轮主题装卸仍按第十四步独立运行。

[长测入口](../scripts/extensions/theme-native-acceptance.mjs)使用本次专用应用标识，核对原生应用与 WebKit 环境。宿主、WebContent 和 GPU 进程按启动时间、PID 及系统进程组归属核验，长测的五个检查点和恢复后的两个检查点都需有可归属样本。恢复样本单列，不参与原五点趋势计算。完整命令通过后生成 `mac-acceptance.json`。平台不符或桌面锁定时写入 `native-unavailable.json` 并返回 2，无法归属的进程证据保持待验证。实测范围见[复审记录](Plugin_Prelaunch_Review.md#调试回执与-wkwebview-验收)。

## 第十六步实施记录

基线 `6f477dd`。正式应用通过[播放显示入口](../src/extensions/host/playerPresentation.ts)读取 API 2 界面主题。专用验收构建才会把这个入口接到[宿主测试图层](../src/dev/hostFixture.tsx)。控件、特效和歌词复用实际宿主组件，选择仅存在于本次页面内存。构建时检查模块只加载一次，并拒绝引入旧播放驱动和格式 2 解析器。

- [原生共存矩阵](../scripts/extensions/theme-native-coexistence.mjs)默认使用空仓库。12 种背景各检查 13 个操作，覆盖独立与组合显示、逐槽开关、特效上下文获取失败、手动重试和回到背景基线。四轮共 100 次切换继续验证播放、背景、资源释放及宿主驻留内存。宿主报告要求没有存量包、播放选择和旧播放 IPC 调用。
- 原生 `--soak` 使用同一个宿主入口。沿用 30 分钟自然运行、3 次背景轮换和 3 分钟恢复。启动器检查完整的逐点报告，包括控件皮肤、画布身份及四个恢复时点。预热恢复两组也都使用空仓库，只在 B 组切换三层。保留原时间表和三份媒体的校验，单独记录生效方案。新结果按 `host-layers` 归类。
- 格式 2 专用管理驱动（历史版本）继续验证真实授权撤销、安全模式、升级回滚、卸载和原生故障计数。历史管理矩阵保留 12 × 22 个操作。生成夹具和执行矩阵时都要加 `--format2`。手动 `--user-paths` 也需要带包夹具，`--boundary` 继续使用独立边界夹具。历史报告和宿主报告分别判定。
- 调试回执与稳定计时仍由专用旧包验收使用。待 WKWebView 原生长测、恢复及旧管理行为替代验证完成后再移除。正式仓库继续独立提供只读归档、配置备份、卸载、原生隔离与安全恢复。

两平台完整应用先构建 `plugin_sdk`，再执行下列命令。使用新的绝对输出目录，Windows 输出目录和仓库需在同一个盘。第一条在 Wave 播放中主动触发附加特效故障，核对歌词交接、控件、缓冲释放和 API 2 主题装卸。第二条保持原有 Spectrum 场景。两次都检查同一音频、背景画布、绘图上下文及持续出帧。

```sh
npm run test:theme:acceptance:layers -- --output "$PWD/qa-host-layers"
node scripts/extensions/plugin-native-renderer.mjs --output "$PWD/qa-spectrum"
```

macOS 完整发布验收沿用第十五步命令，完整应用的外部背景长测按[长测复跑说明](Plugin_P4_Coexistence_Long_Run_Validation.md#复跑)单独执行。历史管理矩阵见[独立复跑命令](Plugin_P4_Native_Coexistence_Validation.md)。本轮证据和未验证范围见[复审记录](Plugin_Prelaunch_Review.md#宿主共存矩阵与格式-2-管理分离)。

## 第十七步实施记录

基线 `fbeb38f`。所有构建均已移除旧播放实例、两槽令牌、变更序号、等待观察器和健康时长校验。[请求解码器](../src-tauri/src/extensions/commands.rs)拒绝 `openPlayback` 和 `playbackResult`。快照不再返回 `instances` 或 `playbackEpochs`。旧命令名仅用于拒绝测试与检测意外调用。

- 格式 2 验收（历史版本）从已提交的选择、版本和授权解析样式，渲染、切歌和卸载没有播放回执。特效故障时释放本层，显式重开可重试。歌词由宿主决定是否展示，切换歌曲视频时清空上一首的歌词。
- [原生仓库](../src-tauri/src/extensions/repository.rs)独立核实当前 API 2 版本的完整性。确认损坏后一次提交停用、隔离和故障计数，重复启动不重复计数。历史中断标记仍触发安全模式，保留只读归档、首次配置与选择备份和离线副本恢复。恢复测试在独立夹具进程关闭后写入历史中断标记，应用没有新增写入入口。
- [Windows 宿主共存验收](../scripts/extensions/theme-coexistence-windows.mjs)通过隔离的普通调试宿主运行生产前端，使用实际的媒体扫描、背景选择器和播放队列。8 种内置背景、外部视频、网页、Scene 和歌曲视频各做 13 组操作，另做 4 轮共 100 次资源切换。采样绑定宿主 PID 和同一静置阶段，内存结论仅覆盖宿主工作集。验收结果见[复审记录](Plugin_Prelaunch_Review.md#第十七步旧播放运行时退出与-windows-共存)。

Windows 复跑需要 Python、FFmpeg 和可用的 WebView2 桌面。每条命令使用独立的新绝对路径。FFmpeg 已在 PATH 时可省略 `--ffmpeg`。测试仅使用项目随附素材与生成的媒体，保持被测窗口可见。

```powershell
npm run test:theme:coexistence:windows -- --output <共存输出目录> --ffmpeg <ffmpeg.exe路径>
node scripts/extensions/theme-native-recovery.mjs --output <恢复输出目录>
node scripts/extensions/theme-native-windows.mjs --output <切换输出目录>
```

## 第十八步实施记录

基线 `cf12eb0`。正式应用、调试应用和独立仓库工具统一使用 [Schema 3 检查器](../src-tauri/src/extensions/package.rs)。发行应用只接受 `.nmplugin`，开发时仍能检查 API 2 源目录。移除 `playback-fixture` 仓库模式、格式 2 管理界面、配置迁移和预设应用。所有构建均拒绝 `configure`、`activate`、`preset`。API 2 的设置、来源授权、升级评审和恢复继续使用各自的命令。

- **契约和限制**　删除格式 1/2 离线校验、生成类型、迁移声明、旧示例和 MP4 检查器。删除旧播放限制表中的图层、视频、渲染、设置和枚举限制。保留 [9 项共享限制](../src/extensions/contracts/limits.json)与 [API 2 来源限制](../src/extensions/contracts/plugin-api2-limits.json)，包括 SDK 仍使用的 `settingsBytes`。
- **归档与故障恢复**　[归档模块](../src-tauri/src/extensions/repository/playback_archive.rs)只识别有大小限制的历史清单头，首次打开原子备份配置和选择，清除旧授权并停用。当前应用打开离线恢复副本仍执行归档，恢复程序不覆盖原库。保留 API 2 完整性隔离、恢复标记、随机标识和下载账本。
- **选择和展示**　[播放选择](../src/extensions/manager/playbackSelection.ts)仅解析 API 2 界面主题。历史选择记录用于保护用户背景偏好、清除失效引用和恢复备份。控件、特效和歌词的组合验收由 [宿主测试](../src/dev/hostFixture.tsx)负责。生产入口没有旧包适配器。
- **验证**　Rust 和 Windows 恢复测试共享[冻结的历史文件索引和配置](../tests/extensions/archived-reports.json)。覆盖前一版、当前版和候选版，验证归档前后进程中断、拒绝过期修订、损坏文件、只读卸载与安全副本。见[复审记录](Plugin_Prelaunch_Review.md#第十八步旧格式工具和管理入口退出)。

旧的 `theme:check`、`theme:preview` 和格式 2 矩阵已移除。插件开发使用 `plugin:check`、`plugin:pack` 和 `plugin:contracts:check`。宿主共存、恢复和切换继续按第十七步复跑。Windows 的拒绝及中断测试使用 Python 标准库打包，含不合规清单，以便直接验证原生解码器。

```powershell
npm run theme:tool:build -- --release --features plugin-updates
$env:NANOMUSIC_THEME_TOOL_BINARY = "$PWD/src-tauri/target/release/theme_tool.exe"
npm run test:theme:archive -- "$env:NANOMUSIC_THEME_TOOL_BINARY"
npm run test:theme:faults -- --output "$PWD/tests/.windows-regression/faults"
npm run test:theme:transactions -- --output "$PWD/tests/.windows-regression/transactions"
```

## 回退

旧格式工具已退出。若必须回退，使用上一可用构建和经过验证的独立备份，保留原库。未知版本、冲突选择及校验失败的备份均不能覆盖当前状态。宿主验收与历史包验收证据分开记录。

## 最终验收

Windows WebView2 使用[分阶段启动器](../scripts/extensions/windows-playback.ps1)和[统一判定](../scripts/extensions/windows-playback-report.mjs)。原生共存、宿主长测、候选版常规播放、节电、故障恢复、联网下载、联网歌词和三组装卸对照分别保留原始数据。汇总只判定本轮 Windows 专项。macOS 由 Mac 平台独立验收。参阅[本轮复测](Plugin_Prelaunch_Review.md#windows-候选版节电与三组内存对照)及[历史基线](Plugin_Prelaunch_Review.md#windows-原生最终验收)。

在已解锁、可见的 Windows 桌面运行。准备 PowerShell 7.3 以上、Node 22.13 以上、项目依赖、Rust MSVC 工具链、Python、FFmpeg 及与 WebView2 匹配的 EdgeDriver。保留本地端口 4444、9222 和 1472。使用同一检出版本及同盘的新目录，运行期间避免切换显示器、休眠或同时打开其他验收窗口。节电阶段会临时启用 Windows 节能电源方案，结束时恢复并复核原方案。无电池设备只验证该电源方案下的行为。

```powershell
$dest = Join-Path $PWD "tests/.windows-regression/playback-$(Get-Date -Format yyyyMMdd-HHmmss)"
$driver = (Get-Command msedgedriver.exe).Source
$ffmpeg = (Get-Command ffmpeg.exe).Source
$runner = "scripts/extensions/windows-playback.ps1"
pwsh -NoProfile -File $runner -Root $dest -Stage prepare
if ($LASTEXITCODE) { throw "prepare failed" }
foreach ($stage in 'soak','matrix','candidate','energy','recovery','downloads','lyrics','pairs') {
    pwsh -NoProfile -File $runner -Root $dest -Stage $stage -Driver $driver -FFmpeg $ffmpeg
    if ($LASTEXITCODE) { Write-Warning "Inspect $stage in $dest" }
}
npm run test:plugin:windows:report -- "$dest"
```

每个阶段也可单独运行。检查 `windows-summary.json` 中的 `failed`、`pending` 和 `sections`。缺少证据、候选程序摘要不符、样本不足或任一专项失败，汇总命令均返回非零退出码。保留失败目录，复测前把对应阶段目录改名存档。装卸对照使用六个独立标识，整组复测时需将六个 `build-*` 目录一同存档。升级应用代码后重新执行 `prepare` 并使用新目录。保留本机原始记录时注意保护用户目录路径、WebDriver 输出和媒体数据。

- **候选版**　`prepare` 使用 `plugin-release-candidate` 和生产前端，仅覆盖测试应用标识与窗口标题。常规、节电、两项联网及三次恢复启动都核对同一可执行文件摘要。常规与节电均核对安装授权、网页沙箱、主题回退、本地歌曲与同步歌词、下载入口、播放中升级及视频。节电阶段逐项记录方案 GUID。恢复验证安全模式、显式恢复、再次启动、单包隔离、旧命令拒绝、只读归档、备份不变与安全副本。
- **联网**　分别要求真实媒体发布后导入、真实歌词检索预览后保存。记录被隔离的来源和任务暂停原因。DNS 返回保留地址时维持现有拒绝策略，待网络条件可用后复测。离线回归不能替代这两项。
- **长测**　生产前端在普通调试宿主中自然播放 30 分钟，回到核心后再观察 60 秒和 120 秒。长测和 4 轮各 25 次切换分别检查宿主工作集。两份趋势均须通过，缺失采样或超限均不能通过。保留 `native-evaluation.json`、`followup-evaluation.json` 与原始进程采样。
- **装卸**　完整应用使用优化的候选构建。每轮核对音源、绘制上下文、停用后拒绝读图、卸载后仓库状态和背景释放。检查 `launcher.json`、`plugin-renderer/result.json` 和 `memory.json`。要求 60 轮完成、60 轮释放、释放 60 个背景 URL、存活 0 个，且 WebView2 进程采样成功。
- **拒绝与恢复专项**　在当前网络只给 LRCLIB 和测试媒体域名返回基准测试保留地址、Bilibili API 可用的 Windows 环境下，单独运行 `-Stage blocked`。运行前执行 `prepare`，参数与其他候选版阶段相同。首轮要求歌词连续检索两次均为暂不可用，下载按预算重试后暂停，两个插件仍启用。重启后核对同一任务、授权、仓库修订号及本地歌曲，手动继续并复查重试预算。使用 `npm run test:plugin:windows:report -- "$dest" --network` 单独重算联网结果。拒绝专项通过不能代替下载入库和歌词保存成功。
- **长时间空闲专项**　执行 `-Stage idle`，分别构建装卸与纯播放验收程序。每组 60 轮后通过界面返回首页并暂停，保持窗口可见，连续观察 10 分钟，每分钟核对暂停位置、加载次数、图层、背景 URL、插件包、暂存及选择状态。独立重算使用 `npm run test:plugin:windows:report -- "$dest/idle" --idle`。在第 11–20 个样本、播放结束前及每分钟末取 10 个样本的中位数，分别报告进程工作集与私有提交量。运行中不主动触发垃圾回收或清空工作集。
- **内存对照**　按装卸与纯播放、纯播放与装卸、装卸与纯播放的顺序独立运行。六次使用相同 WAV、频谱和 60 轮静置。退出后只读检查 SQLite 完整性、包、版本、文件、设置、选择和身份记录。每 2 秒采样，分别计算宿主、WebView2 渲染器、GPU 进程最后 10 个样本的工作集中位数减第 11–20 个样本的中位数，再计算每组装卸减纯播放的差值。同一时刻出现额外 GPU 进程时单独记录，只选每次观测都在场的唯一主进程。身份不明确、进程被替换或采样不足时拒绝比较。差值用于诊断，没有新增内存阈值。
- 用 [Windows 原生共存](../scripts/extensions/theme-coexistence-windows.mjs) 验证背景不变、歌词交接、特效故障和资源释放。用 [归档回归](../scripts/extensions/playback-archive-regression.mjs) 和 [进程中断回归](../scripts/extensions/theme-transaction-acceptance.mjs) 验证只读状态、配置备份和恢复。
- 用 [桌面发布流程回归](../scripts/extensions/plugin-release-ui-regression.mjs) 与四种构建的原生测试验证播放期间检索歌词、取消、下载、批量暂停、升级失败与恢复。原下载器、既有文件和任务历史可继续使用。
- 最终发布前分别在 Windows 和 macOS 原生窗口复验实际播放、视频、壁纸、低功耗和长时间切换。浏览器模拟 IPC 只覆盖交互与协议。正式版依赖图、IPC 和运行日志中均无旧会话入口后，才关闭退出任务。

验收构建会占用 Cargo 默认目标路径。完成后重新构建日常使用的程序，避免误启动带测试前端或专用标识的构建。

```powershell
cargo build --manifest-path src-tauri/Cargo.toml --locked --no-default-features --bin nanomusic
node node_modules/@tauri-apps/cli/tauri.js build --no-bundle -- --locked --no-default-features --features plugin-release-candidate
```
