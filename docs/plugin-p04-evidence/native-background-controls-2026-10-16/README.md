# P4 无插件原生背景控制与 QA 身份修订证据

2026-10-16。完整记录见[验收说明](../../Plugin_P4_Native_Background_Control_Validation.md)，机器汇总见 [summary.json](summary.json)。**诊断控制和共存短矩阵通过各自范围，RSS 稳态与 P4 发布仍待验证。** Windows 全部未实测项继续待验证；P5、商店和自动更新未启动。

## 实际执行

macOS 27.0.1（26A434）、Apple M6、32 GiB。顺序构建三个完整 `.app`，生产 React、优化 Rust、真实原生 IPC／WKWebView，ad-hoc 签名通过。独立 QA 标识／仓库，无插件安装或选择；自有音频持续播放。普通应用库及偏好未动。详细身份和二进制 SHA 在各组 runtime-manifest；同一 PID／coalition 前后核验在原生记录中。

| 目录 | 稳定阶段累计 | 自然检查点 | 原生观察点 | 恢复后 context |
| --- | ---: | ---: | ---: | ---: |
| earth/ | 600.134 秒 | 48 | 8 | 0 |
| scene/ | 600.138 秒 | 48 | 8 | 0 |
| wave/ | 600.097 秒 | 48 | 8 | 0 |

规程在运行前冻结：60 秒 wave 基线＋三轮 60 秒目标／60 秒 wave＋180 秒最终恢复，转换另记。wave 接收相同选择事件但没有重建画布。Inspector 在自然及恢复后才连接，不强制 GC／清缓存；原生查询会暂停／触碰内存，本轮不是无探针性能测试。没有新增 renderer／GPU RSS 合格线，不将四轮宿主 RSS 门槛用于这三轮诊断。

earth／Scene 原生 context 数列为 0,1,0,1,0,1,0,0；wave 八点均为零。退役弱引用自然转空，Scene 的 11 个诊断 hook 离开时归零。RSS 自然稳定段首末分别为 109.23→201.48、109.17→208.03、109.00→190.06 MiB；最后恢复仍增长，不能视为稳定。三组已分配下降、驻留仍升提供驻留成分证据，不是全部增长已归因。

## 原始文件与派生分析

- 各组 `background-control/result.json`：实际阶段、48 个自然点、一个后续诊断结束点、媒体与队列断言、弱引用、11 hooks、生产 measure、插件零实例。
- 各组 `host-process-samples.json`／`coalition-process-samples.json`：原始 RSS；正式分析限定真实阶段、稳定标签、正值、单 PID 和近期身份核验，剔除转换及 Inspector。
- 各组 `observations/`：八份原生原文及完整前后身份。总计 24 次自然＋4 次后续完整扫描的 leaks 都为 4 个／1,664 字节，退出码 1，未压制。未重新记录分配栈。
- 正式分析为 `earth/diagnostic-analysis-v2.json`、`scene/diagnostic-analysis.json`、`wave/diagnostic-analysis.json`；`earth/diagnostic-analysis-attempt1-allocator-input-error.json` 是误将 heap 输入给 vmmap 分配器解析器的派生失败记录，不用于结论，原文未变。earth 中间版本亦保留。
- 五份实际 Inspector v3 快照使用 gzip，原始与压缩 SHA 在各组 snapshot-inventory；不能把图中的 Canvas／WebGL 报告成本当成纯 JS 字节或 VRAM。快照是自然结束后的手动操作，会影响 GC 和分配。
- `class-provenance.json` 按每组实际输出 AST／导出绑定 SceneRuntime=Ri、renderer=Kr、ThemeSession=yt；`earth-renderer-provenance.json` 补充 earth 的构造 import／export 同样解析到 Kr。`emitted-modules/` 与 inventory 保存实际压缩模块及原字节 SHA。
- `historical-qa-baseline-retention.json`：从旧固定 30 分钟实际源副本／首份快照追到 QA baseline→identity.nodes→旧画布的强链。15 个字段中两个空字段没有堆边，13 个非空属性吻合。没有将旧原生 context 地址精确映射到这个画布。
- `controlled-canvas-ownership.json`、`earth/controlled-retention-method.json` 与 earth 的三个快照：自然恢复后，人工仅保留一个 earth 画布，再切 wave，最后仅删除该测试引用；同一 Inspector 连接，大 context／原生类型数 0→1→0。Three renderer／SceneRuntime／ThemeSession 均为零。大节点成本 134,348,832 字节不等于 RSS 泄漏字节。
- `earth-pre-inspector`／`earth-held-canvas`／`earth-released-canvas`：实际页面原生地址和反向树，原始地址已换成一致代号；49 条候选根不是泄漏数。`context-address-strict-replay.json` 对原始保留文本重放更严格的完整性／PID 解析，仍为 0→1→0。
- Scene／wave 的 pre-inspector、post-snapshot 和 post-snapshot-native 分别证明采集范围；Inspector 介入后的数值不并入自然曲线。

