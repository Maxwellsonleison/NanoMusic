# NanoMusic 插件系统收敛评审

2026-12-16 · 评审基线 `4bfc21a` · 下方先记录实施结果，原评审中的代码位置和现象对应基线。

## P0 实施记录

本轮保持公开 SDK、包清单和仓库存储格式不变。

1. 升级等待交给原生包级维护流程，管理页只锁定正在提交更新的包。歌词和音频查询通过 `sourceSnapshot` 刷新授权状态，绕开前端管理队列和升级恢复。启动、手动刷新及退出安全模式保留恢复检查。普通查询仍会读取仓库快照，进一步缩小读取范围可单独评估。
2. 格式 2 的歌词和特效会话按槽位登记，使用各自的运行代次。切换槽位或预设时先提交选择，再回收受影响的实例。安全模式仍全局失效。旧请求可省略槽位，旧快照可回退到全局代次。
3. 桌面构建通过 `runtime.pluginCapabilities` 报告升级、音频来源和下载入口。导入预览、安装提交、配置预览和更新提交复用候选检查。旧组合字段仅用于兼容。

| macOS / Windows 构建 | API 2 升级 | 音频来源 | 新建下载入口 |
| --- | --- | --- | --- |
| 普通 release | 关闭 | 关闭 | 旧 Bilibili |
| 仅 `plugin-updates` | 纯主题、纯歌词及不含音频的组合包 | 关闭 | 旧 Bilibili |
| 仅 `plugin-audio` | 关闭 | 开启 | 插件音频 |
| Debug 或 `plugin-release-candidate` | 开启 | 开启 | 插件音频 |

回归入口包括 [前端隔离用例](../tests/extensions/pluginIsolation.test.ts)、[原生仓库测试](../src-tauri/src/extensions/tests.rs)、[升级与恢复测试](../src-tauri/src/extensions/repository/updates/tests.rs)、[浏览器与真实仓库共存测试](../scripts/extensions/theme-coexistence-regression.mjs) 和 [生产前端模拟 IPC 测试](../scripts/extensions/plugin-release-ui-regression.mjs)。下文第四、五项的进展见 P1 实施记录。

### 本轮回归结果

Windows 本机使用仓库已有的 MSVC 工具链和 Windows SDK。各套用例有重叠，数量分别列出。

| 检查 | 结果与范围 |
| --- | --- |
| 生产前端构建、契约生成检查 | `npm run build`、`npm run theme:contracts:check` 通过 |
| 前端 | `npm run test:extensions` 147 项通过。使用[项目九包基准集](Windows_Scene_Fidelity_2026-12-01.md)时前端共 928 项通过。默认扩展素材目录包含 1,308 个着色器，固定九包用例要求 178 个，直接用默认目录会有一项清单断言失败 |
| Rust | 常规库测试 129 项通过。使用真实子进程并排除实时联网的扩展测试 86 项通过，含异常退出、降级打开、延迟恢复、权限隔离与任务暂停。独立 Worker 集成测试 6 项通过 |
| 构建能力 | 对 nanomusic 包关闭测试配置的 debug assertions，分别验证普通、仅升级、仅音频和候选特性。另在仅升级配置中用真实 Worker 完成歌词升级和安全模式恢复 |
| SDK 与界面 | SDK 8 项通过。Chrome 连接真实 Rust 仓库共存检查 132 项通过。生产前端模拟 IPC 的 Windows 与 macOS 分支各 4 组通过 |

这些结果不覆盖实时第三方服务、正式签名分发包或 macOS 原生窗口。共存检查中的外部视频使用浏览器媒体元素，原生网页会话与 Scene 预览响应使用模拟数据。

## P1 实施记录

2026-12-17 · 基于 P0 提交 `1dd86f5`。公开清单、作者 SDK、仓库 v1、下载账本和桌面功能开关保持不变。

### 升级前审核

