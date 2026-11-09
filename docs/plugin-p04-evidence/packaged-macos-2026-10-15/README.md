# 完整 macOS 发布包：启动原生分配来源证据

日期：2026-10-15。结论与限制见[验收记录](../../Plugin_P4_Packaged_MacOS_Validation.md)。这是完整普通产品入口、嵌入生产资源的 `.app`；本机 ad-hoc 签名完整性通过，未公证。桌面锁定，缓存负载、淘汰、JS 活堆及界面／播放复测未完成。P4 发布验收待完成，Windows 待验证，P5 未启动。

- `plan-before-run.json`、`policy-before-run.json`、`full-stack-plan.json`：事前范围、冻结规则与 full 诊断条件。冻结阈值未改。
- `tauri.packaged.conf.json`、`build.txt`：普通产品完整包构建；`tauri.inspector.conf.json`、`build-inspector.txt`：独立可检查诊断包，未连接 Inspector 或采集 JS 快照。
- `runtime-manifest.json`：包标识、签名完整性、二进制及关键源码摘要、UI 失败预检、数据隔离限制。栈记录副本只改 Info.plist，仍使用普通 QA 的编译配置；不能假定各副本的数据独立，均未使用正式用户库。
- `normal-baseline-*.txt`／meta、`normal-recheck/`：未启用栈记录的普通包两次均报告 4 个／1,664 字节。
- `full-stack-leaks*.txt`／meta、`full-stack-registration-*.txt`、`full-stack-recheck/`：独立 full 诊断两次均报告同样四块；四份地址历史最后存活 ALLOC 均来自 WebContent 初始化的 HIServices `_RegisterApplication`。
- `stack-leaks.txt.gz`、`stack-leaks-meta.json`、`stack-registration-*.txt`：早期 lite 诊断原始脱敏报告及字典历史。报告为 3,548 个／456,192 字节，和普通／full 模式不同，不能混算性能或零泄漏；额外 CSS 报告未逐项归因。gzip 保留全部原始脱敏文本，无对象正文。
- `*-processes.json`：各进程 coalition 核验与采样，只作为归属证据；锁屏状态下不判性能门槛。
- `fixture.json`：受控音频摘要，只证明提交过文件打开请求，不声称 UI 导入或播放已验证。
- `summary.json`：原始结果与未完成项；`checks.json`：本轮验证结果；`cleanup*.json`：仅本轮测试进程的清理及退出复核。
- `inventory.json`：证据文件 SHA-256。没有保存原始指针、内存图或对象内容；全部地址均已脱敏。

`leaks` 非零发现退出 1；完整采集工具成功退出 0 表示查询完整，不能写作零泄漏。地址历史可能包含已释放的旧对象，只使用最后仍存活 ALLOC 归因。malloc 请求尺寸与分配块尺寸分开判读。不同运行之间匹配的是类型／尺寸／栈，不能建立跨进程的地址身份。

复跑原生观察（新输出目录，非计时段）：

```bash
node scripts/extensions/theme-packaged-native-observe.mjs --host-pid QA_HOST_PID --output /absolute/new-observation
```

诊断 full 栈记录仅通过 `open --env MallocStackLogging=full --env __XPC_MallocStackLogging=full` 传给独立 QA 包，然后观察器增加 `--histories`。不改全局 launchd 环境，不使用 lite 结果替代正常数值。Inspector／强制 GC／显式清缓存与正常运行必须分别记录，不能覆盖自然恢复证据。