## QA 修订与回归

`before-NativeCoexistenceBootstrap.ts.txt`、`qa-identity-fix.patch` 保留修订前源和差异。基线改为不可复用的 WeakMap 数字身份，DOM 在最后一个 await 后读取，根／节点／媒体／生命周期／背景视频缺失的严格断言保留。真实 GC 测试确认持有基线不会继续持有退役对象。

`identity-fixed-short-native/` 为修订后新打包的完整原生共存矩阵：12 路径／264 组、12 次故障、100 次选择／四轮释放通过；包括 video、web、PKG Scene 和歌曲视频的启停、撤权、故障、升级、回退、安全模式和卸载。原宿主 RSS 增长 −15.15625 MiB、斜率 −8.603125 MiB／轮，通过原 32／4 门槛。`longRun: not run` 保留范围，不冒充另一次混合插件 30 分钟。

`frontend-final.txt` 为 759 项、`extensions-final.txt` 为其中 128 项，全部通过，无跳过；两个 target-tests 文件合计六项新检查。契约及普通生产 build 通过；QA helper 初次未接受 undefined 的类型错误修正后通过，失败日志保留。普通 dist 不含新 QA 入口。`source/` 是最终 QA／工具／测试副本；各独立组保存实际执行时源。

policy SHA 始终为 `d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832`。三个独立驱动源及冻结 plan 一致，28 个受保护产品文件前后 SHA 一致。`historical-evidence-verification.json` 核验旧三批 217／229／208 个文件未改变；previous-* 保留本轮开始前汇总与文档。

## 复跑

在项目根目录先生成自有夹具，再按顺序运行，使用全新的绝对输出路径，不覆盖本目录：

```sh
python3 scripts/extensions/generate-native-coexistence-fixtures.py --out /absolute/owned-fixtures --audio-seconds 3600
node scripts/extensions/theme-native-background-control.mjs --arm earth --fixtures /absolute/owned-fixtures --output /absolute/new-earth-run
node scripts/extensions/theme-native-background-control.mjs --arm scene --fixtures /absolute/owned-fixtures --output /absolute/new-scene-run
node scripts/extensions/theme-native-background-control.mjs --arm wave --fixtures /absolute/owned-fixtures --output /absolute/new-wave-run
node scripts/extensions/theme-native-coexistence.mjs --fixtures /absolute/owned-fixtures --output /absolute/new-short-run
```

驱动到自然结束后保持诊断窗口，手动快照只在该阶段进行，点击 Finish 后结束。诊断地址工具仅接受该完成自然窗口的隔离应用及前后身份核验。复算时复制某组证据到新的临时目录；`theme-native-background-analysis.mjs --input ABS_COPY --output-name NEW.json --snapshots ...json.gz` 可直接读取归档 gzip。旧链／AST 一次性脚本作为执行记录保留，内含本轮路径，复算需在临时副本修改输出，不能覆盖本目录。

最坏合法包／更多唯一资源／缓存淘汰上界、剩余 RSS 定量归因、数字基线下混合插件 30 分钟、全量语料、无探针性能及 Windows 尚未验收。本次 context 控制结果不能代替这些项目。
