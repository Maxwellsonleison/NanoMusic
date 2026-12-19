# P2 实现与验证记录

> 历史记录。格式 1/2 工具和管理矩阵已于[退出方案第十八步](Plugin_Playback_Adapter_Exit.md#第十八步实施记录)移除。当前插件开发参见 [API 2 契约](Plugin_API2_Development_Contract.md)。

> 2026-10-16 范围说明：本页保留旧格式／插件替换背景模型的历史实现与证据。当前插件采用控件皮肤、附加效果和宿主歌词共存；以[格式 2 规范](Plugin_P2_Theme_Development.md)、[架构](Plugin_Architecture_Design.md)和[共存验证](Plugin_P4_Coexistence_Validation.md)为准，不以本页证明新架构已验收。


日期：2026 年 10 月 15 日。本文保留 P2 阶段结束时的范围和证据；后续本地安装与恢复的当前状态见 [P3 验证记录](Plugin_P3_Validation.md)。P2 的开发格式、受限渲染与校验工具已落地；产品不开放第三方主题包安装。当前作者说明见 [开发规范](Plugin_P2_Theme_Development.md)，后续发布门槛见 [实施计划](Plugin_Implementation_Plan.md)。

## 已落地范围

| 范围 | 实现 |
| --- | --- |
| 格式 | 五份严格 JSON Schema、生成类型与离线校验函数；整体引用、能力、参数绑定、对比度和版本检查 |
| 内容 | solid、image、video、waveform、spectrum-bars、lyrics-template；centered-v1／bottom-v1；局部语义皮肤映射 |
| 校验 | Rust 只读目录／ZIP 检查、累计字节与图片解码预算、链接与路径限制、媒体签名及结构检查；前端整体语义校验 |
| 运行 | 绑定调用者、包摘要、授权与到期时间的实例；随机资源句柄、分块读取、受限参数、冻结 DTO、准备超时、取消与资源释放 |
| 工具 | 显式启动的离线 check 与本地 preview；Rust CLI 使用默认关闭的 theme-tools feature |
| 兼容 | 旧内置主题与偏好保持不变；外部 web 增加资源会话和 MessageChannel，保留 Wallpaper 回调；video／Scene 沿用原适配器 |
| 原生权限 | 显式应用命令 ACL 与窗口角色；macOS 在原生消息入口核验主 frame，保护缺失时仅停用网页视觉 |

没有实现安装仓库、导入 UI、长期授权记录、版本事务、启动安全模式、全局皮肤管理、选择持久化或软件降级恢复。这些仍属于 P3/P4。开发工具不会成为 App 的自动发现或安装旁路。

## 验证结果

| 检查 | 结果与实际覆盖 |
| --- | --- |
| 前端 | 683 项通过，0 失败；含 P1 扩展、P2 契约／权限／生命周期、既有 Mac／Scene／预览测试 |
| Rust | 85 项通过，0 失败，5 项沿用既有忽略策略；没有将忽略项计为真实素材通过 |
| Schema | 五份 Schema、类型与离线校验函数的生成漂移检查通过；预览 CSP 无需 unsafe-eval |
| 最小样例 | 三份目录均通过整体离线校验；Rust 测试确认目录与 ZIP 内容摘要一致 |
| 声明式浏览器 | 三个样例与拒绝可选权限共四组通过；六种节点、两种模板、参数校验、暂停、挂起、减少动态效果、故障回退 |
| 生命周期 | 集成歌词样例完成 100 次选择切换；无过期资源结果覆盖，结束时在途 0、对象 URL 1；销毁后字节／URL 均为 0；挂起时 rAF 为 0、视频卸载 |
| 旧画面 | 冻结 P0 宿主与现宿主 19 组对照通过，RGB 像素差异均为 0；覆盖八主题、歌词、resize、减少动态效果、外部三类入口 |
| 产品播放 | 单独保存的 P1 构建与 P2 产品构建均通过上传、播放切换、seek、暂停切换、队列和旧偏好持久化；音频源与 load 次数符合相同断言 |
| Mac 构建 | `npm run build:mac` 成功生成签名应用；未配置公证凭据，不将构建成功记作已公证发布 |
| Mac 原生边界 | 独立标识的真实 WKWebView：自身资源读取、音频／媒体回调成功；已知其他会话 URL 的跨资源读取和父 DOM 访问被拒绝；主动注入有效 invoke key 后，三种底层 IPC 攻击均由原生帧检查拒绝 |

原生测试使用 `com.nanomusic.p2security`、临时自有网页和单独输出目录，不读取用户曲库。三个 IPC 尝试分别针对主窗口音乐库命令、Mac 设置事件和新网页会话命令。测试同时检查原生拒绝日志，不能用“页面没有 SDK 变量”或“没有收到回调”单独宣称权限通过。

开发 HTTP 代理另行检查了双标签页隔离：将第一实例的资源句柄提交给第二实例得到 PERMISSION_DENIED；撤销第一实例后第二实例继续可读；页面刷新两次均能创建新实例并读取自己的资源。

P0 的视觉夹具在两条宿主路径中共用现有主题组件，证明的是宿主接入等价性；外部 web 的真实协议、沙箱、桥接与 IPC 则由上述原生测试另行验证。模拟 Scene 预览不证明完整 Scene 视觉还原。声明式新主题的四组渲染用例目前运行于 Chromium，不替代两种系统 WebView 的完整媒体矩阵。

边界用例还覆盖未知字段／格式／能力、跨包与缺失引用、非法参数范围、集成歌词重复占位、肤色对比度、超量节点／图片预算／歌词、路径逃逸、大小写冲突、符号／硬链接、ZIP CRC、压缩展开限额、损坏图片／视频、伪造调用者、错误摘要、猜测／复用／撤销句柄、越权参数写入、请求限流、串行参数写入与资源迟到。图片真实解码、MP4 结构检查和浏览器首帧解码分别保留，不能互相替代。

## 可复现命令

```bash
npm run theme:contracts:check
npm run theme:tool:build
npm run theme:check -- examples/themes/skin-minimal
npm run theme:check -- examples/themes/video-spectrum
npm run theme:check -- examples/themes/integrated-lyrics
npm run build
node --experimental-strip-types --test tests/extensions/*.test.ts tests/effectPreviewPolicy.test.ts tests/mac*.test.ts tests/scene*.test.ts
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run build:mac
```

浏览器工具使用开发环境提供的 Playwright，旧画面对照另需 sharp；它们没有加入产品依赖。`--playwright`、`--sharp` 可指定本地模块入口，输出参数必须为绝对路径：

```bash
npm run test:theme:browser -- --output /absolute/path/theme-browser
npm run test:theme:native -- --output /absolute/path/theme-native
node scripts/visual-host-regression.mjs --output /absolute/path/legacy-visual
```

原生 runner 当前仅覆盖 macOS，自动创建临时夹具、启动独立应用、检查结果并关闭进程。原始测试日志保存在指定输出目录。旧产品播放对照使用 [播放回归工具](../scripts/visual-host-playback-regression.mjs)，运行前分别提供 P1 与 P2 的静态构建站点；工具参数与基线说明见 [P0/P1 记录](Plugin_P0_P1_Baseline.md)。

## 保存的证据

- [总体摘要与源码摘要](plugin-p02-evidence/validation-summary.json)。
- [声明式浏览器结果](plugin-p02-evidence/browser-regression.json)、[最小皮肤](plugin-p02-evidence/skin-minimal.png)、[集成歌词](plugin-p02-evidence/integrated-lyrics.png)。
- [开发预览双实例与刷新结果](plugin-p02-evidence/preview-instances.json)。
- [19 组旧画面对照](plugin-p02-evidence/legacy-visual.json) 与 [产品播放前后对照](plugin-p02-evidence/playback-comparison.json)。
- [原生攻击结果](plugin-p02-evidence/native-security.json) 与 [原生拒绝摘要](plugin-p02-evidence/native-guard-summary.json)。

## 剩余门槛与回退

Windows WebView2 原生攻击、旧版 macOS／Intel Mac、完整第三方网页／视频编码／Scene corpus、CPU／GPU／能耗及进程内存趋势尚未完成。旧主题算法未重写，不能据此推断所有素材或平台已经完全兼容。资源数和估算预算是当前可执行边界；没有对驱动和系统解码器作进程级硬隔离承诺。

安装、持久化授权、配置与版本事务、故障隔离和恢复也尚未交付，因此不能标记首版插件包已达到发布条件。P3/P4 继续复用这些契约、校验器和受信任适配器。

回退开发预览只需停止工具并移除开发入口，无需反向迁移应用数据；现有内置与外部内容继续按旧 ID 解析。已加入的原生与网页安全检查保留，不为兼容失败恢复可预测资源 URL 或放宽 IPC。Mac 运行时适配保护不可用时，外部 web 使用预览／默认画面，播放服务仍可启动。
