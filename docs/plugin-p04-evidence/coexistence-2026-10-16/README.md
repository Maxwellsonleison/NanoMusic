# 格式 2 共存架构验证证据

2026-10-15 先完成方向与文档修订，2026-10-16 完成此轮实现和分层验证。正式 P4 待完成，Windows 未实测、P5 未启动、在线商店及自动更新关闭。完整解释及缺失矩阵见 [共存验证记录](../../Plugin_P4_Coexistence_Validation.md)。

- `summary.json`／`platform-matrix.json`：当前范围与未完成项；不采用旧替换模型的通过结果填充。
- `frontend-tests-final.txt`：745 通过；`extensions-check.txt`：116 通过；`rust-tests.txt`：105 通过、5 项既有忽略。`contracts-check.txt` 与 `example-check.txt`／`legacy-check.txt`：新格式校验及旧包只读识别。
- `browser-attempt-1` 至 `6`：六次原 App／外部适配器测试的原始成功与失败。最终第 6 次 129 项通过、页面错误 0。它使用真实 Rust 仓库和 Chromium；web 原生会话与 Scene 准备响应是夹具，Scene 仅预览。
- `legacy-pixels`：19 组旧入口／当前宿主 Chromium 对照，零像素差异。无插件的对照，不是共存性能或原生全量素材验收。
- `native-build-phase1.txt`／`native-build-final.txt`、`tauri.coexistence.conf.json`、`codesign-verification.txt`、`release-bundle-inventory.json`：完整普通生产发布应用，独立 ID `com.nanomusic.p4coexistence`，ad-hoc 签名。未作 notarization／正式分发验收。
- `native-ui-phase1.json`／`native-ui-final.json` 与截图：真实 WKWebView UI 冒烟。第一轮控件暂停／空格尝试未确认，不能当通过；最终记录先确认暂停，再在按钮取得键盘焦点后确认空格恢复。无焦点的空格尝试没有恢复，保留原 App 行为。
- `native-final-repository-state.json`：仅自有 QA 仓库状态；歌词已撤权、原引用保留、effective 歌词为 null，未包含原背景或播放控制字段。正式应用仓库未操作。
- `preview-attempt-*`：开发预览正常导航与退出释放。保留强制关页触发实例上限、页面侧响应观察超时两次失败；最终以原生撤销成功计数核验 10 次归零。只读诊断是预览的既有随机、Origin 校验路由下的聚合计数，不进入产品。
- `format2-transactions`：格式 2 临时夹具的 8 阶段真实进程中断与重开结果；原冻结示例字节不改。`theme-transaction-acceptance-before-format2.mjs.txt` 保存脚本修订前文本。
- `production-entry-check.json`：生产 dist 中没有新开发测试入口／全局注入标记；`unchanged-invariants.json` 证明冻结 policy、earth 算法、会话类及原调度器摘要未变。
- `source-sha256.json`：本轮源码与工具摘要；`inventory.json`：此目录逐文件摘要，排除自身；`cleanup.json`：只记录本轮工具／独立应用清理。
- `DeclarativeThemePreview-intermediate.tsx.txt` 是修订过程中的中间文件，不能充当旧规范的原始快照。

旧四份文档原字节及机器汇总保存在 [`pre-coexistence-2026-10-15`](../pre-coexistence-2026-10-15/README.md)。旧缓存边界实验在 [`interrupted-cache-boundary-2026-10-15`](../interrupted-cache-boundary-2026-10-15/README.md)，失败、自然等待和未完成负载继续保留原范围。

此轮没有新格式 30 分钟或最坏合法负载的性能／内存通过结果，没有把分配器驻留、缓存或旧原生四块发现重新标成“无泄漏”。原冻结 policy 摘要仍为 `d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832`。
