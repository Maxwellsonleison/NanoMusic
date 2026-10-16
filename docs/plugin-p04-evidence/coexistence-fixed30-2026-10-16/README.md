# Scene 清理修复后：完整 macOS 发布 QA 应用 30 分钟证据

2026-10-16。当前说明见[验收记录](../../Plugin_P4_Coexistence_Fixed_Long_Run_Validation.md)，机器摘要见 [summary.json](summary.json)。固定负载功能／释放与旧 Scene 链清除通过，剩余 WebContent／原生 WebGL 归因、最坏负载、无探针性能和 Windows 待验证。P4 发布未完成，阈值未改，P5／商店／自动更新均未启动。

## 文件索引

- `natural-and-diagnostic-run/`：完整重打包／签名、二进制和源码摘要、实际运行态、严格宿主 RSS 取样、前置 264 组、100 次选择、31 点长测／三次轮换／四点恢复、实际网页消息接收、Scene 11→0 回调检查、正常退出记录。`native-coexistence/result.json` 是完整结果。
- `soak-analysis.json`：独立长测判定及仅自然窗口的宿主／页面／GPU OS 点；`recovery-residency.json` 单列三分钟恢复。短矩阵 `evaluation.json` 的 longRun 字段不承担长测判定。
- `native-observations/`：测量前保存的 18 点计划与全部 footprint，六份完整 heap／vmmap、被动 GC 日志和身份核验。观察可能触碰／暂停进程，没有强制 GC 或缓存压力。空 GC 日志不能证明无 GC。
- `snapshots/`、`snapshot-provenance.json`：两个实际页面 Inspector v3 图，原始 JSON 以 gzip 保存，记录压缩前后 SHA／字节。`natural-and-diagnostic-run/class-provenance.json` 将本轮 minified 类绑定到 AST／导出关系／产物 SHA；`compiled-provenance/` 压缩保存本轮实际类／renderer 定义产物及原字节 SHA，相关 `snapshot*-analysis.json` 和 `snapshot*-context-graph.json` 是派生结果。
- `ui-diagnostic-method.json`：首份后焦点变化、操作未达成、Inspector 重连和第二份成功导出的实际边界。没有删除旧回调、Console 求值对象或启动时间线记录；两份不是无干预 GC 配对。首连短暂停靠／分离均在自然及恢复之后。
- `native-pairs/`、`paired-native-analysis.json`：同一页面 PID 18799 的连接前／后、快照 1 后、重连后、快照 2 后、关闭后六组实际命令与结果；每组不可达扫描仍为 4 个／1,664 字节、exit 1。没有排除或压制，没有新分配栈来源证明。
- `native-gl-trace/`、`native-gl-trace-closed/`：Inspector 前／关闭后实际原生 context 的反向引用树与身份核验；同一扫描使用一致块代号，原地址仅保留 `/tmp`。51／55 是候选根路径数，不是泄漏数或唯一强 owner 证明。
- `native-context-prefix-comparison.json`、`native-gl-type-counts.json`：完整摘要的类型对照。前者将修复前 1→2→2 与修复后未报告→1→1 分开；首次未报告不等于所有图形分配为零。后者 `null` 表示摘要未报告该精确类型。不能把 malloc 对象头字节等同 GL 载荷。
- `heap-graph.py`、`native-gl-trace.mjs`：本轮实际使用的诊断脚本副本，不打包到产品。后者显式绑定此轮路径／PID，有自然与恢复完成、18 点及 coalition 前后校验，重跑需新隔离运行和新目录。
- `upstream-source-provenance.json`：用于解释 WebKit 估计值／opaque root／Inspector 方法限制的官方上游源码 URL 和摘要；不代表本机 OS 二进制精确源码版本。
- `source-before.json`、`protected-source-before.json`、`source-and-ordinary-dist-check.json`、原 policy／plan：本轮无产品修改，28 个受保护产品文件与 Scene helper 一致；QA 阶段标记／RSS 判定器和反例测试的边界修订另列，冻结 policy SHA 保持原值。`contracts-final.txt`、`ordinary-build-final.txt`、`target-tests-final.txt` 为本轮契约、普通生产前端及 8 项针对性测试；752 项全套前端与 105 项 Rust 历史范围没有冒充本轮重跑。
- `sampling-boundary-before/`、`sampling-boundary-correction.json`、`evaluation-strict-boundary.json`：保留发现阶段边界问题前的 QA 源码／派生结论和修订后的原始数据严格重放；拒绝自然起点后的旧静默标签点，原 `evaluation.json` 不覆盖，阈值不改。`boundary-short-native/` 是修订后真实完整应用的独立 264 组／100 次选择短回归，通过原宿主门槛；不是又一次 30 分钟。
- `previous-*`：更新前总表及有关文档原字节；此前 [修复前 229 文件证据](../coexistence-30min-2026-10-16/README.md)、[原生矩阵历史证据](../native-coexistence-2026-10-16/README.md)未改。`verification.json` 记录保全核验。
- `inventory.json`：本目录除自身外的全部文件 SHA 和字节数。

原始运行保留在 `/tmp/nanomusic-native-soak-fixed30-20261016-attempt1`，观察在 `/tmp/nanomusic-native-soak-fixed30-observations-20261016`。自有一小时音频／视频／PKG 大素材仅在 `/tmp/nanomusic-native-soak-fixtures-20261016`，不进入仓库。正式用户仓库未触碰。

## 可复核判定

```bash
node scripts/extensions/theme-native-coexistence.mjs --soak --fixtures /absolute/owned-fixtures --output /new/absolute/run
node scripts/extensions/theme-native-soak-observe.mjs --input /absolute/run --output /new/absolute/observations
node scripts/extensions/native-coexistence-soak-analysis.mjs --input /absolute/run --observations /absolute/observations --output /new/absolute/analysis.json
```

前两条在独立终端并行。前 30 分钟与三分钟恢复禁止连接 Inspector／强制 GC／缓存压力，之后用 QA 按钮正常结束。不要复用已完成目录或重启旧 QA 标识覆盖证据。原生反向树与手动快照放在规程之后单独解释。

本轮页面 RSS 自然首尾 274.78→355.13 MiB，恢复最低 284.86、末点 291.77 MiB；增长没有被删除或套用宿主门槛。旧 Scene／renderer／session 两份活堆均为零，仍有一个大 WebGL 内部根。全图报告量包含估算的 native/external backing，不能写成精确 JS 活堆、RSS 或 VRAM，更不能据这些材料宣布所有泄漏排除。
