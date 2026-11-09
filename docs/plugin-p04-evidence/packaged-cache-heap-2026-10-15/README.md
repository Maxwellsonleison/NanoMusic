# 完整 macOS 包缓存与活堆证据

2026-10-15，解锁后的真实产品界面诊断。结论及限制见 [验收记录](../../Plugin_P4_Packaged_Cache_Heap_Validation.md)。`summary.json` 为本次结果，`inventory.json` 列出本目录所有其他文件的字节数和 SHA-256。完整发布验收仍待完成，Windows 待验证，P5 未启动。

- `plan-before-cache-load.json`、`normal-recovery-plan.json`、`paired-gc-plan.json`：负载前计划和执行修订；不添加数值门槛。两应用各 48 次图片激活；`ui-checkpoints.json` 明确第一张普通包图片没有单独的墙钟时间戳。
- `fixture-manifest.json`、`fixture-metadata/`、`fixture-validation.txt`、`fixture-replay-validation.json`：自有 CC0 包的文件哈希、编码／名义解码字节、完整声明和共享校验结果。8 张生成图片不重复提交，可按下方脚本复现。真实界面完成导入、授权和批准。
- `normal-*`、`diagnostic-*`、`paired-*` 原生观察子目录：计划、查询前后归属、命令耗时／退出码、完整脱敏 leaks／heap／vmmap。`native-memory-report.json` 为 17 份成功检查点的派生数据；原始 `leaks` 退出 1 表示非零报告，采集器退出 0 不表示零泄漏。
- `diagnostic-image08-round1/` 保留首次多 WebContent 拒绝；`cross-coalition-refused/` 保留故意传错应用 renderer 的拒绝。后续明确选择 70940，没有按候选列表任意取进程。
- `normal-cached-image-reference-tree*`、`normal-cache-*`：包装对象、选定两对象的引用路径和查询元信息；地址已脱敏。`normal-large-native-allocations*`、`normal-purgeable-*`：大块分配及不能逐素材归属的反向查询。`cache-owner-plan.json` 明确纠正了未用于执行的原计划 PID 占位值；实际目标均为 coalition 中的 70506。
- `cache-memory-recording-sanitized.json.gz`：首三轮诊断的全部 24 份原始快照、403 个内存采样及所有其他记录；`live-heap-report.json` 为解析结果。保留完整图和事件，HAR 仅脱敏认证／会话请求头与 IPC postData；脱敏清单在 `timeline-sanitization.json`，复核在 `evidence-validation.json`。原始私有 HAR 不入库。
- `diagnostic-image-requests.json`：34 条图片 HAR 记录，24 个不同 blob URL；相同 URL 的准备／展示请求不累计为不同资源，`bodySize=-1` 不计网络流量。
- `runtime-clock.json`、`timeline-origin.json`：只读时钟／measure 检查及 HAR Inspector 原点对齐。文档 timeOrigin 不用于对齐 Inspector 快照。原生 PerformanceMeasure 另见各 heap。
- `paired-manual-heap.json.gz`、`paired-live-heap-report.json`：第二次解锁后，关闭 Inspector 继续三轮、核心自然等待约 120 秒、重新连接后唯一一次配对手动快照（快照会触发 full GC）。`paired-manual-snapshot-request.json` 和各原生子目录保存先后顺序；分配大幅回落发生在重新连接之后、手动快照之前，不一并归为该次 GC。
- `paired-snapshot-recording-sanitized.json.gz`、`paired-export-meta.json`：配对导出容器中的快照 1 是上述实际手动快照；2／3 是为启用导出而短暂录制额外产生、且已停靠缩小 viewport 的快照，排除出匹配比较。单独快照 1 与容器原文哈希一致。
- 四份 `*processes.json`：按 coalition 核验的过程采样，含前台交替、锁屏与诊断影响，不能当作本轮新的受控 30 分钟性能通过。`post-trace-process-identities.json` 及 `cleanup.json` 核验专用 QA 进程与退出；未操作正式库。
- `provenance.json`：本次工具、关键源码、冻结 policy、普通／Inspector 二进制、系统 Inspector UI 源码摘要及构建专属 `qn` 类名。构建与签名原日志继续在 [前轮目录](../packaged-macos-2026-10-15/README.md)。`frontend-tests.txt` 为 737 项通过，`extension-tests.txt` 为其中 108 项通过。

## 重放

从仓库根目录执行；下列输出路径必须不存在。生成的包仅用于独立 QA 应用，不预置到产品安装库。

```bash
python3 scripts/extensions/generate-cache-fixture.py /absolute/new-cache-fixture
npm run theme:check -- /absolute/new-cache-fixture/owned-cache-theme

node scripts/extensions/theme-live-heap-analysis.mjs --input /absolute/repo/docs/plugin-p04-evidence/packaged-cache-heap-2026-10-15/cache-memory-recording-sanitized.json.gz --session-class qn --output /absolute/new-timeline-report.json
node scripts/extensions/theme-live-heap-analysis.mjs --input /absolute/repo/docs/plugin-p04-evidence/packaged-cache-heap-2026-10-15/paired-manual-heap.json.gz --session-class qn --output /absolute/new-paired-report.json

# 重新运行时先通过实际界面／coalition 识别本次页面 PID；不能复用历史数字。
node scripts/extensions/theme-packaged-native-observe.mjs --host-pid QA_HOST_PID --renderer-pid VERIFIED_PAGE_PID --output /absolute/new-native-observation
npm run test:extensions
```

`qn` 只适用于 provenance 指定 bundle；重新构建后须重新核验映射。分析器拒绝损坏图、未知格式和混合快照目标，不把不可用数据写为零；快照 self size 包含报告的外部关联负载，不是纯 JS、retained size、RSS 或 GPU 显存。命令均不判定正式性能通过。

本次未保存独立的启动／核心原始快照副本，因为它们完整包含在首份时间线中；未提交未脱敏 HAR、重复生成图片及探索性重复分析。所有成功、失败和负例的原生观测保留，未删除不利结果。