- [原生审核](../src-tauri/src/extensions/repository/updates.rs) 和 [管理页](../src/extensions/manager/PluginUpdateReview.tsx) 对所有候选版本提供预览。页面展示设置迁移、联网和媒体范围增减、已选主题回退以及任务影响。拒绝更新或放弃候选不会让旧版进入维护。
- [任务检查](../src-tauri/src/extensions/repository/audio/compatibility.rs) 按包扫描全部未完成任务，不受下载页 64 条分页限制。预览不启动来源、不访问远端或下载目录。目录、授权、临时文件和远端校验信息在实际继续时复核。只需本地保存的任务不依赖插件，目录变更导致需要重新确认的任务仍可重新解析。
- 来源 ID 消失时保留进度和记录，禁止继续和重新解析。原来源仍在但数据或格式不兼容时，用户可重新解析同一媒体并确认替代任务。切换版本后不自动续传，原有 `Published` 发布边界和失败恢复规则保持不变。
- 桌面内部命令 `pluginUpdateSettings` 保留原配置字段，增加 `reviewId`、`tasks` 和 `removedSkin`。`pluginUpdate` 要求一并提交 `reviewId`。宿主在撤销权限前复核仓库修订、当前版本和候选摘要、已存配置和授权、来源状态、本包选中主题、任务身份与分类。摘要不替代权限校验。若只有无关修订并发写入，页面重新读取影响，相同则保留选择并要求用户再次确认。影响变化则重新审核。两种情况都不会自动重放授权。

### 状态与职责

