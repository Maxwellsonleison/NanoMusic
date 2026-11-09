# P3 实现与验证记录

> 2026-10-16 范围说明：本页保留旧格式／插件替换背景模型的历史实现与证据。当前插件采用控件皮肤、附加效果和宿主歌词共存；以[格式 2 规范](Plugin_P2_Theme_Development.md)、[架构](Plugin_Architecture_Design.md)和[共存验证](Plugin_P4_Coexistence_Validation.md)为准，不以本页证明新架构已验收。


日期：2026 年 10 月 15 日。已接入本地主题包安装、授权管理、启停配置、版本事务和恢复。使用方式、存储决策及边界见 [P3 文档](Plugin_P3_Local_Themes.md)。在线商店、自动更新与目录热加载没有开放。本记录保留 P3 阶段证据，不代表 P4 跨平台发布验收完成；后续检查见 [P4 验收记录](Plugin_P4_Acceptance.md)。

## 验证结果

| 检查 | 结果及证据范围 |
| --- | --- |
| `npm run build` | TypeScript 与产品构建通过 |
| `npm run theme:contracts:check` | 五份 Schema、类型及离线校验器无漂移，仍使用 P2 契约 |
| 前端扩展、预览、Mac、Scene 回归 | 702 通过，0 失败；包含 81 个扩展测试 |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` | 100 通过，0 失败，5 个既有忽略项 |
| 管理闭环，Chromium＋真实 Rust 仓库 | 9 组通过，无页面异常；真实媒体解码与 IndexedDB，非内存仓库模拟 |
| P2 声明渲染开发预览 | 4 组继续通过，覆盖皮肤、视频频谱、集成歌词和拒绝可选能力 |
| 旧主题画面对比 | 19 组与冻结基线零像素差异，含外部 video／web／Scene 预览 |
| 真实产品播放对比 | 上传、播放、4 次主题切换、seek、暂停、暂停后切换、队列和旧键持久化通过，未重载音频源 |
| macOS WKWebView | 真实本地包校验、批准试运行与图片／视频解码通过；外部网页持合法 invoke key 的 4 类原始 IPC 均被原生 frame 检查拒绝，包含新增 `theme_repository` |
| `npm run build:mac` | `--locked --no-default-features` 产品应用打包通过；开发工具未作为产品进程启动 |

前端综合检查使用 `node --experimental-strip-types --test tests/extensions/*.test.ts tests/effectPreviewPolicy.test.ts tests/mac*.test.ts tests/scene*.test.ts`。运行环境为 Node 24.19.0、Chromium 151.0.7922.34、当前 macOS WKWebView 与项目锁定的 Tauri／Wry。旧产品播放对照使用 P1 留存产品构建，该构建已在 P2 验证为兼容基线。

## 事务与恢复覆盖

Rust 测试使用独立临时仓库，SQLite 故障触发器注入实际写入失败，不以简单模拟返回值代替提交失败。

- 暂存未修改安装索引；来源在检查后被修改，安装仍使用检查时快照。相同摘要幂等，同版本不同摘要在清理和卸载后仍不能覆盖。
- 文件插入失败回滚文件、版本和索引；试运行提交失败保留完整旧指针与旧配置，重开仓库进入安全模式并保留候选。
- 新候选授权不扩大旧实例权限；版本提交撤销旧实例。撤权、停用和隔离后旧句柄不能继续读取。
- 旧版参数独立保留；新版本批准与回退互换当前／上一指针；缺迁移链在写入前拒绝，明确选择新默认值后才允许继续。
- 用户编辑过的候选不再次被迁移覆盖。预设在一次事务中提交参数和组合。可选保留卸载参数后，同摘要重装恢复参数但不恢复授权或启用状态。
- 3 次失败隔离，显式重试解除；稳定运行确认清除连续失败计数，不替换活动实例。
- 未完成激活记录触发安全模式，不因普通不完整退出永久隔离；未知状态版本只读，不覆盖新数据；存储内容损坏在发放实例前拒绝。
- revision 冲突不能覆盖新选择；主窗口操作队列使用最新 revision，读和关闭操作不混入未声明字段。

管理浏览器回归使用实际 `theme_tool repository` 进程与生产管理器／界面／声明渲染组件。通过 UI 完成导入确认、保存授权、批准和选择，随后验证撤权回退、手动更新、上一版回退、皮肤预设、100 次选择清理。原生进程在活动皮肤时被 SIGKILL，重启后先进入安全模式并保留选择。真实 IndexedDB 覆盖固定主题、自动模式、旧键优先级、缺失外部资源和损坏旧值，重复迁移幂等并保留旧键。

Mac 独立设置使用带 revision 的有限管理事件，由主窗口串行执行；原生命令 ACL 不授予设置窗口或外部视觉。WKWebView 对抗测试使用独立测试应用标识，覆盖核心命令、设置事件、外部资源会话和新主题管理命令，不读取或修改用户应用的主题仓库。

## 可复查材料

证据保存在 [plugin-p03-evidence](plugin-p03-evidence/validation-summary.json)：管理闭环 JSON、截图、旧画面结果、播放结果、原生防护摘要、综合检查及源码摘要。保存的 JSON 不包含原始 invoke key、用户音乐路径或歌词正文。

复跑管理回归前先执行 `npm run theme:tool:build`；然后 `npm run test:theme:manager -- --output /absolute/evidence`。Playwright 可用 `--playwright /absolute/playwright/index.mjs` 指定外部工具运行时。该测试桥只监听 loopback，带随机路径并核验 Origin；不会被产品启动。原生边界测试使用 `npm run test:theme:native -- --output /absolute/evidence-native`。

## 发布前仍需完成

Windows WebView2 实机的原始 IPC 对抗、主题包媒体与回退矩阵尚未在此 macOS 主机执行。Mac 原生测试已覆盖本地安装试运行和安全边界，但完整产品的全屏、隐藏恢复、长路径、窗口尺寸、皮肤覆盖及系统级故障矩阵仍需 P4 汇总。

SQLite 的故障触发器与真实进程结束验证了提交和恢复边界，但没有模拟全部操作系统电源中断或损坏磁盘情形。图像和媒体在同一 WebView／进程运行，不能据此承诺隔离系统解码器或 GPU 故障。

本轮沿用 P2 的渲染限额、资源释放与 100 次切换检查；跨设备性能阈值、进程／GPU 长期趋势及完整 Scene 原生素材覆盖仍属于 P4。Scene 预览画面通过不等于全部 WPE Scene 功能通过。5 个既有 Rust 忽略项不计为已验证。