- [快照](../src/extensions/manager/pluginSnapshot.ts) 用宿主会话标识与单调序号处理同修订事件和命令回执。无序号的旧快照保留修订号检查。显示就绪状态由渲染端维护，旧 `effective` 命令仍可应答，不写入仓库。用户选择以仓库 `desired` 为准，停止写入偏好镜像，保留历史备份和独立的主背景偏好。
- [宿主客户端](../src/extensions/manager/pluginClient.ts)与[查询生命周期](../src/extensions/manager/usePluginQuery.ts)独立于 ThemeManager。原格式 2 试运行封装已在[第四步](Plugin_Playback_Adapter_Exit.md#第四步实施记录)删除。歌词与下载共用来源筛选、取消、过期和迟到结果检查。混合包来源等待重试时仍可单独使用完整的静态主题。

### P1 回归结果

Windows 本机验证通过，以下套件有重叠，分别计数。

| 范围 | 结果 |
| --- | --- |
| 前端构建与契约 | `npm run build`、`npm run theme:contracts:check` 通过。使用[固定九包基准集](Windows_Scene_Fidelity_2026-12-01.md)运行前端测试 931 项通过，单跑扩展测试 150 项通过 |
| 原生与 SDK | Rust 常规库测试 131 项通过，扩展离线测试 88 项通过，独立 Worker 6 项通过，SDK 8 项通过 |
| 能力组合 | 关闭应用包测试配置的 debug assertions，普通、仅升级、仅音频、候选组合分别通过 63、67、62、67 项。仅升级配置额外通过 4 项含真实 Worker 的验证 |
| 界面与共存 | 生产前端在 Chromium 模拟 IPC 下验证 Windows 和 macOS 各 4 组。Chrome 连接真实 Rust 仓库完成 132 项共存检查 |

专项覆盖同修订乱序回执、无关写入与提交冲突、设置冲突值校验、授权失效、超过一页的任务、来源改名、目标目录变更、选中主题移除、发布失败恢复及降级重开。实时外部服务、原生 macOS 窗口和签名分发包未验证。浏览器共存用例中的外部视频使用浏览器媒体元素，网页会话和 Scene 预览响应使用模拟数据。

## 原始评审

**建议保留 Schema 3、Host API 2.0/2.1 和现有三类贡献。先解决跨包等待、旧扩展连带重启、升级能力与下载入口绑定，再完善升级前检查。** 判断是否收敛的标准是，接入第二个同类来源只需交付一个包，升级 A 包只需暂停 A 的工作，用户能在确认前知道哪些任务和设置会受影响。

[ADR-0002](../architecture/ADR-0002-bounded-plugin-platform.md) 继续定义所有权和禁区，[作者契约](Plugin_API2_Development_Contract.md) 定义公开接口，[SDK 上手指南](Plugin_SDK_Quickstart.md) 说明打包。本页讨论宿主内部改造。旧 P0–P4 记录用于核对兼容行为和历史证据。

## 一、先固定主功能边界

| 场景 | 插件交付 | 宿主保留的决定与失败行为 |
| --- | --- | --- |
| 界面主题 `ui.theme` | 语义样式和包内界面图片 | 用户在「界面主题」单独选择。失效时用默认样式，保持播放器、主背景、Scene、外部壁纸实例和原选择 |
| 歌词来源 `source.lyrics` | 候选和歌词内容 | 保留内置匹配入口。插件结果经宿主预览、确认后写入原目标曲目。换歌或撤权使旧结果失效。来源不决定歌词由谁渲染 |
| 音频来源 `source.download` | 媒体条目、音质和有限请求计划 | 宿主确认目标、持有任务、下载、保存并按用户操作入库。停用或升级仅暂停该包任务，关闭页面不删除任务 |
| 旧 `.nmtheme` 格式 2 | 现有控件皮肤、歌词呈现、附加特效 | 沿用独立适配器。静态或集成歌词优先，允许接管时待扩展就绪再交接，失败恢复原显示策略。格式 1 维持拒绝激活 |

播放引擎、进度、队列、音乐库、导航和权限始终由宿主持有。保留独立 QuickJS 进程、受控网络、宿主任务账本和版本日志。暂缓新增页面、任意脚本钩子、后台常驻、自动更新和插件依赖。不要把外部壁纸、Scene 脚本或内置播放器效果并入来源插件运行时。

## 二、优先修复的交叉影响

### 1. A 包升级会拖住 B 包歌词结果

**已用模拟 IPC 复现。** [ThemeManager](../src/extensions/manager/themeManager.ts#L153) 让管理操作共用一个 Promise 队列。`sourceSearch` 和 `sourceFetch` 直接发出，却在 `finally` 中等待队列内的 `snapshot`。[原生快照](../src-tauri/src/extensions/commands.rs#L671) 还会尝试恢复待处理升级，再执行完整性检查。歌词读取因此可能等待其他包维护。音频页则[直接调用 IPC](../src/PluginAudioDownloads.tsx#L21)，使用另一套刷新时序。

复现时挂起 A 的 `pluginUpdate`，让 B 的 `sourceSearch` 立即返回。观察到两条请求均已发出，B 的 Promise 仍未完成。释放 A 后才发出 `snapshot` 并交付 B 的结果。此实验只验证前端等待关系。

**改法**。先给普通查询返回当前来源的有效性信息和必要的状态变化，由前端先处理撤权、隔离和过期，再交付结果。全量同步可合并到后台。保留启动、显式恢复、退出安全模式和失败后的恢复触发点，明确谁负责重试。不要只删除 `await`，否则可能短暂显示已失效结果。取消、撤权和安全模式不能排在长时间的包操作之后。保留 Rust 短事务和修订检查，无需拆数据库。

**验收**。用可控 Promise 固定先后顺序，B 的结果必须在释放 A 之前可见。随后撤销 B，晚到的搜索和预览均不得显示或写库。另测同一包同时下载和搜索时的 `BUSY`，保留单包执行上限。

### 2. 旧格式包的局部变化会让其他播放扩展重开

**代码路径确认，未实测画面。** [仓库配置](../src-tauri/src/extensions/repository.rs#L1006)、[启停](../src-tauri/src/extensions/repository.rs#L1103) 和移除旧包会递增全局 `generation`。[App 的就绪判断](../src/App.tsx#L1834) 和 [InstalledThemeHost 的会话键](../src/extensions/host/InstalledThemeHost.tsx#L33) 都包含它。即使只停用未选中的旧包 A，仍在显示的 B 也会重新打开会话。[选择逻辑](../src-tauri/src/extensions/repository.rs#L1236) 在歌词或特效变化时还会清空所有实例。这里涉及格式 2 播放扩展，没有证据表明主音频引擎也重启。

**改法**。让 App 与扩展宿主共用一个会话键生成函数，按包 ID、贡献类型和 ID、版本摘要、包内运行代次识别会话。配置、授权和版本改变只更新相关包。选择变化只关闭被替换的槽位。原生 `begin` 目前只传包和摘要，需要同时登记实例所属槽位，区分试运行。全局失效只留给安全模式、宿主关闭等全局事件。前后端必须一起改，避免前端仍显示已被原生撤销的会话。

**验收**。让 B 提供歌词、C 提供特效，启停未选中的 A。B/C 的 `open`、`dispose` 计数应保持不变。只换歌词时 C 不重开。分别验证同包双槽位、失败回退、集成歌词、减少动态效果和安全模式。固定曲目、窗口尺寸及背景，检查播放时钟连续、队列未变、背景实例未换，排除定时轮换和自然切歌。

### 3. 插件更新与下载入口共用一个开关

[构建判断](../src-tauri/src/extensions/mod.rs#L18) 同时控制[音频包支持](../src-tauri/src/extensions/plugin.rs#L430)、[所有 API 2 包的候选版本检查](../src-tauri/src/extensions/repository/updates.rs#L89)、[下载页面](../src/DownloaderView.tsx#L74) 和[旧下载命令](../src-tauri/src/bilibili.rs#L471)。以下是 macOS / Windows 的源码行为，具体分发包取决于构建参数。

| 桌面构建 | 新装纯主题、纯歌词 | 同 ID 更高版本的 API 2 包 | 含音频贡献的包 | 新建下载入口 |
| --- | --- | --- | --- | --- |
| 普通 release，未启用候选特性 | 支持 | 暂存时拒绝，纯主题和纯歌词也受影响 | 导入时拒绝 | 旧 Bilibili 下载器 |
| Debug 或启用 `plugin-release-candidate` | 支持 | 可暂存并审核 | 支持，需启用和授权 | 插件音频下载，旧记录可查看 |

现有[导入预览](../src/extensions/manager/ThemeManagerPanel.tsx#L546) 依据同 ID、不同摘要提示“暂存更新”，[安装提交](../src-tauri/src/extensions/repository.rs#L802) 才检查构建和版本。这解释了为何作者工具通过检查，目标宿主仍可能拒绝升级。

**改法**。由 Rust 统一给出可升级范围、音频来源支持、下载入口模式和不可用原因。先保持上述两种构建行为不变，让导入预览与提交共用同一判断。新增“普通桌面构建可更新纯主题和纯歌词，仍用旧下载器”的测试组合，通过后再单独开放。含音频的混合包继续整包检查，兼顾已安装音频包的延迟恢复。每种模式只有一个新建任务入口，保留旧记录，不做自动任务迁移。

## 三、稳定升级的两个缺口

### 4. 升级前说明会影响哪些任务

[当前审核页](../src/extensions/manager/ThemeManagerPanel.tsx#L840) 已展示联网范围和设置迁移。[继续任务](../src-tauri/src/extensions/repository/audio/mod.rs#L79) 才核对来源 ID、历史数据版本与输出格式。[重新解析](../src-tauri/src/extensions/repository/audio/mod.rs#L141) 仍使用旧任务的来源 ID。若新版删除或改名该 ID，原来源查找失败，原来的“重新解析”路径也走不通。[下载页](../src/PluginAudioDownloads.tsx#L63) 只按包 ID 判断来源是否已卸载，无法表达这个区别。

建议扩展现有升级预览，由宿主复用任务兼容规则做只读检查，提交时重新核对。不要在预览阶段启动来源或传输媒体。

| 候选变化 | 确认前呈现 | 发布后的动作 |
| --- | --- | --- |
| 保留来源 ID，旧数据版本可读，输出格式仍支持 | 预计可继续的任务数 | 保持暂停，用户继续时再检查授权、目录和远端校验信息 |
| 原来源仍在，数据版本或格式不再支持 | 需重新解析的任务数 | 只接受同一媒体标识，重新审核并创建替代任务，保留原记录与进度 |
| 删除或改名来源 ID | 失去原来源的任务数和受影响 ID | 禁止无效的继续及重新解析，允许放弃候选、保留记录或由用户重新发起独立下载。禁止自动绑定同名来源 |
| 删除已选主题、移除设置、扩大网络范围 | 回退目标、移除字段、权限差异 | 用户确认后再进入维护，拒绝时旧版继续工作 |

保留[现有升级日志](../src-tauri/src/extensions/repository/updates.rs#L16)。`Committed` 时新指针已写入，仍处维护期。以 `Published` 为业务切换边界，此前失败按日志恢复旧版本与配置，恢复失败保持不可用，此后只完成清理或隔离损坏版本。原先停用的包保持停用，旧查询不得复活，下载不自动续传。复用[跨阶段恢复用例](../src-tauri/src/extensions/repository/updates/tests.rs)，补齐删除来源 ID 和更换构建后的恢复场景。

### 5. 让审核、运行状态和显示状态各自有明确的有效期

- **审核**。目前[配置预览和更新授权](../src/extensions/manager/ThemeManagerPanel.tsx#L752) 绑定全仓库 `revision`。[界面生效回写](../src/App.tsx#L1837) 也会[递增该修订](../src-tauri/src/extensions/repository.rs#L1491)。无关显示变化可能使审核失效。先让重复的 `effective` 写入无副作用，再把显示结果移出持久写路径。审核绑定当前包、当前与候选摘要、设置和授权版本、任务影响摘要。保留提交时的原生并发校验，发生冲突后重新核对差异，不自动重放授权。
- **快照**。[前端接收器](../src/extensions/manager/themeManager.ts#L140) 接受相同修订的结果。[停止前后](../src-tauri/src/extensions/commands.rs#L649) 的运行状态可以同修订。模拟按“停止中 → 已清理 → 迟到的停止中”投递后，前端回到了停止中。建议为同一宿主会话的快照增加单调序号，并让事件与命令回执共用比较规则。生产环境乱序频率未测。
- **选择**。仓库 `desired` 保存用户选择，`effective` 由就绪状态推导。[偏好键写入](../src/extensions/manager/themeManager.ts#L303) 另存一份 `themeSelection.v2`。先核对迁移工具与测试依赖，再逐步停止镜像写入。保留旧偏好备份，主背景偏好独立。

## 四、改动应该落在哪里

| 现有位置 | 收敛后的职责 | 可以移出的逻辑 |
| --- | --- | --- |
| [App](../src/App.tsx#L1825) 与 [视觉选择](../src/extensions/registry/visualSelection.ts) | 播放器提供帧数据，选择函数统一返回主背景、歌词归属、叠加层和回退结果 | 组件内重复的会话键、就绪判断、仓库写回 |
| [插件管理](../src/extensions/manager/ThemeManagerPanel.tsx) 与 [界面主题](../src/ThemeSettingsPage.tsx) | 前者负责安装、授权、配置和升级，后者只选择已安装主题 | 页面自行解析清单和判断可用性。统一从快照派生每项贡献的可用状态及原因 |
| [歌词匹配](../src/LyricMatchDialog.tsx#L44) 与 [音频下载](../src/PluginAudioDownloads.tsx#L29) | 共用来源选择、查询身份、取消、过期和迟到结果处理 | 两套重复的查询控制。歌词预览与保存、下载确认与任务恢复仍各自独立 |
| [ThemeManager](../src/extensions/manager/themeManager.ts) | 过渡期保留调用入口，逐步分出有类型的 IPC 客户端、只读快照、旧格式会话适配器 | 把包安装、来源请求、媒体预加载、旧版配置迁移都放进同一个队列 |
| [Rust 命令](../src-tauri/src/extensions/commands.rs) 与 [仓库](../src-tauri/src/extensions/repository.rs) | 命令负责调用者检查和调度，仓库负责状态提交，来源与下载模块负责各自的业务规则 | 在普通快照读取中隐式启动升级恢复。保留完整性检查、隔离通知与独立的恢复调度 |

可用性必须按贡献判断。例如某混合包的脚本超时，来源进入待重试，界面主题仍可用。若整包完整性校验失败，主题和来源一起退出。管理页要能同时表达“主题使用中”和“来源需要重试”。不要再增加一个覆盖所有贡献的启用布尔值。

## 五、实施顺序与以后接入的规则

| 顺序 | 可独立评审的变更 | 通过条件 |
| --- | --- | --- |
| 1 | 把上述等待、乱序、跨包重开和两种构建行为写成回归场景。补充第三种构建的期望行为 | 测试能分别指出前端时序、原生状态和渲染实例问题 |
| 2 | 保留 `theme_repository` 命令，封装有类型的包管理、歌词、音频调用。共用来源列表、查询取消和过期逻辑，分离查询与维护队列 | 页面不再直接拼接 IPC 请求或遍历清单判断权限。Rust 仍逐次裁决。来源超时不撤掉同包可用的静态主题，整包隔离时统一回退 |
| 3 | 在格式 2 适配器和仓库同步缩小实例失效范围 | A/B/C 实例测试通过，原播放器、外部壁纸与歌词显示回归通过 |
| 4 | 分开构建能力，增加候选预检和任务影响预览，最后调整审核版本范围 | 普通版和候选版分别验证安装、升级、失败恢复及旧记录可见性。未通过的能力维持原开关 |

避免另建通用插件框架。现有 [TypeScript 作者类型](../src/extensions/contracts/plugin.ts) 继续描述作者接口。宿主内部的 IPC 类型单独维护，区分格式 2 能力授权与 Schema 3 的联网、媒体授权。当前 [Version.grants](../src/extensions/manager/themeManager.ts#L31) 声明为旧主题能力数组，而 [Rust 来源启用](../src-tauri/src/extensions/repository/sources.rs#L441) 会写入域名和独立的媒体授权。建议在 IPC 边界使用分类型快照，用真实序列化样本校验，避免把内部数据结构公开为新 SDK。

**新插件接入检查**

1. 选择[现有样例](../examples/plugins/README.md)，稳定包 ID 和贡献 ID。同类第三方来源不改 App、路由、数据库或 Rust 命令。随应用分发的包只增加分发资料，仍需明确安装和授权。
2. 分开管理包 SemVer、`hostApi.minMinor`、`settings.version` 和来源 `dataVersion`。仅在实际能读取旧数据时声明 `readableDataVersions`。2.1 的联网重定向能力不能在 2.0 包中假定存在。
3. 在目标构建跑旧版安装、新版升级、拒绝授权、候选握手失败和停用重启。用旧版创建的真实配置和暂停任务验证。保留至少一套冻结的旧版包，避免新旧样例一起改而掩盖兼容问题。
4. 在播放中验证另一包照常工作、背景实例稳定、歌词只由一处显示、重复确认不重复建任务、保存后只按用户操作入库。SDK 的 `plugin-check --ready` 只覆盖校验和就绪握手，不能替代业务及升级测试。

## 原始评审核验范围

`npm run theme:contracts:check` 通过，`npm run test:extensions` 通过 140 项。使用真实 `ThemeManager` 和模拟传输验证了跨包等待与同修订快照乱序。Windows 本机执行 `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib extensions::` 时缺少 MSVC `link.exe`，在依赖编译阶段停止。未重跑原生升级、实际播放或跨平台窗口验收。以上拟议改造的验收条件仍需在实施时执行。
